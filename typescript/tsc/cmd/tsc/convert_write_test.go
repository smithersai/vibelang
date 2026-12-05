package main

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestReplaceFileAtomicKeepsOriginalOnWriteFailure(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "a.vibe")
	if err := os.WriteFile(path, []byte("original"), 0o600); err != nil {
		t.Fatal(err)
	}
	full := errors.New("no space left on device")
	err := replaceFileAtomic(path, []byte("converted output"), func(f *os.File, data []byte) error {
		if _, werr := f.Write(data[:len(data)/2]); werr != nil {
			return werr
		}
		return full
	})
	if !errors.Is(err, full) {
		t.Fatalf("want the write error, got %v", err)
	}
	got, _ := os.ReadFile(path)
	if string(got) != "original" {
		t.Fatalf("original was damaged: %q", got)
	}
	entries, _ := os.ReadDir(dir)
	if len(entries) != 1 {
		t.Fatalf("temporary file left behind: %v", entries)
	}
}

func TestReplaceFileAtomicPreservesPermissions(t *testing.T) {
	path := filepath.Join(t.TempDir(), "a.vibe")
	if err := os.WriteFile(path, []byte("original"), 0o640); err != nil {
		t.Fatal(err)
	}
	if err := replaceFileAtomic(path, []byte("converted"), writeAll); err != nil {
		t.Fatal(err)
	}
	got, _ := os.ReadFile(path)
	info, _ := os.Stat(path)
	if string(got) != "converted" || info.Mode().Perm() != 0o640 {
		t.Fatalf("got %q mode %v", got, info.Mode().Perm())
	}
}

func TestRunConvertWriteReplacesFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "a.vibe")
	if err := os.WriteFile(path, []byte("effect function f() { return 1 }\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if code := runConvert([]string{"--to=machine", "--write", path}); code != 0 {
		t.Fatalf("exit %d", code)
	}
	got, _ := os.ReadFile(path)
	info, _ := os.Stat(path)
	if string(got) == "effect function f() { return 1 }\n" || info.Mode().Perm() != 0o600 {
		t.Fatalf("got %q mode %v", got, info.Mode().Perm())
	}
}
