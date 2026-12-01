package vibelangaot_test

import (
	"bytes"
	"context"
	"errors"
	"flag"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime/debug"
	"strings"
	"testing"
	"time"

	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot"
	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot/bunemit"
)

const e2eWorker = "aot.worker.ts"
const corpusProbe = "aot-corpus-probe"

// TestAOTE2EMultiModuleAndFixtures checks emitted and standalone fixture behavior.
func TestAOTE2EMultiModuleAndFixtures(t *testing.T) {
	root, bun := e2eTools(t)
	fixtures := []struct {
		name, entry, stdout string
		compile             bool
	}{
		{"hello", "hello.vibe", "Hello, VibeLang!\n", true},
		{"bench_suite", "bench_suite.vibe", "", true},
		{"multi-mod", "interop-fixtures/multi-mod/entry.vibe", "double: 42\nnegative input: -3\n", true},
	}
	for _, fixture := range fixtures {
		t.Run(fixture.name, func(t *testing.T) {
			dir := e2eScratch(t, root)
			entry := filepath.Join(root, "experiments", "bench", "aot", fixture.entry)
			prog, err := vibelangaot.LoadAndAnalyze(entry, vibelangaot.AnalyzeOptions{})
			if err != nil {
				t.Fatal(err)
			}
			if fixture.name == "multi-mod" {
				assertMultiModuleGraph(t, prog)
			}
			out := bunemit.Emit(prog, bunemit.Options{Threads: 2, WorkerBaseName: e2eWorker})
			main, err := writeE2EOutput(dir, out)
			if err != nil {
				t.Fatal(err)
			}
			t.Run("interpreted", func(t *testing.T) {
				stdout := mustRunE2E(t, dir, 30*time.Second, bun, "--no-install", "--no-env-file", "run", main)
				if fixture.name == "bench_suite" {
					assertBenchChecksums(t, stdout)
				} else {
					assertStdout(t, stdout, []byte(fixture.stdout))
				}
			})
			if fixture.compile {
				t.Run("compiled", func(t *testing.T) {
					assertCompiledFixture(t, bun, main, fixture.stdout)
				})
			}
		})
	}
}

func assertMultiModuleGraph(t *testing.T, prog *vibelangaot.Program) {
	t.Helper()
	var names []string
	for _, source := range prog.SourceFiles {
		names = append(names, filepath.Base(string(source.FileName())))
	}
	if strings.Join(names, ",") != "errors.vibe,math.vibe,output.ts,entry.vibe" {
		t.Errorf("dependency-first order = %v", names)
	}
	if prog.ErrorByName["NegativeInput"] == nil || prog.ServiceByName["Arithmetic"] == nil ||
		prog.EffectFnByName["checkedDouble"] == nil {
		t.Error("analyzer lost a declaration from an imported module")
	}
}

func assertCompiledFixture(t *testing.T, bun, main, want string) {
	t.Helper()
	help, stderr, err := runE2E(filepath.Dir(main), 10*time.Second, bun, "compile", "--help")
	if isBunCrash(stderr) || (err != nil && !bytes.Contains(stderr, []byte(`Script not found "compile"`))) {
		t.Fatalf("probing Bun compile: %v\n%s", err, stderr)
	}
	aot := bytes.Contains(help, []byte("Usage: bun compile")) && bytes.Contains(help, []byte("--trim"))
	if !aot && (os.Getenv("BUN_AOT_BIN") != "" || os.Getenv("BUN_AOT") != "") {
		t.Fatal("configured Bun has no compile command")
	}
	dir, err := os.MkdirTemp("", "vibelang-aot-go-bin-")
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := os.RemoveAll(dir); err != nil {
			t.Error(err)
		}
	}()
	executable := filepath.Join(dir, "fixture")
	if filepath.Separator == '\\' {
		executable += ".exe"
	}
	if aot {
		mustRunE2E(t, dir, 90*time.Second, bun, "compile", "--trim", main, "--outfile", executable)
	} else {
		// A released Bun has no `bun compile`; `vibelang aot` falls back to
		// `bun build --compile`, which needs the Worker module as an entry point.
		args := []string{"build", "--compile", main}
		if worker := filepath.Join(filepath.Dir(main), e2eWorker); fileExists(worker) {
			args = append(args, worker)
		}
		mustRunE2E(t, dir, 90*time.Second, bun, append(args, "--outfile", executable)...)
	}
	stdout := mustRunE2E(t, dir, 60*time.Second, executable)
	if want == "" {
		assertBenchChecksums(t, stdout)
		return
	}
	assertStdout(t, stdout, []byte(want))
}

