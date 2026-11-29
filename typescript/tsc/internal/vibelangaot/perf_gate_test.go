package vibelangaot_test

import (
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/microsoft/TypeScript/tsc/internal/ast"
	"github.com/microsoft/TypeScript/tsc/internal/parser"
	"github.com/microsoft/TypeScript/tsc/internal/tspath"
	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot"
	"github.com/microsoft/TypeScript/tsc/internal/vibelangaot/bunemit"
)

func perfFixtures(t *testing.T) string {
	t.Helper()
	_, file, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("cannot locate performance gate fixtures")
	}
	return filepath.Join(filepath.Dir(file), "../../../../experiments/bench/aot")
}

func perfCanary(t *testing.T) string {
	t.Helper()
	for _, name := range []string{"BUN_AOT", "BUN_AOT_BIN"} {
		if bin := os.Getenv(name); bin != "" {
			path, err := exec.LookPath(bin)
			if err != nil {
				t.Fatalf("%s canary unavailable: %v", name, err)
			}
			absolute, err := filepath.Abs(path)
			if err != nil {
				t.Fatal(err)
			}
			return absolute
		}
	}
	t.Skip("set BUN_AOT or BUN_AOT_BIN to the Bun AOT canary")
	return ""
}

func emitPerfFixture(t *testing.T, fixtures, scratch, name string) string {
	t.Helper()
	path := filepath.Join(fixtures, name+".vibe")
	source, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	sf, _ := parser.ParseVibeLangSyntax(ast.SourceFileParseOptions{
		FileName: tspath.RootedFilePathFromAbsolute(path),
		PathKey:  tspath.PathKey(path),
	}, string(source))
	program, err := vibelangaot.Analyze(sf, []*ast.SourceFile{sf})
	if err != nil {
		t.Fatalf("Analyze %s: %v", name, err)
	}
	worker := name + ".worker.ts"
	out := bunemit.Emit(program, bunemit.Options{Threads: 8, WorkerBaseName: worker})
	if out.WorkerTS != "" {
		if err := os.WriteFile(filepath.Join(scratch, worker), []byte(out.WorkerTS), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	entry := filepath.Join(scratch, name+".ts")
	if err := os.WriteFile(entry, []byte(out.MainTS), 0o600); err != nil {
		t.Fatal(err)
	}
	return entry
}

func TestAOTExplainAndTrimGate(t *testing.T) {
	bun := perfCanary(t)
	fixtures := perfFixtures(t)
	scratch := t.TempDir()
	hello := emitPerfFixture(t, fixtures, scratch, "hello")
	bench := emitPerfFixture(t, fixtures, scratch, "bench_suite")
	ctx, cancel := context.WithTimeout(t.Context(), 8*time.Minute)
	defer cancel()
	cmd := exec.CommandContext(ctx, bun, filepath.Join(fixtures, "perf-gate.ts"),
		"--mode=ci", "--json", "--hello-ts="+hello, "--bench-ts="+bench)
	cmd.Env = append(os.Environ(), "BUN_AOT="+bun, "TMPDIR="+scratch)
	var stderr strings.Builder
	cmd.Stderr = &stderr
	output, runErr := cmd.Output()
	t.Log(stderr.String())
	leftovers, err := filepath.Glob(filepath.Join(scratch, "vibelang-perf-gate-*"))
	if err != nil {
		t.Fatal(err)
	}
	if len(leftovers) != 0 {
		t.Errorf("performance gate left temporary directories: %v", leftovers)
	}
	var result vibelangaot.ExplainGateResult
	if err := json.Unmarshal(output, &result); err != nil {
		t.Fatalf("invalid performance gate JSON: %v (process: %v)\n%s", err, runErr, output)
	}
	t.Logf("JSON: %s", output)
	assertPerfGate(t, result, output)
	if runErr != nil {
		t.Errorf("performance gate exited with %v", runErr)
	}
}

func assertPerfGate(t *testing.T, result vibelangaot.ExplainGateResult, output []byte) {
	t.Helper()
	if err := result.Validate(95, true); err != nil {
		t.Errorf("%v (typed %.15g%%)", err, result.AppTypedPercent)
	}
	if result.BinaryBytes <= 0 || result.BinaryBytes > 31_457_280 {
		t.Errorf("hello binary bytes = %d, expected 1..31457280", result.BinaryBytes)
	}
	var details struct {
		Hello struct {
			TrimmedBytes *int64 `json:"trimmedBytes"`
		} `json:"hello"`
		Bench struct {
			TrimmedBytes *int64 `json:"trimmedBytes"`
		} `json:"bench"`
		ChecksumsMatch bool `json:"checksumsMatch"`
		Benchmarks     []struct {
			ID               string   `json:"id"`
			AOTChecksum      string   `json:"aotChecksum"`
			BaselineChecksum string   `json:"baselineChecksum"`
			Speedup          *float64 `json:"speedup"`
		} `json:"benchmarks"`
	}
	if err := json.Unmarshal(output, &details); err != nil {
		t.Fatal(err)
	}
	if trimmed := details.Hello.TrimmedBytes; trimmed == nil {
		t.Error("hello missing Bun --trim telemetry")
	} else if *trimmed != result.TrimmedBytes || *trimmed < 20_000_000 {
		t.Errorf("hello trimmed bytes = %d, summary = %d, expected at least 20000000", *trimmed, result.TrimmedBytes)
	}
	if trimmed := details.Bench.TrimmedBytes; trimmed == nil {
		t.Error("bench_suite missing Bun --trim telemetry")
	} else if *trimmed < 8_000_000 {
		t.Errorf("bench_suite trimmed bytes = %d, expected at least 8000000", *trimmed)
	}
	if !details.ChecksumsMatch {
		t.Error("benchmark checksums differ")
	}
	rows := make(map[string]bool)
	floors := map[string]float64{"B1b": 10, "B4": 50, "B5a": 2}
	for _, row := range details.Benchmarks {
		if rows[row.ID] || row.AOTChecksum == "" || row.AOTChecksum != row.BaselineChecksum {
			t.Errorf("invalid %s checksum pair: %q / %q", row.ID, row.AOTChecksum, row.BaselineChecksum)
		}
		rows[row.ID] = true
		if floor, ok := floors[row.ID]; ok {
			switch {
			case row.Speedup == nil:
				t.Errorf("%s speedup unavailable, expected at least %gx", row.ID, floor)
			case *row.Speedup < floor:
				t.Errorf("%s speedup %gx < %gx", row.ID, *row.Speedup, floor)
			}
		}
	}
	for _, id := range []string{"B1b", "B1c", "B1d", "B2", "B3", "B4", "B5a", "B5b"} {
		if !rows[id] {
			t.Errorf("missing benchmark %s", id)
		}
	}
}

func runExplainUnit(t *testing.T, code string) {
	t.Helper()
	bun, err := exec.LookPath("bun")
	if err != nil {
		t.Fatalf("ordinary Bun is required to run parser tests: %v", err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, bun, "-e", code)
	cmd.Dir = perfFixtures(t)
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("Bun unit assertions: %v\n%s", err, output)
	}
}

func TestExplainGateParser(t *testing.T) {
	runExplainUnit(t, `
import assert from "node:assert/strict";
import { parseExplain, parseTrimmedBytes } from "./perf-gate.ts";
const summary = {
  accesses: { byName: 5, tested: 5, free: 44, testedSlotOnly: 0, provenWithoutAnyTest: 44 },
  dependencyAccesses: { byName: 88, tested: 2, free: 1, testedSlotOnly: 0, provenWithoutAnyTest: 1 },
  calls: { unknown: 3, guarded: 0, proven: 20 }, causes: 2,
};
const output = [
  "  [100ms] compile /tmp/bench 24.1 MB (28.4 MB trimmed)",
  JSON.stringify(summary),
  JSON.stringify({ rank: 1, file: "bench_suite.ts", inDependency: false, accesses: 5 }),
  JSON.stringify({ rank: 2, file: "node_modules/effect/dist/Effect.js", inDependency: true, accesses: 88 }),
].join("\r\n");
assert.deepEqual(parseExplain(output), {
  freeAccesses: 44, testedAccesses: 5, byNameAccesses: 5,
  appTypedPercent: 4900 / 54, freeAccessPercent: 4400 / 54,
  totalUntypedCauses: 1, effectImportFound: true,
});
assert.equal(parseTrimmedBytes(output), 28_400_000);
assert.equal(parseTrimmedBytes("compile"), null);
assert.equal(parseTrimmedBytes("(20 MiB trimmed)"), 20 * 1024 * 1024);
assert.throws(() => parseExplain("build log"), /summary/);
assert.throws(() => parseExplain(JSON.stringify(summary)), /causes/);
assert.throws(() => parseExplain(JSON.stringify({ ...summary, causes: 0, accesses: {} })), /accesses.free/);
assert.equal(parseExplain(JSON.stringify({
  ...summary, causes: 0, accesses: { free: 0, tested: 0, byName: 0 },
})).appTypedPercent, 100);
assert.equal(parseExplain(JSON.stringify({
  ...summary, causes: 0, modules: ["effect/Effect"],
})).effectImportFound, true);
`)
}

func TestExplainGateBundleGraph(t *testing.T) {
	runExplainUnit(t, `
import assert from "node:assert/strict";
import { bundleImportsEffect } from "./perf-gate.ts";
assert.equal(bundleImportsEffect({ inputs: { "main.ts": { imports: [], source: 'console.log("effect")' } } }), false);
assert.equal(bundleImportsEffect({ inputs: { "node_modules/effect/dist/index.js": { imports: [] } } }), true);
assert.equal(bundleImportsEffect({ inputs: { "main.ts": {
  imports: [{ path: "effect/Effect", kind: "require-call", external: true }],
} } }), true);
assert.equal(bundleImportsEffect({ inputs: { "main.ts": {
  imports: [{ path: "vendor/alias.js", original: "effect", kind: "import-statement" }],
} } }), true);
assert.equal(bundleImportsEffect({ inputs: { "main.ts": {} }, outputs: { "out": {
  imports: [{ path: "@effect/platform", kind: "dynamic-import" }],
} } }), true);
assert.throws(() => bundleImportsEffect({}), /bundle inputs/);
`)
}

func TestExplainGateThresholds(t *testing.T) {
	runExplainUnit(t, `
import assert from "node:assert/strict";
import { evaluateGates, parseBenchmark } from "./perf-gate.ts";
const pass = { binaryBytes: 31_457_280, trimmedBytes: 20_000_000, appTypedPercent: 95, effectImportFound: false };
const rows = [["B1b", 10], ["B4", 50], ["B5a", 2]].map(([id, speedup]) => (
  { id, speedup, aotChecksum: "-401", baselineChecksum: "-401" }
));
assert.deepEqual(evaluateGates(pass, pass, rows), []);
const unreported = { ...pass, trimmedBytes: null };
assert.deepEqual(evaluateGates(unreported, unreported, rows), [
  "hello missing Bun --trim telemetry", "bench_suite missing Bun --trim telemetry",
]);
assert.deepEqual(evaluateGates(
  { ...pass, binaryBytes: 31_457_281, trimmedBytes: 19_999_999 },
  { ...pass, appTypedPercent: 94.999, effectImportFound: true, trimmedBytes: 7_999_999 },
  [{ ...rows[0], speedup: 9.99, aotChecksum: "-402" }, rows[1]],
), [
  "hello trimmed 19999999 bytes < 20000000 bytes",
  "bench_suite app typed 94.999% < 95%", "bench_suite includes the Effect runtime",
  "bench_suite trimmed 7999999 bytes < 8000000 bytes", "hello binary 31457281 bytes > 31457280 bytes",
  "B1b checksum AOT -402 != baseline -401", "B1b speedup 9.99 < 10x", "B5a speedup unavailable < 2x",
]);
const log = ["B1b", "B1c", "B1d", "B2", "B3", "B4", "B5a", "B5b"].map(id =>
  id + " sample run ms= 3.5 ns/op= 17.50 sample= result chk= -100" +
    (id === "B4" ? " released= 200000" : "")
).join("\n");
assert.deepEqual(parseBenchmark(log).get("B4"), { ms: 3.5, checksum: "-100", released: "200000" });
assert.throws(() => parseBenchmark(log.replace(" released= 200000", "")), /B4/);
assert.throws(() => parseBenchmark(log + "\n" + log), /duplicate/);
`)
}
