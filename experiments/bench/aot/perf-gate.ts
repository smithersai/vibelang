#!/usr/bin/env bun
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

function record(value: unknown): Record<string, unknown> | undefined {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
}

function count(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`Invalid Bun explain field ${field}: ${JSON.stringify(value)}`);
  }
  return value;
}

const effectPath = /(?:^(?:effect(?:\/|$)|@effect\/)|(?:^|\/)node_modules\/(?:effect(?:\/|$)|@effect\/))/;

function isEffectPath(value: unknown): boolean {
  return typeof value === "string" && effectPath.test(value.replaceAll("\\", "/"));
}

export function bundleImportsEffect(graph: unknown): boolean {
  const metafile = record(graph);
  const inputs = record(metafile?.inputs);
  if (!inputs) throw new Error("Missing Bun bundle inputs");
  const outputs = record(metafile?.outputs) ?? {};
  for (const entries of [inputs, outputs]) {
    for (const [path, entry] of Object.entries(entries)) {
      if (isEffectPath(path)) return true;
      const imports = record(entry)?.imports;
      if (Array.isArray(imports) && imports.some(edge => {
        const dependency = record(edge);
        return isEffectPath(dependency?.path) || isEffectPath(dependency?.original);
      })) return true;
    }
  }
  return false;
}

export function parseExplain(output: string) {
  // Bun interleaves a summary JSON object and ranked cause objects with build logs.
  const rows = output.split(/\r?\n/).map(line => line.trim())
    .filter(line => line.startsWith("{"))
    .map(line => {
      const value: unknown = JSON.parse(line);
      return record(value);
    });
  const summaries = rows.filter(row => row && "accesses" in row && "causes" in row && !("rank" in row));
  if (summaries.length !== 1) throw new Error(`Expected one Bun explain summary, found ${summaries.length}`);
  const summary = summaries[0];
  const accesses = record(summary?.accesses);
  const freeAccesses = count(accesses?.free, "accesses.free");
  const testedAccesses = count(accesses?.tested, "accesses.tested");
  const byNameAccesses = count(accesses?.byName, "accesses.byName");
  const total = freeAccesses + testedAccesses + byNameAccesses;
  const causes = rows.filter(row => row && "rank" in row);
  const expectedCauses = count(summary?.causes, "causes");
  if (causes.length !== expectedCauses || causes.some(cause => typeof cause?.inDependency !== "boolean")) {
    throw new Error(`Invalid Bun explain causes: got ${causes.length}, expected ${expectedCauses}, each with inDependency`);
  }
  return {
    freeAccesses,
    testedAccesses,
    byNameAccesses,
    appTypedPercent: total === 0 ? 100 : 100 * (freeAccesses + testedAccesses) / total,
    freeAccessPercent: total === 0 ? 100 : 100 * freeAccesses / total,
    totalUntypedCauses: causes.filter(cause => cause?.inDependency === false).length,
    effectImportFound: (Array.isArray(summary?.modules) && summary.modules.some(isEffectPath)) || causes.some(cause => isEffectPath(cause?.file)),
  };
}

const byteUnits: Readonly<Record<string, number>> = {
  B: 1, KB: 1e3, MB: 1e6, GB: 1e9, KiB: 1024, MiB: 1024 ** 2, GiB: 1024 ** 3,
};

export function parseTrimmedBytes(output: string): number | null {
  const match = /\((\d+(?:\.\d+)?)\s+(B|KB|MB|GB|KiB|MiB|GiB) trimmed\)/.exec(output);
  return match ? Math.round(Number(match[1]) * byteUnits[match[2]]) : null;
}

const benchmarkIDs = ["B1b", "B1c", "B1d", "B2", "B3", "B4", "B5a", "B5b"] as const;
const speedFloors = { B1b: 10, B4: 50, B5a: 2 };
type Measurement = { checksum: string; released?: string; ms: number };
type Comparison = {
  id: string;
  aotChecksum: string;
  baselineChecksum: string;
  aotReleased?: string;
  baselineReleased?: string;
  speedup: number | null;
};

