package main

import (
	"context"
	"fmt"
	"os"
	"os/signal"
	"syscall"

	"github.com/microsoft/TypeScript/tsc/internal/compiler"
	"github.com/microsoft/TypeScript/tsc/internal/core"
	"github.com/microsoft/TypeScript/tsc/internal/execute"
	"github.com/microsoft/TypeScript/tsc/internal/osutil"

	// VibeLang registers its compiler hooks from init.
	"github.com/microsoft/TypeScript/tsc/internal/vibelang"
	vibelangaotcli "github.com/microsoft/TypeScript/tsc/internal/vibelangaot/cli"

	// Effect's type-aware lint rules (VIP-38) register their checker hooks from init.
	"github.com/microsoft/TypeScript/tsc/internal/effecttsgo/lint"
)

func main() {
	os.Exit(runMain())
}

func runMain() (status int) {
	stopParent, parentError := watchCompilerParent()
	if parentError != nil {
		fmt.Fprintln(os.Stderr, "vibelang:", parentError)
		return 1
	}
	defer stopParent()
	core.ApplyDebugStackLimit()
	args := osutil.Args()[1:]
	if len(args) > 0 {
		switch args[0] {
		case "--lsp":
			return runLSP(args[1:])
		case "--api":
			return runAPI(args[1:])
		case "--parent-pid":
			return runDprintPlugin(args) // dprint starts its process plugins so (dprint.go)
		case "--write-dprint-plugin":
			return runWriteDprintPlugin(args[1:])
		case "--estree":
			return runESTree(args[1:]) // VibeLang ESLint parser (estree.go)
		case "--ts-projection":
			return runTSProjection(args[1:]) // virtual TypeScript for vibelang/oxlint (tsprojection.go)
		case "prove":
			ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
			defer stop()
			return vibelang.ProveCommand(ctx, newSystem(), args[1:]) // proofs for spec functions and proof blocks (VIP-43)
		case "lint":
			ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
			defer stop()
			lintArgs, fix, strictChecks, requireReason := vibelang.EffectCheckArguments(args[1:])
			vibelang.SetStrictEffectChecks(strictChecks)
			vibelang.SetRequireSuppressionReason(requireReason)
			sys := newSystem()
			if fix {
				if _, err := vibelang.ApplyEffectAutofixes(ctx, sys, lintArgs); err != nil {
					fmt.Fprintln(os.Stderr, err)
					return 1
				}
			}
			return lint.Command(ctx, sys, lintArgs) // Effect's lint rules on .vibe files (VIP-38)
		case "aot":
			ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
			defer stop()
			return vibelangaotcli.Command(ctx, newSystem(), args[1:]) // Effect-aware AOT compiler (Bun + Native)
		case "convert", "--convert":
			return runConvert(args[1:]) // Lossless human <-> machine conversion (VIP-82, convert.go)
		}
	}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	defer func() {
		// A compiler stage can finish before observing cancellation. Its
		// successful result must not hide an interrupted command.
		if ctx.Err() != nil {
			fmt.Fprintln(os.Stderr, "vibelang: compilation cancelled")
			if status == 0 {
				status = 1
			}
		}
	}()
	sys := newSystem()
	args, fix, strictChecks, requireReason := vibelang.EffectCheckArguments(args)
	vibelang.SetStrictEffectChecks(strictChecks)
	vibelang.SetRequireSuppressionReason(requireReason)
	args, projectEmit := vibelang.ProjectEmitArguments(args)
	args, loaderRoot, err := vibelang.LoaderRootArguments(args, sys.GetCurrentDirectory())
	if err != nil {
		fmt.Fprintln(os.Stderr, "vibelang:", err)
		return 1
	}
	args, syntaxMode, err := vibelang.SyntaxModeArguments(args)
	if err != nil {
		fmt.Fprintln(os.Stderr, "vibelang:", err)
		return 2
	}
	vibelang.SetCLISyntaxMode(syntaxMode)
	defer vibelang.SetCLISyntaxMode("")
	compiler.SetLoaderRoot(loaderRoot)
	compiler.SetProjectSidecarOptions(projectEmit)
	if fix {
		if _, err := vibelang.ApplyEffectAutofixes(ctx, sys, args); err != nil {
			fmt.Fprintln(os.Stderr, err)
			return 1
		}
	}
	result := execute.CommandLine(ctx, sys, args, nil)
	return int(result.Status)
}
