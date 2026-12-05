package cli

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

const guardSource = "effect function main(): void {\n  console.log(\"hi\")\n}\nrunPromise(main())\n"

// writeGuardEntry writes a lowerable program and returns its path.
func writeGuardEntry(t *testing.T) string {
	t.Helper()
	entry := filepath.Join(t.TempDir(), "main.vibe")
	if err := os.WriteFile(entry, []byte(guardSource), 0o644); err != nil {
		t.Fatal(err)
	}
	return entry
}

// assertSourceIntact checks that the entry still holds its source.
func assertSourceIntact(t *testing.T, entry string) {
	t.Helper()
	raw, err := os.ReadFile(entry)
	if err != nil {
		t.Fatal(err)
	}
	if string(raw) != guardSource {
		t.Fatalf("vibelang aot overwrote its input %s with:\n%s", entry, raw)
	}
}

// TestOutputNeverOverwritesASource checks that every target and mode refuses
// an output path naming a loaded source, directly, through a symlink or
// through a hard link, and leaves the source untouched.
func TestOutputNeverOverwritesASource(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("symlinks need privileges on Windows")
	}
	cases := []struct {
		name   string
		opts   Options
		linkFn func(src, dst string) error
	}{
		{name: "bun emit-only", opts: Options{Target: "bun", EmitOnly: true}},
		{name: "bun emit-only symlink", opts: Options{Target: "bun", EmitOnly: true}, linkFn: os.Symlink},
		{name: "bun emit-only hard link", opts: Options{Target: "bun", EmitOnly: true}, linkFn: os.Link},
		{name: "native emit-only", opts: Options{Target: "native", EmitOnly: true, PreviewNative: true}},
		{name: "native emit-only symlink", opts: Options{Target: "native", EmitOnly: true, PreviewNative: true}, linkFn: os.Symlink},
		{name: "bun executable", opts: Options{Target: "bun", BunBin: "/nonexistent/bun"}},
		{name: "native executable", opts: Options{Target: "native", PreviewNative: true}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			entry := writeGuardEntry(t)
			out := entry
			if tc.linkFn != nil {
				out = filepath.Join(t.TempDir(), "out.ts")
				if err := tc.linkFn(entry, out); err != nil {
					t.Fatal(err)
				}
			}
			opts := tc.opts
			opts.EntryFile, opts.OutFile, opts.Threads = entry, out, 1
			var stdout, stderr bytes.Buffer
			err := runAOT(context.Background(), &stdout, &stderr, opts)
			if err == nil || !strings.Contains(err.Error(), "would overwrite the source") {
				t.Fatalf("expected an overwrite refusal, got %v\nstderr: %s", err, stderr.String())
			}
			assertSourceIntact(t, entry)
		})
	}
}

// TestEmitOnlyWorkerNeverOverwritesASource checks the Worker module path of
// a multi-core program, which is derived from -o, against the sources too.
func TestEmitOnlyWorkerNeverOverwritesASource(t *testing.T) {
	src, err := os.ReadFile("../../../../../experiments/bench/aot/bench_suite.vibe")
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	entry := filepath.Join(dir, "main.vibe")
	helper := filepath.Join(dir, "x.worker.ts")
	helperSrc := []byte("export const k = 1\n")
	src = append([]byte("import { k } from \"./x.worker.ts\"\n"), src...)
	if err := os.WriteFile(entry, src, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(helper, helperSrc, 0o644); err != nil {
		t.Fatal(err)
	}
	var stdout, stderr bytes.Buffer
	err = runAOT(context.Background(), &stdout, &stderr, Options{EntryFile: entry, Target: "bun", EmitOnly: true, OutFile: filepath.Join(dir, "x.ts"), Threads: 4})
	if err == nil || !strings.Contains(err.Error(), "would overwrite the source") {
		t.Fatalf("expected an overwrite refusal for the Worker module, got %v\nstderr: %s", err, stderr.String())
	}
	if raw, _ := os.ReadFile(helper); !bytes.Equal(raw, helperSrc) {
		t.Fatal("the Worker module overwrote an imported source")
	}
}

// TestCompileScriptIsNotMistakenForBunAOT checks that a project script named
// compile never runs: the probe runs from an empty directory outside the
// project, so a released Bun finds no script, and vibelang aot falls back to
// `bun build --compile`.
func TestCompileScriptIsNotMistakenForBunAOT(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the fake Bun is a POSIX shell script")
	}
	dir := t.TempDir()
	log := filepath.Join(dir, "calls.log")
	ran := filepath.Join(dir, "script-ran")
	bin := filepath.Join(dir, "bun")
	// The fake Bun runs the compile script of the nearest package.json at or
	// above its working directory, as a released Bun does.
	script := `#!/bin/sh
echo "$*" >> '` + log + `'
if [ "$1" = "compile" ]; then
  d="$PWD"
  while [ "$d" != / ] && [ ! -f "$d/package.json" ]; do d=$(dirname "$d"); done
  if grep -q compile "$d/package.json" 2>/dev/null; then : > '` + ran + `'; echo '$ tsc'; exit 0; fi
  echo 'error: Script not found "compile"' >&2; exit 1
fi
while [ $# -gt 0 ]; do
  if [ "$1" = "--outfile" ]; then shift; : > "$1"; fi
  shift
done
`
	if err := os.WriteFile(bin, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	entry := writeGuardEntry(t)
	project := filepath.Dir(entry)
	if err := os.WriteFile(filepath.Join(project, "package.json"), []byte(`{"scripts":{"compile":"tsc"}}`), 0o644); err != nil {
		t.Fatal(err)
	}
	t.Chdir(project)
	out := filepath.Join(t.TempDir(), "app")
	// A temporary directory inside the project, common in CI, puts the
	// probe directory under the project's package.json.
	if err := os.Mkdir(filepath.Join(project, "tmp"), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("TMPDIR", filepath.Join(project, "tmp"))
	var stdout, stderr bytes.Buffer
	if err := runAOT(context.Background(), &stdout, &stderr, Options{EntryFile: entry, Target: "bun", OutFile: out, BunBin: bin, Threads: 1, Trim: true}); err != nil {
		t.Fatalf("runAOT: %v\nstderr: %s", err, stderr.String())
	}
	if _, err := os.Stat(ran); err == nil {
		t.Fatal("the capability probe ran the project's compile script")
	}
	raw, err := os.ReadFile(log)
	if err != nil {
		t.Fatal(err)
	}
	calls := strings.Split(strings.TrimSpace(string(raw)), "\n")
	if len(calls) != 2 || calls[0] != "compile --help" || !strings.HasPrefix(calls[1], "build --compile ") {
		t.Fatalf("expected one probe then `bun build --compile`, got:\n%s", raw)
	}
}
