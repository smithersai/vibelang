// The "Runtime cost" table on the Effect users page states what the committed
// benchmark measured (docs/user/benchmarks/runtime-cost). A rerun rewrites
// results.json, so a page left with old numbers, ratios or versions fails here,
// along with inconsistent sample counts or timings.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { loops, summarize, tableHeader, tableRows } from "../user/benchmarks/runtime-cost/loops.mjs"

const read = path => readFileSync(new URL(path, import.meta.url), "utf8")
const BENCHMARK = "../user/benchmarks/runtime-cost/"
const results = JSON.parse(read(BENCHMARK + "results.json"))
const page = read("../user/src/vibelang-features/114-vibelang-for-effect-users.md")
const readme = read(BENCHMARK + "README.md")

// section returns the text under "## Runtime cost", up to the next heading.
function section(text) {
  const start = text.indexOf("\n## Runtime cost\n")
  assert.ok(start >= 0, "the page keeps its Runtime cost section")
  const end = text.indexOf("\n## ", start + 1)
  return text.slice(start, end < 0 ? undefined : end)
}

const loop = id => results.loops.find(entry => entry.id === id)
const ratio = (slow, fast) => Math.round(loop(slow).medianMs / loop(fast).medianMs)
const compiler = /^VibeLang (\d+\.\d+\.\d+\S*) /.exec(results.versions.compiler)?.[1]
const node = results.versions.node.replace(/^v/, "")
const load = values => Math.round(values[0])

// The facts both the page and the README state about the run.
const facts = [
  `the ${compiler} compiler built from commit \`${results.versions.compilerCommit}\``,
  `Node ${node}`,
  `Effect ${results.versions.effect}`,
  `${results.machine.cpuModel} and ${results.machine.logicalCpus} logical CPUs`,
  `the 1-minute load average was ${load(results.machine.loadAverageStart)} at the start and ${load(results.machine.loadAverageEnd)} at the end`,
]

test("the Runtime cost table rows are the committed results", () => {
  const rows = section(page).split("\n").filter(line => line.startsWith("|"))
  assert.deepEqual(rows, [...tableHeader, ...tableRows(results)])
})

test("the Runtime cost text states the run's versions, machine, method and ratios", () => {
  const text = section(page)
  assert.ok(compiler, "results.json records the compiler version")
  const platform = `${results.machine.os.split(" ")[0]} ${results.machine.arch}`
  const stated = [
    ...facts,
    `on ${platform}`,
    `${results.method.warmupRuns} untimed warm-up runs, then ${results.method.trials} timed runs`,
    `\`Effect.fn\` generator calls took about ${ratio("effect-fn", "vibelang-try")} times as long as Effect-contracted VibeLang calls`,
    `The \`catch\` loop took about ${ratio("vibelang-catch", "effect-or-else-succeed")} times as long as the hand-written \`Effect.orElseSucceed\` loop`,
  ]
  assert.deepEqual(stated.filter(fact => !text.includes(fact)), [])
  assert.ok(text.includes("https://github.com/smithersai/vibelang/tree/main/docs/user/benchmarks/runtime-cost"), "the section links the benchmark")
})

test("the benchmark README states the same run", () => {
  assert.deepEqual(facts.filter(fact => !readme.includes(fact)), [])
  assert.ok(readme.includes(`\`vibelang-runtime\` ${results.versions.vibelangRuntime}`))
})

test("invalid run counts fail before the compiler or the child loop starts", () => {
  const runner = fileURLToPath(new URL(BENCHMARK + "run.mjs", import.meta.url))
  for (const args of [
    ["--trials", "0"], ["--trials", "1.5"], ["--trials", "NaN"], ["--trials"],
    ["--warmup", "-1"], ["--warmup", ""], ["--warmup", "9007199254740992"],
    ["--child", "plain-function", "--trials", "Infinity"],
  ]) {
    const result = spawnSync(process.execPath, [runner, ...args], {
      encoding: "utf8",
      env: { VIBELANG: runner + ".missing" },
    })
    assert.equal(result.status, 1)
    assert.match(result.stderr, /Invalid --(trials|warmup)/, args.join(" "))
  }
})

test("the recorded loops match the benchmark in table order", () => {
  const identity = ({ id, label, calls }) => ({ id, label, calls })
  assert.deepEqual(results.loops.map(identity), loops.map(identity))
  assert.ok(Number.isSafeInteger(results.method.trials) && results.method.trials > 0)
  assert.ok(Number.isSafeInteger(results.method.warmupRuns) && results.method.warmupRuns >= 0)
})

test("each loop's summary agrees with its recorded runs", () => {
  for (const entry of results.loops) {
    const sorted = [...entry.trialsMs].sort((a, b) => a - b)
    assert.equal(sorted.length, results.method.trials, entry.id)
    assert.ok(sorted.every(ms => Number.isFinite(ms) && ms > 0), entry.id)
    assert.equal(entry.minMs, sorted[0], entry.id)
    assert.equal(entry.maxMs, sorted.at(-1), entry.id)
    const center = Math.floor(sorted.length / 2)
    const median = sorted.length % 2 ? sorted[center] : (sorted[center - 1] + sorted[center]) / 2
    // The runner rounds the samples and both summaries independently to three decimals.
    assert.ok(Number.isFinite(entry.medianMs) && Number.isFinite(entry.medianNsPerCall), entry.id)
    assert.ok(Math.abs(entry.medianMs - median) <= 0.001 + 1e-9, entry.id)
    const scale = 1e6 / entry.calls
    assert.ok(Math.abs(entry.medianNsPerCall - median * scale) <= 0.0005 * (scale + 1) + 1e-9, entry.id)
  }
})

test("the runner rejects wrong loops, missing samples and invalid timings", () => {
  const [loop] = loops
  for (const sample of [
    { id: "other", trialsMs: [1] }, { id: loop.id }, { id: loop.id, trialsMs: [] },
    ...[null, "1", NaN, Infinity, Number.MAX_VALUE, -1, 0, 0.0001].map(ms => ({ id: loop.id, trialsMs: [ms] })),
  ]) {
    assert.throws(() => summarize(loop, sample, 1), /Invalid trial data/)
  }
})

test("the runner keeps trial order and computes per-call time before rounding", () => {
  const [loop] = loops
  const { id, label, calls } = loop
  assert.deepEqual(summarize(loop, { id, trialsMs: [4, 2.0004, 1, 3.0004] }, 4), {
    id, label, calls, trialsMs: [4, 2, 1, 3], minMs: 1, medianMs: 2.5, maxMs: 4, medianNsPerCall: 12.502,
  })
  assert.equal(summarize(loop, { id, trialsMs: [4, 1, 3] }, 3).medianMs, 3)
})
