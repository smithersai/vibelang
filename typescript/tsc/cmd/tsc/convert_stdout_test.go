package main

import (
	"errors"
	"io"
	"os"
	"path/filepath"
	"testing"
)

type failingWriter struct{}

func (failingWriter) Write(p []byte) (int, error) {
	return len(p) / 2, errors.New("no space left on device")
}

func withConvertStdout(t *testing.T, w io.Writer) {
	t.Helper()
	prev := convertStdout
	convertStdout = w
	t.Cleanup(func() { convertStdout = prev })
}

// A conversion whose output cannot be written in full must not exit zero: a
// build would otherwise consume the truncated file.
func TestRunConvertFileReportsStdoutWriteFailure(t *testing.T) {
	path := filepath.Join(t.TempDir(), "a.vibe")
	if err := os.WriteFile(path, []byte("effect function f() { return 1 }\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	withConvertStdout(t, failingWriter{})
	if code := runConvert([]string{"--to=machine", path}); code == 0 {
		t.Fatal("runConvert exited 0 although stdout lost the converted file")
	}
}

func TestRunConvertStdinReportsStdoutWriteFailure(t *testing.T) {
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := w.WriteString("effect function f() { return 1 }\n"); err != nil {
		t.Fatal(err)
	}
	w.Close()
	prev := os.Stdin
	os.Stdin = r
	t.Cleanup(func() { os.Stdin = prev; r.Close() })
	withConvertStdout(t, failingWriter{})
	if code := runConvert([]string{"--to=machine", "--stdin-filepath=a.vibe", "-"}); code == 0 {
		t.Fatal("runConvert exited 0 although stdout lost the converted source")
	}
}