export function parseBenchmark(output: string): Map<string, Measurement> {
  const measurements = new Map<string, Measurement>();
  for (const line of output.split(/\r?\n/)) {
    const match = /^(B\d\w*)\s+.*?\bms=\s*(\S+)\s+ns\/op=.*\bchk=\s*(-?\d+)(?:\s+released=\s*(\d+))?\s*$/.exec(line);
    if (!match) continue;
    const [, id, elapsed, checksum, released] = match;
    const ms = Number(elapsed);
    if (!Number.isFinite(ms) || ms < 0 || measurements.has(id)) {
      throw new Error(`Invalid or duplicate benchmark row: ${line}`);
    }
    measurements.set(id, { checksum, released, ms });
  }
  for (const id of benchmarkIDs) {
    const measurement = measurements.get(id);
    if (!measurement || (id === "B4" && measurement.released === undefined)) {
      throw new Error(`Missing or malformed ${id} benchmark row`);
    }
  }
  return measurements;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return (sorted[middle] + sorted[Math.floor((sorted.length - 1) / 2)]) / 2;
}

function compareRuns(aot: Map<string, Measurement>[], baseline: Map<string, Measurement>[]): Comparison[] {
  const ids = new Set([...aot, ...baseline].flatMap(run => [...run.keys()]));
  return [...ids].map(id => {
    const aotRows = repeatableRows(aot, id);
    const baselineRows = repeatableRows(baseline, id);
    const aotMs = median(aotRows.map(row => row.ms));
    return {
      id,
      aotChecksum: aotRows[0].checksum,
      baselineChecksum: baselineRows[0].checksum,
      aotReleased: aotRows[0].released,
      baselineReleased: baselineRows[0].released,
      speedup: aotMs > 0 ? median(baselineRows.map(row => row.ms)) / aotMs : null,
    };
  });
}

function repeatableRows(runs: Map<string, Measurement>[], id: string): Measurement[] {
  const first = runs[0].get(id);
  return runs.map(run => {
    const row = run.get(id);
    if (!first || !row || first.checksum !== row.checksum || first.released !== row.released) {
      throw new Error(`${id} is missing or has inconsistent checksums across repetitions`);
    }
    return row;
  });
}

type BuildMetrics = ReturnType<typeof parseExplain> & { binaryBytes: number; trimmedBytes: number | null };
type ThresholdMetrics = Pick<BuildMetrics, "binaryBytes" | "trimmedBytes" | "appTypedPercent" | "effectImportFound">;

export function evaluateGates(hello: ThresholdMetrics, bench: ThresholdMetrics, comparisons: Comparison[]): string[] {
  const failures: string[] = [];
  for (const [name, result, minTrim] of [["hello", hello, 20_000_000], ["bench_suite", bench, 8_000_000]] as const) {
    if (result.appTypedPercent < 95) failures.push(`${name} app typed ${result.appTypedPercent}% < 95%`);
    if (result.effectImportFound) failures.push(`${name} includes the Effect runtime`);
    if (result.binaryBytes <= 0) failures.push(`${name} binary size ${result.binaryBytes} bytes must be positive`);
    if (result.trimmedBytes === null) {
      failures.push(`${name} missing Bun --trim telemetry`);
    } else if (result.trimmedBytes < minTrim) {
      failures.push(`${name} trimmed ${result.trimmedBytes} bytes < ${minTrim} bytes`);
    }
  }
  if (hello.binaryBytes > 31_457_280) failures.push(`hello binary ${hello.binaryBytes} bytes > 31457280 bytes`);
  for (const row of comparisons) {
    if (row.aotChecksum !== row.baselineChecksum) {
      failures.push(`${row.id} checksum AOT ${row.aotChecksum} != baseline ${row.baselineChecksum}`);
    }
    if (row.aotReleased !== row.baselineReleased) {
      failures.push(`${row.id} released AOT ${row.aotReleased} != baseline ${row.baselineReleased}`);
    }
  }
  for (const [id, floor] of Object.entries(speedFloors)) {
    const speedup = comparisons.find(row => row.id === id)?.speedup;
    if (speedup == null || speedup < floor) failures.push(`${id} speedup ${speedup ?? "unavailable"} < ${floor}x`);
  }
  return failures;
}

function run(command: string[]) {
  const child = Bun.spawnSync(command, { stdout: "pipe", stderr: "pipe", timeout: 120_000 });
  const stdout = child.stdout.toString();
  const stderr = child.stderr.toString();
  if (!child.success) {
    throw new Error(`${command.join(" ")} failed (exit ${child.exitCode}, signal ${child.signalCode ?? "none"}):\n${stdout}${stderr}`);
  }
  return { stdout, stderr, maxRSS: child.resourceUsage?.maxRSS ?? 0 };
}

