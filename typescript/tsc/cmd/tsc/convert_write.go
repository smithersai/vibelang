package main

import (
	"fmt"
	"io"
	"os"
	"path/filepath"
)

// writeAll writes data to f in full.
func writeAll(f *os.File, data []byte) error {
	_, err := f.Write(data)
	return err
}

// replaceFileAtomic replaces path with data without ever exposing a partial
// file: it writes a temporary sibling with the original's permissions, syncs
// and closes it, then renames it over the original. On any failure the
// original is untouched and the temporary file is removed. A symlink is
// followed so the link itself survives.
func replaceFileAtomic(path string, data []byte, write func(*os.File, []byte) error) (err error) {
	target, err := filepath.EvalSymlinks(path)
	if err != nil {
		return err
	}
	info, err := os.Stat(target)
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(target), "."+filepath.Base(target)+".convert-*")
	if err != nil {
		return err
	}
	closed := false
	defer func() {
		if err != nil {
			if !closed {
				tmp.Close()
			}
			os.Remove(tmp.Name())
		}
	}()
	if err = write(tmp, data); err != nil {
		return err
	}
	if err = tmp.Chmod(info.Mode().Perm()); err != nil {
		return err
	}
	if err = tmp.Sync(); err != nil {
		return err
	}
	closed = true
	if err = tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), target)
}

// convertStdout receives converted source that is not written to a file.
var convertStdout io.Writer = os.Stdout

// printConverted writes converted source to convertStdout and returns the
// exit status: 1 when the destination did not take every byte.
func printConverted(out string) int {
	n, err := io.WriteString(convertStdout, out)
	if err == nil && n < len(out) {
		err = io.ErrShortWrite
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "vibe convert: writing output:", err)
		return 1
	}
	return 0
}
