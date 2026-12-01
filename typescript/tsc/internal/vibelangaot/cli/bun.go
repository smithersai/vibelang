package cli

import (
	"context"
	"fmt"
	"io"
	"os/exec"
	"path/filepath"

	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot/aotcheck"
)

// reportDiagnostics prints diags to stderr and returns an error when there
// are any: vibelang aot never writes a program it could not lower.
func reportDiagnostics(stderr io.Writer, diags []aotcheck.Diagnostic) error {
	if len(diags) == 0 {
		return nil
	}
	for _, d := range diags {
		fmt.Fprintln(stderr, d.String())
	}
	return fmt.Errorf("%d form(s) cannot be compiled ahead of time; compile this program with vibelang instead", len(diags))
}

// cCompiler returns clang when it is on PATH, else cc.
func cCompiler() string {
	if _, err := exec.LookPath("clang"); err == nil {
		return "clang"
	}
	return "cc"
}

// workerPath returns where the Worker module beside mainTSPath lives, or ""
// when the program has no multi-core kernels.
func workerPath(mainTSPath, workerBase, workerTS string) string {
	if workerTS == "" {
		return ""
	}
	return filepath.Join(filepath.Dir(mainTSPath), workerBase)
}

// hasAOTCompile reports whether bunBin implements the `bun compile` AOT
// subcommand. Released Bun builds do not; they answer "Script not found".
func hasAOTCompile(ctx context.Context, bunBin string) bool {
	return exec.CommandContext(ctx, bunBin, "compile", "--help").Run() == nil
}

// runBunCompile builds the standalone executable outPath from the emitted
// modules. A Bun AOT build gets `bun compile` with the requested trim and
// explain flags; a released Bun gets `bun build --compile`, which has neither.
func runBunCompile(ctx context.Context, stdout, stderr io.Writer, opts Options, mainTS, workerTS, outPath string) error {
	var cmdArgs []string
	if hasAOTCompile(ctx, opts.BunBin) {
		cmdArgs = aotCompileArgs(opts, mainTS, outPath)
	} else {
		if opts.Explain != "" {
			return fmt.Errorf("--explain needs a Bun build with the `bun compile` AOT subcommand; %s has none", opts.BunBin)
		}
		fmt.Fprintf(stderr, "vibelang aot: note: %s has no `bun compile`; building with `bun build --compile` (no --trim)\n", opts.BunBin)
		cmdArgs = []string{"build", "--compile", mainTS}
		if workerTS != "" {
			cmdArgs = append(cmdArgs, workerTS)
		}
		cmdArgs = append(cmdArgs, "--outfile", outPath)
	}
	cmd := exec.CommandContext(ctx, opts.BunBin, cmdArgs...)
	cmd.Stdout = stdout
	cmd.Stderr = stderr
	return cmd.Run()
}

// aotCompileArgs returns the `bun compile` arguments for a Bun AOT build.
func aotCompileArgs(opts Options, mainTS, outPath string) []string {
	cmdArgs := []string{"compile", mainTS, "--outfile", outPath, "--disallow-code-generation-from-strings=strict"}
	if opts.Trim {
		cmdArgs = append(cmdArgs, "--trim")
	}
	switch opts.Explain {
	case "":
	case "text":
		cmdArgs = append(cmdArgs, "--explain")
	default:
		cmdArgs = append(cmdArgs, "--explain="+opts.Explain)
	}
	return cmdArgs
}