function emit(name: string, target: string, preEmitted: string | undefined): string {
  if (preEmitted) return resolve(preEmitted);
  const compiler = process.env.VIBELANG_TSC_BIN ?? resolve(import.meta.dir, "../../../typescript/built/local/tsc");
  run([compiler, "aot", join(import.meta.dir, `${name}.vibe`), "--target=bun", "--emit-only", "-o", target]);
  return target;
}

function compile(bun: string, source: string, binary: string): BuildMetrics {
  const metafile = `${binary}.meta.json`;
  const result = run([
    bun, "compile", "--trim", "--explain=json", "--disallow-code-generation-from-strings=strict",
    "--outfile", binary, `--metafile=${metafile}`, source,
  ]);
  const output = `${result.stdout}\n${result.stderr}`;
  const explanation = parseExplain(output);
  const graph: unknown = JSON.parse(readFileSync(metafile, "utf8"));
  const effectImportFound = bundleImportsEffect(graph) || explanation.effectImportFound;
  return { ...explanation, effectImportFound, binaryBytes: statSync(binary).size, trimmedBytes: parseTrimmedBytes(output) };
}

function main(): void {
  const { values } = parseArgs({
    options: {
      mode: { type: "string", default: "ci" }, json: { type: "boolean" },
      "hello-ts": { type: "string" }, "bench-ts": { type: "string" },
    },
  });
  if (values.mode !== "ci" && values.mode !== "full") throw new Error(`Unknown mode ${values.mode}`);
  const repeats = values.mode === "full" ? 5 : 1;
  const bun = process.env.BUN_AOT ?? process.env.BUN_AOT_BIN ?? process.execPath;
  const directory = mkdtempSync(join(tmpdir(), "vibelang-perf-gate-"));
  try {
    const helloPath = join(directory, "hello");
    const benchPath = join(directory, "bench_suite");
    const hello = compile(bun, emit("hello", helloPath + ".ts", values["hello-ts"]), helloPath);
    const bench = compile(bun, emit("bench_suite", benchPath + ".ts", values["bench-ts"]), benchPath);
    const startTimes: number[] = [];
    let peakRSS = 0;
    for (let i = 0; i < Math.max(3, repeats); i++) {
      const start = performance.now();
      const result = run([helloPath]);
      startTimes.push(performance.now() - start);
      peakRSS = Math.max(peakRSS, result.maxRSS);
    }
    const aot = [];
    const baseline = [];
    for (let i = 0; i < repeats; i++) {
      aot.push(parseBenchmark(run([benchPath]).stdout));
      baseline.push(parseBenchmark(run([bun, "run", join(import.meta.dir, "effect-baseline.ts")]).stdout));
    }
    const benchmarks = compareRuns(aot, baseline);
    const failures = evaluateGates(hello, bench, benchmarks);
    // The frozen summary pairs the hello footprint with the benchmark's typing counts.
    const summary = {
      ...bench, binaryBytes: hello.binaryBytes, trimmedBytes: hello.trimmedBytes ?? 0,
      effectImportFound: hello.effectImportFound || bench.effectImportFound,
      coldStartMedianMs: median(startTimes), peakRssMb: peakRSS / 1e6,
      hello, bench, checksumsMatch: benchmarks.every(row => row.aotChecksum === row.baselineChecksum
        && row.aotReleased === row.baselineReleased),
      benchmarks, failures,
    };
    console.error("Fixture       App typed %         Free %              Causes  Binary bytes  Trimmed bytes  Effect");
    for (const [name, result] of [["hello", hello], ["bench_suite", bench]] as const) {
      console.error([name.padEnd(14), String(result.appTypedPercent).padEnd(20), String(result.freeAccessPercent).padEnd(20),
        String(result.totalUntypedCauses).padEnd(8), String(result.binaryBytes).padEnd(14),
        String(result.trimmedBytes ?? "unreported").padEnd(15), result.effectImportFound].join(""));
    }
    for (const row of benchmarks) {
      console.error(`${row.id.padEnd(4)}  ${row.speedup?.toFixed(2) ?? "unavailable"}x  checksum ${row.aotChecksum} / ${row.baselineChecksum}`);
    }
    if (values.json) console.log(JSON.stringify(summary));
    for (const failure of failures) console.error(`FAIL ${failure}`);
    if (failures.length) process.exitCode = 1;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
