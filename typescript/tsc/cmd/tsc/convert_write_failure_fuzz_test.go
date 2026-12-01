package main

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

// FuzzReplaceFileAtomicWriteFailure generates the bytes of an original file,
// the bytes of its replacement and the offset at which the write stops, and
// drives the production replacement path of `vibe convert --write`
// (replaceFileAtomic) through a writer that fails there. A failed write must
// leave the original byte for byte and no temporary file; a write that
// completes must leave exactly the replacement.
func FuzzReplaceFileAtomicWriteFailure(f *testing.F) {
	f.Add([]byte("effect function f() { return 1 }\n"), []byte("ef f(){return 1}\n"), uint16(0), true)
	f.Add([]byte("original"), []byte("converted output"), uint16(8), true)
	f.Add([]byte("original"), []byte("converted output"), uint16(16), true)
	f.Add([]byte("original"), []byte("converted output"), uint16(3), false)
	f.Add([]byte{}, []byte("x"), uint16(1), true)
	f.Add([]byte("a\r\nb\x00"), []byte{}, uint16(0), true)
	f.Add([]byte("long original that is longer than its replacement"), []byte("short"), uint16(2), true)
	f.Fuzz(func(t *testing.T, original, replacement []byte, offset uint16, fail bool) {
		dir := t.TempDir()
		path := filepath.Join(dir, "a.vibe")
		if err := os.WriteFile(path, original, 0o600); err != nil {
			t.Fatal(err)
		}
		stop := int(offset) % (len(replacement) + 1)
		interrupted := errors.New("write interrupted")
		err := replaceFileAtomic(path, replacement, func(file *os.File, data []byte) error {
			if !fail {
				return writeAll(file, data)
			}
			if _, werr := file.Write(data[:stop]); werr != nil {
				return werr
			}
			return interrupted
		})
		want := replacement
		if fail {
			want = original
			if !errors.Is(err, interrupted) {
				t.Fatalf("want the write error, got %v", err)
			}
		} else if err != nil {
			t.Fatal(err)
		}
		got, rerr := os.ReadFile(path)
		if rerr != nil || !bytes.Equal(got, want) {
			t.Fatalf("fail=%v stop=%d: file holds %q (%v), want %q", fail, stop, got, rerr, want)
		}
		if entries, _ := os.ReadDir(dir); len(entries) != 1 {
			t.Fatalf("temporary file left behind: %v", entries)
		}
	})
}