func fileExists(path string) bool {
	_, err := os.Stat(path)
	return err == nil
}

var benchOutputRow = regexp.MustCompile(`^(.+?) +ms= \d+(?:\.\d+)?(?:[eE][+-]?\d+)? ns/op= \d+(?:\.\d+)?(?:[eE][+-]?\d+)? (sample= \S+ chk= -?\d+(?: released= \d+)?)$`)

func assertBenchChecksums(t *testing.T, stdout []byte) {
	t.Helper()
	// Samples, checksums and release count are pinned from effect-baseline.ts.
	want := []string{
		"B1b req happy (200k) sample= 43:ada:200200 chk= 2489603",
		"B1c req error 404 (200k) sample= 404 chk= 600000",
		"B1d req error 401 (200k) sample= 401 chk= 600000",
		"B2 deepChain(16..23 200k) sample= 231 chk= 39000145",
		"B3 errorLoop(96..103 50k) sample= 13262 chk= 627148710",
		"B4 scopedOp (200k) sample= 2809 chk= 350600594 released= 200000",
		"B5a parallelCpu(8x50k) sample= -1685570416 chk= 648330048",
		"B5b parallelCpu(8x250k) sample= 162082512 chk= 810412560",
	}
	var got []string
	for _, line := range strings.Split(strings.TrimSuffix(string(stdout), "\n"), "\n") {
		parts := benchOutputRow.FindStringSubmatch(line)
		if parts == nil {
			t.Fatalf("invalid benchmark output row %q", line)
		}
		got = append(got, parts[1]+" "+parts[2])
	}
	assertStdout(t, []byte(strings.Join(got, "\n")), []byte(strings.Join(want, "\n")))
}

// These snippets reproduce the stdout-producing part of each case's run.mjs
// using AOT values in the emitted module. The regular harness checks declarations.
var aotCorpusDrivers = map[string]string{
	"declaration-retained-matcher-symbol": `console.log(JSON.stringify(main()));`,
	"mapper-effect-contract-members":      `console.log(f(1));`,
	"rewrite-cjs-specifier-characters":    `console.log(JSON.stringify(await program()));`,
	"vibelang-parse":                      "console.log(`sum = (${sum.x}, ${sum.y})`);",
}

// Existing AOT coverage gaps are pinned to their Bun diagnostic. A different
// error on the same case, and any error on a curated case, still fail the gate.
const missingPlatform = "Cannot find module '@effect/platform-node/NodeRuntime'"

var corpusKnownErrors = map[string]string{
	"by-name-top-level-library":           "ReferenceError: Effect is not defined",
	"entry-main-runner":                   "ReferenceError: Console is not defined",
	"entry-main-runner-variable":          "ReferenceError: Console is not defined",
	"experimental-gate-core":              "ReferenceError: Experimental is not defined",
	"experimental-gate-core-forms":        "Cannot find package 'vibelang-runtime'",
	"experimental-gate-workflow":          `error: Expected "}" but found "call"`,
	"iterator-array-custom-close":         "Fiber.runLoop: Not a valid effect",
	"iterator-binding-default-close":      "error: Unexpected try",
	"iterator-destructure-default-close":  "error: Unexpected try",
	"plain-runner-callbacks":              "ReferenceError: Effect is not defined",
	"prelude-imports-cjs":                 "ReferenceError: Console is not defined",
	"rewrite-catch-scope":                 `error: Expected "}" but found "=>"`,
	"rewrite-catch-structural":            `error: Expected ")" but found "=>"`,
	"rewrite-deep-types":                  missingPlatform,
	"rewrite-error-generic-comment":       missingPlatform,
	"rewrite-error-generic-constraint":    missingPlatform,
	"rewrite-format-import-order":         missingPlatform,
	"rewrite-import-side-effect":          missingPlatform,
	"rewrite-import-side-effect-editor":   missingPlatform,
	"rewrite-import-side-effect-verbatim": missingPlatform,
	"rewrite-named-service-class":         "ReferenceError: Effect is not defined",
	"rewrite-provide-order":               missingPlatform,
	"rewrite-rewrite-comments":            missingPlatform,
	"rewrite-service-key-effect":          missingPlatform,
	"rewrite-void-match-arm":              "ReferenceError: Effect is not defined",
	"vibelang-infer":                      `error: Expected ")" but found "=>"`,
	"vip82-machine-syntax":                `error: Cannot use "yield" outside a generator function`,
}

