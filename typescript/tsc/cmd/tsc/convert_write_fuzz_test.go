package main

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

var convertWriteModes = [...]os.FileMode{0o600, 0o640, 0o644, 0o755, 0o400, 0o664}

// FuzzReplaceFileAtomic generates the interruption point of `vibe convert
// --write` (a P0 review finding: a write that failed part-way destroyed the
// original): the original and converted contents, the file's permissions,
// whether the path is a symbolic link, how the write is split into chunks,
// and after how many bytes the device fills. A failed replacement must leave
// the original bytes, permissions and link in place and no temporary file; a
// completed one must hold exactly the converted bytes under the same
// permissions.
func FuzzReplaceFileAtomic(f *testing.F) {
	f.Add([]byte("effect function f() { return 1 }\n"), []byte("const f = () => 1\n"), uint16(0), uint8(0), uint8(1), false)
	f.Add([]byte("original"), []byte("converted output"), uint16(8), uint8(3), uint8(3), true)
	f.Add([]byte("a much longer original file body\n"), []byte("short"), uint16(5), uint8(4), uint8(1), false)
	f.Add([]byte{}, []byte("grown from empty"), uint16(1), uint8(1), uint8(0), true)
	f.Add([]byte("kept"), bytes.Repeat([]byte("x"), 70000), uint16(65535), uint8(2), uint8(200), false)
	f.Add([]byte("done"), []byte("all of it"), uint16(60000), uint8(5), uint8(2), true)
	f.Fuzz(func(t *testing.T, original, converted []byte, failAfter uint16, mode, chunk uint8, viaLink bool) {
		dir := t.TempDir()
		target := filepath.Join(dir, "a.vibe")
		perm := convertWriteModes[int(mode)%len(convertWriteModes)]
		if err := os.WriteFile(target, original, 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.Chmod(target, perm); err != nil {
			t.Fatal(err)
		}
		path := target
		if viaLink {
			path = filepath.Join(dir, "link.vibe")
			if err := os.Symlink(target, path); err != nil {
				t.Skip(err)
			}
		}
		full := errors.New("no space left on device")
		fails := int(failAfter) < len(converted)
		err := replaceFileAtomic(path, converted, func(file *os.File, data []byte) error {
			limit := min(int(failAfter), len(data))
			for at := 0; at < limit; at += int(chunk) + 1 {
				if _, err := file.Write(data[at:min(at+int(chunk)+1, limit)]); err != nil {
					return err
				}
			}
			if fails {
				return full
			}
			return nil
		})
		want := converted
		if fails {
			want = original
			if !errors.Is(err, full) {
				t.Fatalf("a write that failed after %d of %d bytes returned %v", failAfter, len(converted), err)
			}
		} else if err != nil {
			t.Fatalf("a complete write failed: %v", err)
		}
		got, readErr := os.ReadFile(target)
		if readErr != nil || !bytes.Equal(got, want) {
			t.Fatalf("after a write that failed=%t at byte %d the file holds %q (read error %v), want %q", fails, failAfter, got, readErr, want)
		}
		if info, err := os.Stat(target); err != nil || info.Mode().Perm() != perm {
			t.Fatalf("permissions changed from %v: %v %v", perm, info, err)
		}
		if info, err := os.Lstat(path); err != nil || viaLink != (info.Mode()&os.ModeSymlink != 0) {
			t.Fatalf("the path's link status changed: %v %v", info, err)
		}
		entries, _ := os.ReadDir(dir)
		if want := map[bool]int{false: 1, true: 2}[viaLink]; len(entries) != want {
			t.Fatalf("a temporary file was left behind: %v", entries)
		}
	})
}
