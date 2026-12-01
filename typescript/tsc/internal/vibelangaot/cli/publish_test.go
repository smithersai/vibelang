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

// TestHardLinkedOutputsArePublishedSeparately checks that a main module and
// Worker module whose destinations are hard links to one file each receive
// their own contents: publishing renames a fresh file into place instead of
// writing through the shared inode.
func TestHardLinkedOutputsArePublishedSeparately(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("hard links need privileges on Windows")
	}
	entry, err := filepath.Abs("../../../../../experiments/bench/aot/bench_suite.vibe")
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	mainOut, workerOut := filepath.Join(dir, "out.ts"), filepath.Join(dir, "out.worker.ts")
	if err := os.WriteFile(mainOut, []byte("old\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Link(mainOut, workerOut); err != nil {
		t.Fatal(err)
	}
	var stdout, stderr bytes.Buffer
	if err := runAOT(context.Background(), &stdout, &stderr, Options{EntryFile: entry, Target: "bun", EmitOnly: true, OutFile: mainOut, Threads: 4}); err != nil {
		t.Fatalf("runAOT: %v\nstderr: %s", err, stderr.String())
	}
	mainTS, _ := os.ReadFile(mainOut)
	workerTS, _ := os.ReadFile(workerOut)
	if bytes.Equal(mainTS, workerTS) || !strings.Contains(string(mainTS), "out.worker.ts") {
		t.Fatalf("the Worker module replaced the main module:\nmain: %.200s\nworker: %.200s", mainTS, workerTS)
	}
}

// FuzzPublishWindowCannotReplaceASource generates the interleaving the
// overwrite check cannot see: after the last check and before an output is
// renamed into place, a destination is replaced by a symlink or hard link to
// the entry, retargeted at the other output, or removed. Whichever output
// the change hits and whichever target emits, the entry keeps its bytes.
func FuzzPublishWindowCannotReplaceASource(f *testing.F) {
	if runtime.GOOS == "windows" {
		f.Skip("symlinks need privileges on Windows")
	}
	for action := range 4 {
		for when := range 3 {
			f.Add(byte(action), byte(when), false)
			f.Add(byte(action), byte(when), true)
		}
	}
	f.Fuzz(func(t *testing.T, action, when byte, native bool) {
		entry := writeGuardEntry(t)
		dir := t.TempDir()
		out := filepath.Join(dir, "out.ts")
		if err := os.Symlink(filepath.Join(dir, "decoy.ts"), out); err != nil {
			t.Fatal(err)
		}
		calls := 0
		publishHook = func(dest string) {
			calls++
			if calls != 1+int(when)%2 && when != 2 {
				return
			}
			_ = os.Remove(dest)
			var err error
			switch action % 4 {
			case 0:
				err = os.Symlink(entry, dest)
			case 1:
				err = os.Link(entry, dest)
			case 2:
				err = os.Symlink(out, dest)
			}
			if err != nil && !os.IsExist(err) {
				t.Error(err)
			}
		}
		t.Cleanup(func() { publishHook = nil })
		opts := Options{EntryFile: entry, Target: "bun", EmitOnly: true, OutFile: out, Threads: 1}
		if native {
			opts.Target, opts.PreviewNative = "native", true
		}
		var stdout, stderr bytes.Buffer
		_ = runAOT(context.Background(), &stdout, &stderr, opts)
		assertSourceIntact(t, entry)
	})
}