const corpusExactMatchFloor = 5
const corpusRequiredAutoCase = "effect-slot-comparison"

type aotCorpusCounts struct {
	discovered, analyzed, emitted, executed, exact, unsupported, noOracle, crashes int
	runtimeErrors, mismatches                                                      int
	autoMatched                                                                    bool
	skips                                                                          map[string]int
}

// TestAOTE2ECorpusCoverage scans all positive stdout cases and pins a runnable subset.
func TestAOTE2ECorpusCoverage(t *testing.T) {
	if args := flag.Args(); len(args) == 4 && args[0] == corpusProbe {
		runCorpusProbe(t, args[1], args[2], args[3])
		return
	}
	root, bun := e2eTools(t)
	scratch := e2eScratch(t, root)
	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	cases := filepath.Join(root, "typescript", "vibelang", "cases")
	entries, err := os.ReadDir(cases)
	if err != nil {
		t.Fatal(err)
	}
	counts := aotCorpusCounts{skips: map[string]int{}}
	curated := 0
	for _, entry := range entries {
		if !entry.IsDir() || strings.HasSuffix(entry.Name(), ".fail") {
			continue
		}
		name := entry.Name()
		dir := filepath.Join(cases, name)
		main := filepath.Join(dir, "main.vibe")
		golden := filepath.Join(dir, "expected", "stdout.txt")
		if !isE2EFile(t, main) || !isE2EFile(t, golden) {
			continue
		}
		counts.discovered++
		if driver, required := aotCorpusDrivers[name]; required {
			curated++
			t.Run(name, func(t *testing.T) {
				checkAOTCorpusCase(t, &counts, executable, bun, scratch, main, golden, driver)
			})
		} else {
			checkAOTCorpusCase(t, &counts, executable, bun, scratch, main, golden, "")
		}
	}
	if curated != len(aotCorpusDrivers) {
		t.Errorf("found %d of %d curated cases", curated, len(aotCorpusDrivers))
	}
	if counts.discovered == 0 || counts.emitted == 0 || counts.exact < corpusExactMatchFloor ||
		!counts.autoMatched {
		t.Errorf("exact matches = %d including %d curated, want at least %d total and an exact match for %s", counts.exact, curated, corpusExactMatchFloor, corpusRequiredAutoCase)
	}
	t.Logf("discovered=%d analyzed=%d emitted=%d executed=%d executed_exact_match=%d unsupported_graceful_skip=%d runtime_or_syntax_error=%d stdout_mismatch=%d no_direct_stdout_oracle=%d crashes=%d",
		counts.discovered, counts.analyzed, counts.emitted, counts.executed, counts.exact, counts.unsupported, counts.runtimeErrors, counts.mismatches, counts.noOracle, counts.crashes)
	t.Logf("unsupported reasons %v", counts.skips)
}

