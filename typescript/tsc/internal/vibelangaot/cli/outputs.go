package cli

import (
	"fmt"
	"os"

	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot"
)

// checkOutputs refuses an output path that names a source file the program
// loaded, so a build never replaces its own input. Two paths name one file
// when they resolve to it, including through a symbolic or a hard link. An
// empty path, and a path where no file exists yet, replaces nothing.
func checkOutputs(prog *vibelangaot.Program, outputs ...string) error {
	for _, out := range outputs {
		if out == "" {
			continue
		}
		target, err := os.Stat(out)
		if err != nil {
			continue
		}
		for _, file := range prog.SourceFiles {
			source, err := os.Stat(string(file.FileName()))
			if err == nil && os.SameFile(target, source) {
				return fmt.Errorf("output %s would overwrite the source file %s; choose another -o path", out, file.FileName())
			}
		}
	}
	return nil
}
