package cli

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot"
	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot/aotcheck"
	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot/nativeemit"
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

// nativeDiagnostics turns the forms the native preview refused into AOT005
// diagnostics.
func nativeDiagnostics(unsupported []nativeemit.Unsupported) []aotcheck.Diagnostic {
	diags := make([]aotcheck.Diagnostic, 0, len(unsupported))
	for _, u := range unsupported {
		diags = append(diags, aotcheck.NodeDiagnostic(aotcheck.CodeNativeUnsupported, u.File, u.Node, u.Message))
	}
	return diags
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
// subcommand. Released Bun builds do not: they answer "Script not found", or
// run a package script named compile. The probe runs from a directory of its
// own holding an empty package.json, so no project script can run, and it requires the
// subcommand's own usage text, not just a zero exit status.
func hasAOTCompile(ctx context.Context, bunBin string) bool {
	dir, err := os.MkdirTemp("", "vibelang-aot-probe-*")
	if err != nil {
		return false
	}
	defer os.RemoveAll(dir)
	// Bun resolves scripts from the nearest package.json at or above its
	// working directory; an empty one here stops the search, even when the
	// temporary directory sits inside a project.
	if err := os.WriteFile(filepath.Join(dir, "package.json"), []byte("{}\n"), 0o600); err != nil {
		return false
	}
	if strings.ContainsRune(bunBin, filepath.Separator) {
		if abs, err := filepath.Abs(bunBin); err == nil {
			bunBin = abs
		}
	}
	cmd := exec.CommandContext(ctx, bunBin, "compile", "--help")
	cmd.Dir = dir
	help, err := cmd.Output()
	return err == nil && bytes.Contains(help, []byte("Usage: bun compile")) && bytes.Contains(help, []byte("--trim"))
}

// refuseSourceOverwrite returns an error when any non-empty output path names
// a file the program was loaded from, directly or through a symlink or hard
// link, so vibelang aot never replaces a source with its output.
func refuseSourceOverwrite(prog *vibelangaot.Program, outputs ...string) error {
	for _, out := range outputs {
		if out == "" {
			continue
		}
		outInfo, err := os.Stat(out)
		if err != nil {
			continue
		}
		for _, src := range prog.SourceFiles {
			srcInfo, err := os.Stat(filepath.FromSlash(string(src.FileName())))
			if err == nil && os.SameFile(outInfo, srcInfo) {
				return fmt.Errorf("output %s would overwrite the source %s; choose another -o path", out, src.FileName())
			}
		}
	}
	return nil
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