func checkAOTCorpusCase(t *testing.T, counts *aotCorpusCounts, executable, bun, scratch, entry, golden, driver string) {
	t.Helper()
	name := filepath.Base(filepath.Dir(entry))
	skip := func(reason string, detail any) {
		if driver != "" {
			t.Errorf("%s: %s: %v", name, reason, detail)
			return
		}
		counts.unsupported++
		counts.skips[reason]++
	}
	want, err := os.ReadFile(golden)
	if err != nil {
		t.Errorf("%s: %v", name, err)
		return
	}
	dir := ""
	if driver != "" || (len(want) > 0 && !isE2EFile(t, filepath.Join(filepath.Dir(entry), "run.mjs"))) {
		dir = filepath.Join(scratch, name)
		if err := os.Mkdir(dir, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	probe, diagnostics, err := runE2E(scratch, 10*time.Second, executable,
		"-test.run=^TestAOTE2ECorpusCoverage$", "--", corpusProbe, entry, dir, driver)
	if bytes.Contains(probe, []byte("corpus: analyzed\n")) {
		counts.analyzed++
	}
	if bytes.Contains(probe, []byte("corpus: emitted\n")) {
		counts.emitted++
	}
	if err != nil || isBunCrash(diagnostics) {
		if isBunCrash(diagnostics) || exitedAbnormally(err) {
			counts.crashes++
		}
		t.Errorf("%s: analyzer/emitter probe failed: %v\n%s\n%s", name, err, firstLines(probe, 5), firstLines(diagnostics, 8))
		return
	}
	if bytes.HasPrefix(probe, []byte("corpus: unsupported module graph: ")) {
		skip("module graph", string(probe))
		return
	}
	if !bytes.Contains(probe, []byte("corpus: emitted\n")) {
		t.Errorf("%s: missing emission receipt: %s", name, probe)
		return
	}
	if dir == "" {
		counts.noOracle++
		return
	}
	checkCorpusStdout(t, counts, bun, dir, name, driver != "", want)
}

func checkCorpusStdout(t *testing.T, counts *aotCorpusCounts, bun, dir, name string, curated bool, want []byte) {
	t.Helper()
	stdout, stderr, err := runE2E(dir, 10*time.Second, bun, "--no-install", "--no-env-file", "run", filepath.Join(dir, "main.aot.ts"))
	switch {
	case isBunCrash(stderr) || exitedAbnormally(err):
		counts.crashes++
		t.Errorf("%s: abnormal Bun exit: %v\nstdout: %s\nstderr: %s", name, err, stdout, stderr)
	case err != nil:
		counts.runtimeErrors++
		pinned := corpusKnownErrors[name]
		if curated || pinned == "" || !bytes.Contains(stderr, []byte(pinned)) {
			t.Errorf("%s: runtime_or_syntax_error: %v\n%s", name, err, firstLines(stderr, 8))
		}
	default:
		counts.executed++
		if bytes.Equal(stdout, want) {
			counts.exact++
			counts.autoMatched = counts.autoMatched || name == corpusRequiredAutoCase
		} else {
			counts.mismatches++
			// This case currently emits no stdout under AOT.
			if curated || name != "data-declaration" || len(stdout) != 0 {
				t.Errorf("%s: stdout_mismatch: got %q, want %q", name, stdout, want)
			}
		}
	}
}

// Each case has its own process so a fatal stack overflow cannot stop the scan.
func runCorpusProbe(t *testing.T, entry, dir, driver string) {
	t.Helper()
	debug.SetMaxStack(8 << 20)
	debug.SetTraceback("single")
	prog, err := vibelangaot.LoadAndAnalyze(entry, vibelangaot.AnalyzeOptions{})
	if isUnsupportedGraph(err) {
		fmt.Printf("corpus: unsupported module graph: %v\n", err)
		return
	}
	if err != nil {
		t.Fatal(err)
	}
	fmt.Println("corpus: analyzed")
	out := bunemit.Emit(prog, bunemit.Options{Threads: 1, WorkerBaseName: e2eWorker})
	if strings.TrimSpace(out.MainTS) == "" {
		t.Fatal("emitter produced no TypeScript")
	}
	fmt.Println("corpus: emitted")
	if dir != "" {
		if driver != "" {
			out.MainTS += "\n" + driver + "\n"
		}
		if _, err := writeE2EOutput(dir, out); err != nil {
			t.Fatal(err)
		}
	}
}

func isUnsupportedGraph(err error) bool {
	if err == nil {
		return false
	}
	msg := err.Error()
	return strings.Contains(msg, "cannot resolve import ") || strings.HasPrefix(msg, "import cycle:") ||
		strings.HasPrefix(msg, "duplicate top-level declaration ") || strings.Contains(msg, "local import alias would be shadowed")
}

func firstLines(data []byte, n int) string {
	lines := strings.SplitN(string(data), "\n", n+1)
	return strings.Join(lines[:min(n, len(lines))], "\n")
}

func exitedAbnormally(err error) bool {
	var exit *exec.ExitError
	return errors.As(err, &exit) && exit.ExitCode() != 1
}

var bunCrashDiagnostic = regexp.MustCompile(`(?im)^(?:panic:|fatal error:|bun has crashed|segmentation fault|illegal instruction)|Bun has crashed`)

func isBunCrash(stderr []byte) bool {
	return bunCrashDiagnostic.Match(stderr)
}

func e2eTools(t *testing.T) (root, bun string) {
	t.Helper()
	root, err := filepath.Abs("../../../..")
	if err != nil {
		t.Fatal(err)
	}
	selected, configured := "bun", false
	for _, key := range []string{"BUN_AOT_BIN", "BUN_AOT"} {
		if value := os.Getenv(key); value != "" {
			selected, configured = value, true
			break
		}
	}
	bun, err = exec.LookPath(selected)
	if err != nil {
		if configured {
			t.Fatalf("configured Bun %q: %v", selected, err)
		}
		t.Skip("Bun is required; set BUN_AOT_BIN or add Bun to PATH")
	}
	bun, err = filepath.Abs(bun)
	if err != nil {
		t.Fatal(err)
	}
	return root, bun
}

func e2eScratch(t *testing.T, root string) string {
	t.Helper()
	dir := t.TempDir()
	modules := filepath.Join(dir, "node_modules")
	if err := os.MkdirAll(filepath.Join(modules, "@vibelang"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(root, "packages", "aot-runtime"), filepath.Join(modules, "@vibelang", "aot-runtime")); err != nil {
		t.Fatal(err)
	}
	effect := filepath.Join(root, "experiments", "node_modules", "effect")
	if isE2EFile(t, filepath.Join(effect, "package.json")) {
		if err := os.Symlink(effect, filepath.Join(modules, "effect")); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}

func isE2EFile(t *testing.T, file string) bool {
	t.Helper()
	info, err := os.Stat(file)
	if errors.Is(err, fs.ErrNotExist) {
		return false
	}
	if err != nil {
		t.Fatal(err)
	}
	return info.Mode().IsRegular()
}

func writeE2EOutput(dir string, out bunemit.Output) (string, error) {
	main := filepath.Join(dir, "main.aot.ts")
	if err := os.WriteFile(main, []byte(out.MainTS), 0o600); err != nil {
		return "", err
	}
	if out.WorkerTS != "" {
		if err := os.WriteFile(filepath.Join(dir, e2eWorker), []byte(out.WorkerTS), 0o600); err != nil {
			return "", err
		}
	}
	return main, nil
}

func runE2E(dir string, timeout time.Duration, path string, args ...string) ([]byte, []byte, error) {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	var stdout, stderr bytes.Buffer
	cmd := exec.CommandContext(ctx, path, args...)
	cmd.Dir = dir
	cmd.Env = append(os.Environ(), "NO_COLOR=1")
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	cmd.WaitDelay = time.Second
	err := cmd.Run()
	if ctx.Err() != nil {
		err = fmt.Errorf("exceeded %s: %w", timeout, ctx.Err())
	}
	return stdout.Bytes(), stderr.Bytes(), err
}

func mustRunE2E(t *testing.T, dir string, timeout time.Duration, path string, args ...string) []byte {
	t.Helper()
	stdout, stderr, err := runE2E(dir, timeout, path, args...)
	if err != nil || isBunCrash(stderr) {
		t.Fatalf("%s %v: %v\nstdout: %s\nstderr: %s", path, args, err, stdout, stderr)
	}
	return stdout
}

func assertStdout(t *testing.T, got, want []byte) {
	t.Helper()
	if !bytes.Equal(got, want) {
		t.Errorf("stdout = %q\nwant     %q", got, want)
	}
}
