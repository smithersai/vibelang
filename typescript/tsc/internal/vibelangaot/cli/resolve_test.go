package cli

import (
	"bytes"
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// TestBuildResolvesPackagesFromTheProject checks that the standalone build
// resolves npm imports, here effect for the EffectBridge, from the
// node_modules of the entry's project rather than from a temporary directory.
func TestBuildResolvesPackagesFromTheProject(t *testing.T) {
	bun, err := exec.LookPath("bun")
	if err != nil {
		t.Skip("bun is not on PATH")
	}
	effect, err := filepath.Abs("../../../../../experiments/node_modules")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(effect, "effect", "package.json")); err != nil {
		t.Skip("experiments/node_modules/effect is not installed")
	}
	project := t.TempDir()
	if err := os.Symlink(effect, filepath.Join(project, "node_modules")); err != nil {
		t.Fatal(err)
	}
	entry := filepath.Join(project, "main.vibe")
	src := "import { Effect } from \"effect\"\neffect function main(): number {\n  return try Effect.succeed(41)\n}\nconsole.log((await runPromise(main())) + 1)\n"
	if err := os.WriteFile(entry, []byte(src), 0o644); err != nil {
		t.Fatal(err)
	}
	out := filepath.Join(t.TempDir(), "app")
	var stdout, stderr bytes.Buffer
	err = runAOT(context.Background(), &stdout, &stderr, Options{EntryFile: entry, Target: "bun", OutFile: out, BunBin: bun, Threads: 1, Trim: true})
	if err != nil {
		t.Fatalf("runAOT: %v\n%s", err, stderr.String())
	}
	got, err := exec.Command(out).CombinedOutput()
	if err != nil || strings.TrimSpace(string(got)) != "42" {
		t.Fatalf("executable printed %q, err %v", got, err)
	}
	if leftovers, _ := filepath.Glob(filepath.Join(project, ".vibelang-aot-*")); len(leftovers) != 0 {
		t.Fatalf("build directory left behind: %v", leftovers)
	}
}
