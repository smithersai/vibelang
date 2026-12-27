// The loops the runner times, in the order of the docs table. Each `label`
// is that loop's row label on the "Runtime cost" docs page.
export const loops = [
  {
    id: "vibelang-try",
    label: "200,000 Effect-contracted VibeLang calls without `catch`",
    module: "vibe-loops.js",
    exportName: "tryLoop",
    calls: 200_000,
  },
  {
    id: "effect-fn",
    label: "200,000 `Effect.fn` generator calls",
    module: "effect-loops.js",
    exportName: "fnLoop",
    calls: 200_000,
  },
  {
    id: "vibelang-catch",
    label: "1,000,000 `step(n) catch () => 0` expressions",
    module: "vibe-loops.js",
    exportName: "catchLoop",
    calls: 1_000_000,
  },
  {
    id: "effect-or-else-succeed",
    label: "1,000,000 `Effect.succeed`/`Effect.fail` steps with `Effect.orElseSucceed`",
    module: "effect-loops.js",
    exportName: "orElseSucceedLoop",
    calls: 1_000_000,
  },
  {
    id: "plain-function",
    label: "1,000,000 `plainStep(n)` plain-function calls from effect code",
    module: "vibe-loops.js",
    exportName: "plainLoop",
    calls: 1_000_000,
  },
]

// The value each loop returns after `count` calls. The step fails when the
// next value is a multiple of 250,000; recovery and `plainStep` reset to zero.
export const expected = (loop, count) => (loop.calls === 200_000 ? count : count % 250_000)

const round = (value) => Math.round(value * 1000) / 1000

// Validate each child report before replacing the previous benchmark results.
export function summarize(loop, sample, trials) {
  const times = sample?.trialsMs
  if (sample?.id !== loop.id || !Array.isArray(times) || times.length !== trials ||
      !times.every(ms => Number.isFinite(ms) && ms <= Number.MAX_SAFE_INTEGER && round(ms) > 0)) {
    throw new Error(`Invalid trial data for ${loop.id}`)
  }
  const sorted = [...times].sort((a, b) => a - b)
  const middle = Math.floor(trials / 2)
  const median = trials % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
  return {
    id: loop.id,
    label: loop.label,
    calls: loop.calls,
    trialsMs: times.map(round),
    minMs: round(sorted[0]),
    medianMs: round(median),
    maxMs: round(sorted.at(-1)),
    medianNsPerCall: round((median * 1e6) / loop.calls),
  }
}

const ms = (value) =>
  value < 10 ? `${value.toFixed(1)} ms` : `${Math.round(value).toLocaleString("en-US")} ms`
const ns = (value) =>
  value < 10 ? `${value.toFixed(1)} ns` : `${Math.round(value).toLocaleString("en-US")} ns`

// The docs table rows for a results file, one per loop, in table order.
export const tableRows = (results) =>
  results.loops.map(
    (loop) => `| ${loop.label} | ${ms(loop.minMs)} | ${ms(loop.medianMs)} | ${ms(loop.maxMs)} | ${ns(loop.medianNsPerCall)} |`,
  )

export const tableHeader = ["| Loop | Min | Median | Max | Median per call |", "| --- | ---: | ---: | ---: | ---: |"]
