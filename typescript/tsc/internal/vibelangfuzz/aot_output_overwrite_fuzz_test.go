package vibelangfuzz

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"testing"

	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot/cli"
)

// aotOutputCase is a generated source layout and the -o path of one AOT run.
type aotOutputCase struct {
	sources map[string]string // path relative to the project directory
	out     string            // absolute output path
	args    []string          // flags before the entry file
	aliases bool              // out names a loaded source file
}

const aotOutputAliasKinds = 9

// FuzzAOTOutputOverwrite generates the ways an -o path can name a source
// file of the program (the entry or an imported module, directly, through a
// symbolic link, a hard link, a linked directory or dot segments, and as the
// worker module written beside the main output), for both targets with and
// without --emit-only. No run may change a source file, and a run whose
// output names one must fail.
func FuzzAOTOutputOverwrite(f *testing.F) {
	startShortBudget(f)
	p0Seeds(f.Add, aotOutputAliasKinds, []byte{0, 0, 0, 1, 3}, []byte{1, 1, 1, 1, 7}, []byte{0, 1, 0, 0, 2})
	f.Fuzz(func(t *testing.T, seed []byte) {
		dir := t.TempDir()
		c, err := generateAOTOutputCase(dir, seed)
		if err != nil {
			t.Skip(err) // the file system has no links
		}
		sys := &aotEmitSystem{}
		status := cli.Command(context.Background(), sys, append(c.args, filepath.Join(dir, "main.vibe"), "-o", c.out))
		for name, want := range c.sources {
			got, err := os.ReadFile(filepath.Join(dir, name))
			if err != nil || string(got) != want {
				t.Fatalf("seed %x: vibelang aot %v -o %s changed the source file %s (read error %v) to %d bytes starting:\n%s", seed, c.args, c.out, name, err, len(got), got[:min(len(got), 200)])
			}
		}
		if c.aliases && status == 0 {
			t.Fatalf("seed %x: vibelang aot %v -o %s succeeded although the output names a source file", seed, c.args, c.out)
		}
		if !c.aliases && status != 0 {
			t.Fatalf("seed %x: vibelang aot %v -o %s exited %d: %s", seed, c.args, c.out, status, sys.output.String())
		}
	})
}

func generateAOTOutputCase(dir string, seed []byte) (aotOutputCase, error) {
	b := &p0Bytes{data: seed}
	kind, native, emitOnly, inSubdir, k := b.pick(aotOutputAliasKinds), b.flag(), b.flag(), b.flag(), b.pick(50)
	lib := "lib.vibe"
	if inSubdir {
		lib = "sub/lib.vibe"
	}
	c := aotOutputCase{aliases: kind < 7, sources: map[string]string{
		lib: "export function helper(n: number): number { return n * 2 }\n",
		"main.vibe": fmt.Sprintf("import { helper } from \"./%s\"\neffect function work(n: number): number { return helper(n) + 1 }\n"+
			"export effect function main(): number { return try work(%d) }\n", lib[:len(lib)-len(".vibe")], k),
	}}
	if kind == 8 {
		// The worker module of -o gen.ts is gen.worker.ts, here a source module.
		native, emitOnly, c.aliases = false, true, true
		c.sources = map[string]string{
			"gen.worker.ts": "export function helper(n: number): number { return n * 2 }\n",
			"main.vibe":     "import { helper } from \"./gen.worker.ts\"\nconst doubled = helper(2)\n" + generateAOTDiffPair([]byte{5, 1, byte(k)}).VibeSource,
		}
	}
	for name, text := range c.sources {
		if err := os.MkdirAll(filepath.Dir(filepath.Join(dir, name)), 0o700); err != nil {
			return c, err
		}
		if err := os.WriteFile(filepath.Join(dir, name), []byte(text), 0o600); err != nil {
			return c, err
		}
	}
	if native {
		c.args = append(c.args, "--target=native", "--preview-native")
	}
	if emitOnly || !c.aliases {
		c.args = append(c.args, "--emit-only")
	}
	entry, module := filepath.Join(dir, "main.vibe"), filepath.Join(dir, lib)
	var err error
	switch kind {
	case 0:
		c.out = entry
	case 1:
		c.out = module
	case 2:
		c.out = filepath.Join(dir, "entry-link.ts")
		err = os.Symlink(entry, c.out)
	case 3:
		c.out = filepath.Join(dir, "entry-hard.ts")
		err = os.Link(entry, c.out)
	case 4:
		c.out = filepath.Join(dir, "module-link.ts")
		err = os.Symlink(module, c.out)
	case 5:
		c.out = dir + string(filepath.Separator) + "other" + string(filepath.Separator) + ".." + string(filepath.Separator) + "main.vibe"
		err = os.Mkdir(filepath.Join(dir, "other"), 0o700)
	case 6:
		c.out = filepath.Join(dir, "dir-link", filepath.Base(lib))
		err = os.Symlink(filepath.Dir(module), filepath.Join(dir, "dir-link"))
	case 7:
		c.out = filepath.Join(dir, "fresh.out")
	default:
		c.out = filepath.Join(dir, "gen.ts")
	}
	return c, err
}
