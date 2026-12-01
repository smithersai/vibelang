package main

import (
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
