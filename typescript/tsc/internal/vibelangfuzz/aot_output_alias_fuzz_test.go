package vibelangfuzz

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot/cli"
)

const aotAliasEntry = `import { k } from "./helper.ts"
effect function chunk(n: number, work: number): number {
  let acc = n
  for (let i = 0; i < work; i++) { acc = (acc * 33 + i) | 0 }
  return acc
}
export effect function main(): number {
  const r = try.all [chunk(k, 3), chunk(k + 1, 4)]
  return r[0] + r[1]
}
`

const aotAliasHelper = "export const k: number = 5\n"

// aotAliasKinds names how a generated destination relates to the sources:
// a fresh path, the entry itself, a relative spelling of it, a symlink or
// hard link to the entry or to the imported helper, or a path hard-linked to
// the other generated output.
var aotAliasKinds = [...]string{"fresh", "entry", "relative-entry", "symlink-entry", "hardlink-entry", "symlink-helper", "hardlink-helper", "hardlink-sibling"}

// aotAliasPlan is one generated vibelang aot invocation.
type aotAliasPlan struct {
	target, mode     string
	threads          int
	mainKind, worker string
}

func decodeAOTAliasPlan(seed []byte) aotAliasPlan {
	var b [4]byte
	copy(b[:], seed)
	p := aotAliasPlan{target: "bun", mode: "emit-only", threads: 1 + int(b[1]>>4)%2}
	if b[0]%2 == 1 {
		p.target = "native"
	}
	if b[0]/2%2 == 1 {
		p.mode = "build"
	}
	p.mainKind = aotAliasKinds[int(b[2])%len(aotAliasKinds)]
	p.worker = aotAliasKinds[int(b[3])%len(aotAliasKinds)]
	return p
}

// placeAOTAlias makes path relate to the sources as kind says and returns
// the spelling to pass on the command line.
func placeAOTAlias(t *testing.T, dir, path, kind, sibling string) string {
	t.Helper()
	entry, helper := filepath.Join(dir, "main.vibe"), filepath.Join(dir, "helper.ts")
	var err error
	switch kind {
	case "entry":
		return entry
	case "relative-entry":
		rel, relErr := filepath.Rel(mustGetwd(t), entry)
		if relErr != nil {
			t.Fatal(relErr)
		}
		return rel
	case "symlink-entry":
		err = os.Symlink(entry, path)
	case "hardlink-entry":
		err = os.Link(entry, path)
	case "symlink-helper":
		err = os.Symlink(helper, path)
	case "hardlink-helper":
		err = os.Link(helper, path)
	case "hardlink-sibling":
		if err = os.WriteFile(sibling, []byte("old\n"), 0o644); err == nil {
			err = os.Link(sibling, path)
		}
	}
	if err != nil && !os.IsExist(err) {
		t.Fatal(err)
	}
	return path
}

func mustGetwd(t *testing.T) string {
	t.Helper()
	wd, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	return wd
}

// FuzzAOTOutputNeverOverwritesASource generates vibelang aot destinations
// for both targets and modes: direct, relative, symlinked and hard-linked
// aliases of the entry and of an imported module, for the main output and
// for the Worker module derived from it. Every loaded source must keep its
// bytes, a destination that is a source must be refused, and two outputs
// that share an inode must each receive their own contents.
func FuzzAOTOutputNeverOverwritesASource(f *testing.F) {
	startShortBudget(f)
	if runtime.GOOS == "windows" {
		f.Skip("symlinks need privileges on Windows")
	}
	for target := range 4 {
		for kind := range len(aotAliasKinds) {
			f.Add([]byte{byte(target), 0x10, byte(kind), 0})
			f.Add([]byte{byte(target), 0x00, 0, byte(kind)})
		}
	}
	f.Fuzz(func(t *testing.T, seed []byte) {
		plan := decodeAOTAliasPlan(seed)
		if plan.target == "native" {
			if _, err := exec.LookPath("cc"); err != nil {
				t.Skip("cc is unavailable")
			}
		}
		dir := t.TempDir()
		entry, helper := filepath.Join(dir, "main.vibe"), filepath.Join(dir, "helper.ts")
		if err := os.WriteFile(entry, []byte(aotAliasEntry), 0o644); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(helper, []byte(aotAliasHelper), 0o644); err != nil {
			t.Fatal(err)
		}
		mainOut, workerOut := filepath.Join(dir, "out.ts"), filepath.Join(dir, "out.worker.ts")
		out := placeAOTAlias(t, dir, mainOut, plan.mainKind, workerOut)
		if plan.target == "bun" && plan.mode == "emit-only" && out == mainOut {
			placeAOTAlias(t, dir, workerOut, plan.worker, mainOut)
		}
		args := []string{entry, "--target=" + plan.target, "--threads", fmt.Sprint(plan.threads), "-o", out, "--bun", "/nonexistent/bun"}
		if plan.target == "native" {
			args = append(args, "--preview-native")
		}
		if plan.mode == "emit-only" {
			args = append(args, "--emit-only")
		}
		sys := &aotEmitSystem{}
		status := cli.Command(context.Background(), sys, args)
		for path, want := range map[string]string{entry: aotAliasEntry, helper: aotAliasHelper} {
			if raw, err := os.ReadFile(path); err != nil || string(raw) != want {
				t.Fatalf("%+v: vibelang aot (status %d) changed the source %s to %q (%v)\n%s", plan, status, path, raw, err, sys.output.String())
			}
		}
		if plan.mainKind != "fresh" && plan.mainKind != "hardlink-sibling" && status == 0 {
			t.Fatalf("%+v: vibelang aot accepted a destination that is a source\n%s", plan, sys.output.String())
		}
		if status == 0 && plan.target == "bun" && plan.mode == "emit-only" {
			mainTS, _ := os.ReadFile(mainOut)
			if workerTS, err := os.ReadFile(workerOut); err == nil && string(mainTS) == string(workerTS) {
				t.Fatalf("%+v: the Worker module replaced the main module", plan)
			}
		}
	})
}
