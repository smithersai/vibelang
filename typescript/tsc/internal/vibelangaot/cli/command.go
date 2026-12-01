package cli

import (
	"context"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/microsoft/TypeScript/tsc/internal/execute/tsc"
	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot"
	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot/aotcheck"
	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot/bunemit"
	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot/nativeemit"
)

const aotUsage = `Usage: vibelang aot <entry.vibe> [options]

Experimental. Compile VibeLang (.vibe) programs ahead of time with Effect fiber elimination
and multi-core Effect threading.

Options:
  --target=bun|native   Compilation target (default: bun; native needs --preview-native)
  -o, --outfile <path>  Output executable (or emitted source with --emit-only)
  --emit-only           Write generated TypeScript/C23 without invoking bun/clang
  --bun <path>          Path to Bun (default: $BUN_AOT_BIN or bun). A Bun AOT build
                        with 'bun compile' gets --trim and --explain; a released
                        Bun builds with 'bun build --compile'
  --threads <N>         Worker thread count for multi-core Effect pool (default: 8; 1 disables pool)
  --no-trim             Disable --trim when invoking bun compile
  --explain[=<mode>]    Pass --explain to bun compile (text, json, guards, allocations;
                        needs a Bun AOT build)
  --report              Print static Effect-elimination analysis summary
  --preview-native      Allow --target=native, a preview without a differential
                        oracle (uses clang, else cc)`

// Options holds parsed CLI arguments for `vibelang aot`.
type Options struct {
	EntryFile  string
	Target     vibelangaot.Target
	OutFile    string
	EmitOnly   bool
	BunBin     string
	Threads    int
	Trim       bool
	Explain    string
	ShowReport bool
	// PreviewNative opts in to --target=native, which has no differential
	// oracle and is verified only on the benchmark fixtures.
	PreviewNative bool
}

// Command executes `vibelang aot` and returns the process exit status.
func Command(ctx context.Context, sys tsc.System, args []string) int {
	opts, err := parseOptions(args)
	if err != nil {
		fmt.Fprintln(sys.ErrorWriter(), "vibelang aot:", err)
		fmt.Fprintln(sys.ErrorWriter(), aotUsage)
		return 1
	}
	if opts.EntryFile == "" {
		fmt.Fprintln(sys.Writer(), aotUsage)
		return 0
	}
	if err := runAOT(ctx, sys.Writer(), sys.ErrorWriter(), opts); err != nil {
		fmt.Fprintln(sys.ErrorWriter(), "vibelang aot:", err)
		return 1
	}
	return 0
}

func parseOptions(args []string) (Options, error) {
	opts := Options{
		Target:  vibelangaot.TargetBun,
		BunBin:  os.Getenv("BUN_AOT_BIN"),
		Threads: 8,
		Trim:    true,
	}
	if opts.BunBin == "" {
		opts.BunBin = "bun"
	}
	for i := 0; i < len(args); i++ {
		arg := args[i]
		switch {
		case arg == "-h" || arg == "--help":
			return Options{}, nil
		case strings.HasPrefix(arg, "--target="):
			val := vibelangaot.Target(strings.TrimPrefix(arg, "--target="))
			if val != vibelangaot.TargetBun && val != vibelangaot.TargetNative {
				return opts, fmt.Errorf("unknown target %q (expected bun or native)", val)
			}
			opts.Target = val
		case arg == "-o" || arg == "--outfile":
			if i+1 >= len(args) {
				return opts, fmt.Errorf("%s requires a path", arg)
			}
			i++
			opts.OutFile = args[i]
		case arg == "--emit-only":
			opts.EmitOnly = true
		case arg == "--bun":
			if i+1 >= len(args) {
				return opts, fmt.Errorf("--bun requires a path")
			}
			i++
			opts.BunBin = args[i]
		case arg == "--threads":
			if i+1 >= len(args) {
				return opts, fmt.Errorf("--threads requires an integer")
			}
			i++
			n, err := strconv.Atoi(args[i])
			if err != nil || n < 0 {
				return opts, fmt.Errorf("invalid --threads value %q", args[i])
			}
			opts.Threads = n
		case arg == "--no-trim":
			opts.Trim = false
		case arg == "--explain":
			opts.Explain = "text"
		case strings.HasPrefix(arg, "--explain="):
			opts.Explain = strings.TrimPrefix(arg, "--explain=")
		case arg == "--report":
			opts.ShowReport = true
		case arg == "--preview-native":
			opts.PreviewNative = true
		case strings.HasPrefix(arg, "-"):
			return opts, fmt.Errorf("unknown flag %q", arg)
		default:
			if opts.EntryFile != "" {
				return opts, fmt.Errorf("unexpected extra argument %q", arg)
			}
			opts.EntryFile = arg
		}
	}
	if opts.EntryFile == "" {
		return opts, fmt.Errorf("missing <entry.vibe> argument")
	}
	return opts, nil
}

