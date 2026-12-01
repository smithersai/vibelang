package cli

import (
	"os"
	"path/filepath"

	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot"
)

// publishHook, when a test sets it, runs after the last overwrite check and
// just before each staged artifact is renamed into place, so tests can
// change the destination inside that window.
var publishHook func(dest string)

// stagedOutput is an artifact built at tmp and published at dest.
type stagedOutput struct{ tmp, dest string }

// newStageDir creates a private directory beside dest, on the same file
// system, so a staged artifact can be renamed into place atomically.
func newStageDir(dest string) (string, error) {
	return os.MkdirTemp(filepath.Dir(dest), ".vibelang-aot-*")
}

// stageFile writes data under stageDir with dest's base name and returns
// the pair to publish.
func stageFile(stageDir, dest string, data []byte) (stagedOutput, error) {
	tmp := filepath.Join(stageDir, filepath.Base(dest))
	return stagedOutput{tmp: tmp, dest: dest}, os.WriteFile(tmp, data, 0o644)
}

// publish renames each staged artifact onto its destination. It checks the
// destination against the loaded sources again first, and rename replaces
// the directory entry instead of writing through it: a symlink retargeted
// at a source after the check is itself replaced, and an inode hard-linked
// from a source, or from another output, keeps its bytes.
func publish(prog *vibelangaot.Program, outputs ...stagedOutput) error {
	for _, out := range outputs {
		if err := refuseSourceOverwrite(prog, out.dest); err != nil {
			return err
		}
		if publishHook != nil {
			publishHook(out.dest)
		}
		if err := os.Rename(out.tmp, out.dest); err != nil {
			return err
		}
	}
	return nil
}
