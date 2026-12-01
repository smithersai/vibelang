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

// copyBenchEntry copies the multi-core benchmark program, which emits a
// main and a Worker module, into a fresh directory and returns its path.
func copyBenchEntry(t *testing.T) (string, []byte) {
	t.Helper()
	raw, err := os.ReadFile("../../../../../experiments/bench/aot/bench_suite.vibe")
	if err != nil {
		t.Fatal(err)
	}
	entry := filepath.Join(t.TempDir(), "bench_suite.vibe")
	if err := os.WriteFile(entry, raw, 0o644); err != nil {
		t.Fatal(err)
	}
	return entry, raw
}

// FuzzPublishWindowCannotReplaceASource generates the interleaving the
// overwrite check cannot see: after the last check and before an output is
// renamed into place, a destination is replaced by a symlink or hard link to
// the entry, retargeted at the other output, or removed. The change is made
// at the first or second publication (the Worker module of a multi-core
// program) or at both. The hook must run at the generated point, the
// command must succeed with the generated outputs in place, and the entry
// keeps its bytes.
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
		entry, source := copyBenchEntry(t)
		opts := Options{EntryFile: entry, Target: "bun", EmitOnly: true, Threads: 4}
		publications := 2
		if native {
			entry = writeGuardEntry(t)
			source = []byte(guardSource)
			opts = Options{EntryFile: entry, Target: "native", PreviewNative: true, EmitOnly: true, Threads: 1}
			publications, when = 1, 0
		}
		dir := t.TempDir()
		opts.OutFile = filepath.Join(dir, "out.ts")
		if err := os.Symlink(filepath.Join(dir, "decoy.ts"), opts.OutFile); err != nil {
			t.Fatal(err)
		}
		calls, hits := 0, 0
		publishHook = func(dest string) {
			calls++
			if when != 2 && calls != 1+int(when)%2 {
				return
			}
			hits++
			plantInWindow(t, action, dest, entry, opts.OutFile)
		}
		t.Cleanup(func() { publishHook = nil })
		var stdout, stderr bytes.Buffer
		if err := runAOT(context.Background(), &stdout, &stderr, opts); err != nil {
			t.Fatalf("runAOT: %v\n%s", err, stderr.String())
		}
		if calls != publications || hits == 0 {
			t.Fatalf("publication hook ran %d times with %d changes; want %d publications and a change", calls, hits, publications)
		}
		if raw, _ := os.ReadFile(entry); !bytes.Equal(raw, source) {
			t.Fatalf("vibelang aot overwrote its input %s", entry)
		}
		if info, err := os.Lstat(opts.OutFile); err != nil || !info.Mode().IsRegular() {
			t.Fatalf("the main output is not the generated file: %v %v", info, err)
		}
	})
}

// plantInWindow replaces dest, inside the publication window, by a symlink
// or hard link to entry, a symlink to the main output, or nothing.
func plantInWindow(t *testing.T, action byte, dest, entry, mainOut string) {
	_ = os.Remove(dest)
	var err error
	switch action % 4 {
	case 0:
		err = os.Symlink(entry, dest)
	case 1:
		err = os.Link(entry, dest)
	case 2:
		err = os.Symlink(mainOut, dest)
	}
	if err != nil && !os.IsExist(err) {
		t.Error(err)
	}
}

// workerFixture returns the copied multi-core entry and its main and
// Worker destinations, with a previous main module in place.
func workerFixture(t *testing.T) (entry, mainOut, workerOut string) {
	t.Helper()
	entry, _ = copyBenchEntry(t)
	dir := t.TempDir()
	mainOut, workerOut = filepath.Join(dir, "out.ts"), filepath.Join(dir, "out.worker.ts")
	if err := os.WriteFile(mainOut, []byte("previous main\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	return entry, mainOut, workerOut
}

// TestWorkerDirectoryKeepsThePreviousMain checks that a Worker destination
// that is a directory is refused before the main module is replaced.
func TestWorkerDirectoryKeepsThePreviousMain(t *testing.T) {
	entry, mainOut, workerOut := workerFixture(t)
	if err := os.Mkdir(workerOut, 0o755); err != nil {
		t.Fatal(err)
	}
	var stdout, stderr bytes.Buffer
	err := runAOT(context.Background(), &stdout, &stderr, Options{EntryFile: entry, Target: "bun", EmitOnly: true, OutFile: mainOut, Threads: 4})
	if raw, _ := os.ReadFile(mainOut); err == nil || string(raw) != "previous main\n" {
		t.Fatalf("err %v; main output now %.80q, want the previous main kept", err, raw)
	}
}

// TestFailedWorkerRenameRestoresThePreviousMain checks that when the Worker
// module cannot be renamed into place, the main module already published is
// rolled back to its previous bytes.
func TestFailedWorkerRenameRestoresThePreviousMain(t *testing.T) {
	entry, mainOut, workerOut := workerFixture(t)
	publishHook = func(dest string) {
		if dest == workerOut {
			_ = os.MkdirAll(filepath.Join(workerOut, "busy"), 0o755)
		}
	}
	t.Cleanup(func() { publishHook = nil })
	var stdout, stderr bytes.Buffer
	err := runAOT(context.Background(), &stdout, &stderr, Options{EntryFile: entry, Target: "bun", EmitOnly: true, OutFile: mainOut, Threads: 4})
	if raw, _ := os.ReadFile(mainOut); err == nil || string(raw) != "previous main\n" {
		t.Fatalf("err %v; main output now %.80q, want the previous main restored", err, raw)
	}
}

// TestToolchainExeSuffixIsPublished checks a Bun that, as on Windows, writes
// its executable to the requested path with .exe appended: the executable
// is published at the destination with .exe appended, not lost.
func TestToolchainExeSuffixIsPublished(t *testing.T) {
	bun, _ := fakeReleasedBun(t)
	raw, err := os.ReadFile(bun)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(bun, bytes.Replace(raw, []byte(`: > "$1"`), []byte(`: > "$1.exe"`), 1), 0o755); err != nil {
		t.Fatal(err)
	}
	entry := writeGuardEntry(t)
	out := filepath.Join(t.TempDir(), "app")
	var stdout, stderr bytes.Buffer
	if err := runAOT(context.Background(), &stdout, &stderr, Options{EntryFile: entry, Target: "bun", OutFile: out, BunBin: bun, Threads: 1}); err != nil {
		t.Fatalf("runAOT: %v\n%s", err, stderr.String())
	}
	if _, err := os.Stat(out + ".exe"); err != nil {
		t.Fatalf("no executable at %s.exe: %v", out, err)
	}
}