func runAOT(ctx context.Context, stdout, stderr io.Writer, opts Options) error {
	if opts.Target == vibelangaot.TargetNative && !opts.PreviewNative {
		return fmt.Errorf("--target=native is a preview without a differential oracle and may miscompile programs outside the benchmark fixtures; pass --preview-native to use it")
	}
	absEntry, err := filepath.Abs(opts.EntryFile)
	if err != nil {
		return err
	}
	// LoadAndAnalyze resolves local .vibe/.ts imports transitively and merges
	// them into one whole-program analysis.
	prog, err := vibelangaot.LoadAndAnalyze(absEntry, vibelangaot.AnalyzeOptions{})
	if err != nil {
		return err
	}
	if err := reportDiagnostics(stderr, aotcheck.CheckSources(prog)); err != nil {
		return err
	}
	if opts.ShowReport {
		printReport(stdout, prog)
	}
	if opts.Target == vibelangaot.TargetNative {
		return buildNative(ctx, stdout, stderr, prog, opts)
	}
	return buildBun(ctx, stdout, stderr, prog, opts)
}

func printReport(w io.Writer, prog *vibelangaot.Program) {
	st := prog.ComputeStats()
	fmt.Fprintf(w, "vibelang aot analysis:\n")
	fmt.Fprintf(w, "  effect functions:    %d (pure-direct=%d, sync-error-channel=%d, async-coroutine=%d)\n",
		st.TotalEffectFns, st.PureDirectFns, st.SyncErrorChannelFns, st.AsyncCoroutineFns)
	fmt.Fprintf(w, "  monomorphic services:%d\n", st.ServicesMonomorphed)
	fmt.Fprintf(w, "  tagged errors:       %d\n", st.ErrorsTagged)
	fmt.Fprintf(w, "  zero-alloc scopes:   %d\n", st.ScopedZeroAlloc)
	fmt.Fprintf(w, "  multi-core kernels:  %d\n", st.ParallelKernels)
	for _, fn := range prog.EffectFns {
		fmt.Fprintf(w, "    fn %-20s tier=%-18s fail=%-5v env=%-5v scope=%v\n",
			fn.Name, fn.Tier, fn.CanFail, fn.NeedsEnv, fn.UsesScope)
	}
}

func buildBun(ctx context.Context, stdout, stderr io.Writer, prog *vibelangaot.Program, opts Options) error {
	outPath := defaultOutPath(opts, ".aot.ts", "")
	workDir := filepath.Dir(outPath)
	if !opts.EmitOnly {
		// Build beside the entry, so Bun resolves npm imports, such as effect
		// for the EffectBridge, from the project's node_modules.
		tmpDir, err := os.MkdirTemp(filepath.Dir(opts.EntryFile), ".vibelang-aot-*")
		if err != nil {
			return err
		}
		defer os.RemoveAll(tmpDir)
		workDir = tmpDir
	}
	mainTSPath := outPath
	if !opts.EmitOnly {
		mainTSPath = filepath.Join(workDir, "main.aot.ts")
	}
	workerBase := strings.TrimSuffix(filepath.Base(mainTSPath), ".ts") + ".worker.ts"
	emitted := bunemit.Emit(prog, bunemit.Options{Threads: opts.Threads, WorkerBaseName: workerBase})
	workerTSPath := workerPath(mainTSPath, workerBase, emitted.WorkerTS)
	if err := refuseSourceOverwrite(prog, outPath, workerTSPath); err != nil {
		return err
	}
	if err := reportDiagnostics(stderr, aotcheck.CheckGenerated(prog, emitted.MainTS, emitted.WorkerTS)); err != nil {
		return err
	}
	stageDir, err := newStageDir(outPath)
	if err != nil {
		return err
	}
	defer os.RemoveAll(stageDir)
	if opts.EmitOnly {
		return publishEmitted(prog, stageDir, mainTSPath, workerTSPath, emitted)
	}
	if err := writeModules(mainTSPath, workerTSPath, emitted); err != nil {
		return err
	}
	staged := stagedOutput{tmp: filepath.Join(stageDir, filepath.Base(outPath)), dest: outPath}
	if err := runBunCompile(ctx, stdout, stderr, opts, mainTSPath, workerTSPath, staged.tmp); err != nil {
		return err
	}
	return publish(prog, staged)
}

