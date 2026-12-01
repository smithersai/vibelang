package main

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

// P0 (review round 1): `vibe convert --write` truncated the source before a
// failed write, destroying it. Generated original bytes, replacement bytes,
// permissions and failure offsets drive replaceFileAtomic: every failed
// replacement must leave the original bytes and mode in place and remove its
// temporary sibling, and every successful one must install the replacement
// whole with the original's mode.
func FuzzReplaceFileAtomic(f *testing.F) {
	f.Add([]byte("effect function f() { return 1 }\n"), []byte("ef f() { return 1 }\n"), uint16(3), uint8(0))
	f.Add([]byte("original"), []byte("converted output"), uint16(8), uint8(1))
	f.Add([]byte("original"), []byte(""), uint16(0), uint8(2))
	f.Add([]byte(""), []byte("x"), uint16(2), uint8(3))
	f.Add([]byte("a\x00b"), []byte("longer replacement than the original"), uint16(36), uint8(5))
	f.Add([]byte("kept"), []byte("new"), uint16(4), uint8(6))
	f.Fuzz(checkReplaceFileAtomic)
}

func checkReplaceFileAtomic(t *testing.T, original, replacement []byte, failAt uint16, shape uint8) {
	dir := t.TempDir()
	target := filepath.Join(dir, "a.vibe")
	mode := []os.FileMode{0o600, 0o640, 0o644, 0o755}[shape%4]
	if err := os.WriteFile(target, original, mode); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(target, mode); err != nil {
		t.Fatal(err)
	}
	path, entries := target, 1
	if shape&4 != 0 {
		path, entries = filepath.Join(dir, "link.vibe"), 2
		if err := os.Symlink(target, path); err != nil {
			t.Skip("symlinks are not available here")
		}
	}
	// stage <= len(replacement): the destination fills after stage bytes.
	// stage == len(replacement)+1: every byte is written.
	stage := int(failAt) % (len(replacement) + 2)
	full := errors.New("no space left on device")
	err := replaceFileAtomic(path, replacement, func(file *os.File, data []byte) error {
		if stage > len(data) {
			return writeAll(file, data)
		}
		if _, werr := file.Write(data[:stage]); werr != nil {
			return werr
		}
		return full
	})
	want := replacement
	if stage <= len(replacement) {
		want = original
		if !errors.Is(err, full) {
			t.Fatalf("a write that failed after %d of %d bytes returned %v", stage, len(replacement), err)
		}
	} else if err != nil {
		t.Fatalf("a complete write returned %v", err)
	}
	got, readErr := os.ReadFile(path)
	if readErr != nil || !bytes.Equal(got, want) {
		t.Fatalf("after stage %d of %d the file holds %q (%v), want %q", stage, len(replacement), got, readErr, want)
	}
	info, statErr := os.Stat(target)
	if statErr != nil || info.Mode().Perm() != mode {
		t.Fatalf("mode is %v (%v), want %v", info.Mode().Perm(), statErr, mode)
	}
	left, _ := os.ReadDir(dir)
	if len(left) != entries {
		t.Fatalf("a temporary file was left behind: %v", left)
	}
	if shape&4 != 0 {
		if link, lerr := os.Lstat(path); lerr != nil || link.Mode()&os.ModeSymlink == 0 {
			t.Fatalf("the symlink was replaced by a file: %v %v", link, lerr)
		}
	}
}

// The fuzz target's property over a fixed deterministic sweep of contents,
// modes and failure offsets, so plain `go test` covers several hundred.
func TestReplaceFileAtomicSweep(t *testing.T) {
	t.Parallel()
	state := uint32(0x8201)
	next := func() uint32 {
		state = state*1664525 + 1013904223
		return state >> 8
	}
	blob := func() []byte {
		out := make([]byte, next()%48)
		for i := range out {
			out[i] = byte(next())
		}
		return out
	}
	for range 300 {
		checkReplaceFileAtomic(t, blob(), blob(), uint16(next()), uint8(next()))
	}
}
