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

// fakeReleasedBun writes a stand-in for a released Bun: it has no `compile`
// subcommand, records every invocation, and creates the --outfile of a build.
func fakeReleasedBun(t *testing.T) (bin string, log string) {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("the fake Bun is a POSIX shell script")
	}
	dir := t.TempDir()
	log = filepath.Join(dir, "calls.log")
	bin = filepath.Join(dir, "bun")
	script := `#!/bin/sh
echo "$*" >> '` + log + `'
if [ "$1" = "compile" ]; then echo 'error: Script not found "compile"' >&2; exit 1; fi
while [ $# -gt 0 ]; do
  if [ "$1" = "--outfile" ]; then shift; : > "$1"; fi
  shift
done
`
	if err := os.WriteFile(bin, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	return bin, log
}

// TestReleasedBunFallsBackToBuildCompile checks that a Bun without the AOT
// `bun compile` subcommand still produces an executable, bundling the Worker
// module of a multi-core program as a second entry point.
func TestReleasedBunFallsBackToBuildCompile(t *testing.T) {
	bun, log := fakeReleasedBun(t)
	entry, err := filepath.Abs("../../../../../experiments/bench/aot/bench_suite.vibe")
	if err != nil {
		t.Fatal(err)
	}
	out := filepath.Join(t.TempDir(), "bench")
	var stdout, stderr bytes.Buffer
	err = runAOT(context.Background(), &stdout, &stderr, Options{EntryFile: entry, Target: "bun", OutFile: out, BunBin: bun, Threads: 4, Trim: true})
	if err != nil {
		t.Fatalf("runAOT: %v\nstderr: %s", err, stderr.String())
	}
	if _, err := os.Stat(out); err != nil {
		t.Fatalf("no executable at %s: %v", out, err)
	}
	raw, err := os.ReadFile(log)
	if err != nil {
		t.Fatal(err)
	}
	calls := strings.Split(strings.TrimSpace(string(raw)), "\n")
	last := calls[len(calls)-1]
	if !strings.HasPrefix(last, "build --compile ") || !strings.Contains(last, "main.aot.ts") || !strings.Contains(last, "main.aot.worker.ts") {
		t.Fatalf("expected `bun build --compile` with the main and Worker modules, got calls:\n%s", raw)
	}
	if !strings.Contains(stderr.String(), "bun build --compile") {
		t.Errorf("expected a note that the fallback build skips --trim, got stderr:\n%s", stderr.String())
	}
}

// TestReleasedBunRejectsExplain checks that --explain, which only the Bun AOT
// build implements, fails with a clear message on a released Bun.
func TestReleasedBunRejectsExplain(t *testing.T) {
	bun, _ := fakeReleasedBun(t)
	entry, err := filepath.Abs("../../../../../experiments/bench/aot/hello.vibe")
	if err != nil {
		t.Fatal(err)
	}
	out := filepath.Join(t.TempDir(), "hello")
	var stdout, stderr bytes.Buffer
	err = runAOT(context.Background(), &stdout, &stderr, Options{EntryFile: entry, Target: "bun", OutFile: out, BunBin: bun, Threads: 1, Explain: "json"})
	if err == nil || !strings.Contains(err.Error(), "--explain") {
		t.Fatalf("expected an --explain error, got %v", err)
	}
}

// TestUnlowerableProgramReportsDiagnosticAndWritesNothing checks that a form
// the Bun backend leaves unlowered fails the command with an AOT diagnostic
// that points into the .vibe source, and that no output file is written.
func TestUnlowerableProgramReportsDiagnosticAndWritesNothing(t *testing.T) {
	tmp := t.TempDir()
	entry := filepath.Join(tmp, "main.vibe")
	src := "effect function main(): void {\n  try Console.log(\"hi\")\n}\nrunPromise(main())\n"
	if err := os.WriteFile(entry, []byte(src), 0o644); err != nil {
		t.Fatal(err)
	}
	out := filepath.Join(tmp, "main.aot.ts")
	var stdout, stderr bytes.Buffer
	err := runAOT(context.Background(), &stdout, &stderr, Options{EntryFile: entry, Target: "bun", OutFile: out, EmitOnly: true, Threads: 1})
	if err == nil {
		t.Fatal("expected vibelang aot to refuse a program with an unlowered Console call")
	}
	if want := entry + ":2:7: error AOT003: vibelang aot cannot lower Console"; !strings.Contains(stderr.String(), want) {
		t.Fatalf("stderr missing %q:\n%s", want, stderr.String())
	}
	if _, err := os.Stat(out); !os.IsNotExist(err) {
		t.Fatalf("expected no output file, stat err = %v", err)
	}
}