// defaultOutPath returns -o, or the entry's base name with emitSuffix for
// --emit-only and buildSuffix otherwise.
func defaultOutPath(opts Options, emitSuffix, buildSuffix string) string {
	if opts.OutFile != "" {
		return opts.OutFile
	}
	base := strings.TrimSuffix(filepath.Base(opts.EntryFile), filepath.Ext(opts.EntryFile))
	if opts.EmitOnly {
		return base + emitSuffix
	}
	return base + buildSuffix
}

// writeModules writes the emitted modules into the private build directory.
func writeModules(mainTSPath, workerTSPath string, emitted bunemit.Output) error {
	if err := os.WriteFile(mainTSPath, []byte(emitted.MainTS), 0o644); err != nil {
		return err
	}
	if workerTSPath == "" {
		return nil
	}
	return os.WriteFile(workerTSPath, []byte(emitted.WorkerTS), 0o644)
}

// publishEmitted stages the emitted modules beside their destinations and
// renames them into place.
func publishEmitted(prog *vibelangaot.Program, stageDir, mainTSPath, workerTSPath string, emitted bunemit.Output) error {
	mainOut, err := stageFile(stageDir, mainTSPath, []byte(emitted.MainTS))
	if err != nil {
		return err
	}
	outputs := []stagedOutput{mainOut}
	if workerTSPath != "" {
		workerOut, err := stageFile(stageDir, workerTSPath, []byte(emitted.WorkerTS))
		if err != nil {
			return err
		}
		outputs = append(outputs, workerOut)
	}
	return publish(prog, outputs...)
}

func buildNative(ctx context.Context, stdout, stderr io.Writer, prog *vibelangaot.Program, opts Options) error {
	outPath := defaultOutPath(opts, ".aot.c", "-native")
	if err := refuseSourceOverwrite(prog, outPath); err != nil {
		return err
	}
	// The native backend lowers a subset of what the Bun backend lowers, so a
	// program the Bun checks reject is rejected here too.
	bun := bunemit.Emit(prog, bunemit.Options{Threads: opts.Threads, WorkerBaseName: "main.aot.worker.ts"})
	if err := reportDiagnostics(stderr, aotcheck.CheckGenerated(prog, bun.MainTS, bun.WorkerTS)); err != nil {
		return err
	}
	cSource, unsupported := nativeemit.Emit(prog, nativeemit.Options{Threads: opts.Threads})
	if err := reportDiagnostics(stderr, nativeDiagnostics(unsupported)); err != nil {
		return err
	}
	stageDir, err := newStageDir(outPath)
	if err != nil {
		return err
	}
	defer os.RemoveAll(stageDir)
	if opts.EmitOnly {
		staged, err := stageFile(stageDir, outPath, []byte(cSource))
		if err != nil {
			return err
		}
		return publish(prog, staged)
	}
	cPath := filepath.Join(stageDir, "main.aot.c")
	if err := os.WriteFile(cPath, []byte(cSource), 0o644); err != nil {
		return err
	}
	staged := stagedOutput{tmp: filepath.Join(stageDir, "out", filepath.Base(outPath)), dest: outPath}
	if err := os.Mkdir(filepath.Dir(staged.tmp), 0o700); err != nil {
		return err
	}
	cmd := exec.CommandContext(ctx, cCompiler(), "-O3", "-std=c17", "-pthread", "-Wno-parentheses-equality", "-o", staged.tmp, cPath)
	cmd.Stdout = stdout
	cmd.Stderr = stderr
	if err := cmd.Run(); err != nil {
		return err
	}
	return publish(prog, staged)
}
