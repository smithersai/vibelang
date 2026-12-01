package cli

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"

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

// publish renames each staged artifact onto its destination. Every
// destination is checked against the loaded sources, and refused if it is a
// directory or repeats another, before the first rename, so a bad worker
// destination cannot leave a new main module behind. A destination that
// exists is first renamed aside and is restored if a later rename fails.
// rename replaces the directory entry instead of writing through it: a
// symlink retargeted at a source after the check is itself replaced, and an
// inode hard-linked from a source, or from another output, keeps its bytes.
func publish(prog *vibelangaot.Program, outputs ...stagedOutput) error {
	for i := range outputs {
		outputs[i] = withToolchainExe(outputs[i])
	}
	if err := checkDestinations(prog, outputs); err != nil {
		return err
	}
	var done []publishedOutput
	for i, out := range outputs {
		p, err := publishOne(prog, out, fmt.Sprintf("%s.prev%d", out.tmp, i))
		if err != nil {
			rollBack(done)
			return err
		}
		done = append(done, p)
	}
	return nil
}

// publishedOutput records a published destination and where its previous
// entry, if it had one, was moved.
type publishedOutput struct{ dest, prev string }

// publishOne moves out.dest aside to prev, when it exists, and renames the
// staged artifact into place. On failure it puts the previous entry back.
func publishOne(prog *vibelangaot.Program, out stagedOutput, prev string) (publishedOutput, error) {
	if err := refuseSourceOverwrite(prog, out.dest); err != nil {
		return publishedOutput{}, err
	}
	p := publishedOutput{dest: out.dest}
	if _, err := os.Lstat(out.dest); err == nil {
		if err := os.Rename(out.dest, prev); err != nil {
			return publishedOutput{}, err
		}
		p.prev = prev
	}
	if publishHook != nil {
		publishHook(out.dest)
	}
	if err := os.Rename(out.tmp, out.dest); err != nil {
		rollBack([]publishedOutput{p})
		return publishedOutput{}, err
	}
	return p, nil
}

// rollBack restores the previous entry of each published destination, in
// reverse order, and removes a destination that had none.
func rollBack(done []publishedOutput) {
	for i := len(done) - 1; i >= 0; i-- {
		if done[i].prev != "" {
			_ = os.Rename(done[i].prev, done[i].dest)
		} else {
			_ = os.Remove(done[i].dest)
		}
	}
}

// checkDestinations refuses the whole set when any destination names a
// loaded source, is an existing directory, or repeats another destination.
func checkDestinations(prog *vibelangaot.Program, outputs []stagedOutput) error {
	seen := map[string]bool{}
	for _, out := range outputs {
		if err := refuseSourceOverwrite(prog, out.dest); err != nil {
			return err
		}
		if info, err := os.Lstat(out.dest); err == nil && info.IsDir() {
			return fmt.Errorf("vibelang aot: output %s is a directory", out.dest)
		}
		abs, err := filepath.Abs(out.dest)
		if err != nil {
			return err
		}
		if seen[abs] {
			return fmt.Errorf("vibelang aot: two outputs would be written to %s", out.dest)
		}
		seen[abs] = true
	}
	return nil
}

// withToolchainExe follows a toolchain that appended .exe to the output it
// was asked for, as Bun and MinGW cc do on Windows: the artifact is
// published under the destination with .exe appended too.
func withToolchainExe(out stagedOutput) stagedOutput {
	if _, err := os.Lstat(out.tmp); err == nil {
		return out
	}
	if _, err := os.Lstat(out.tmp + ".exe"); err != nil {
		return out
	}
	out.tmp += ".exe"
	if !strings.EqualFold(filepath.Ext(out.dest), ".exe") {
		out.dest += ".exe"
	}
	return out
}
