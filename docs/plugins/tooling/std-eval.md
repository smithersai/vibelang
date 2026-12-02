# `Experimental.Eval` and `Experimental.Scorer`

- **Plugin:** `tooling`
- **Feature:** `Experimental.Eval` and `Experimental.Scorer`
- **Lowered via:** standard library pack
- **Status:** Active
- **Origin:** migrated from VIP-69

## Overview

`Experimental.Eval` and `Experimental.Scorer` are standard-library modules (no compiler or grammar changes) for evaluating probabilistic and agentic programs. `Experimental.Eval` executes a fixed suite of cases against a target, `Experimental.Scorer` grades each output in `[0, 1]`, and a pure gate compares results against a committed baseline to produce a CI exit code. Five outcomes stay distinct end to end: a failed target, an inconclusive scorer, a regressed score, nondeterministic movement on an unchanged step, and a missing observation.

```text
cases ──► target ──► output ──► scorers ──► scores in [0, 1] ──► compare with baseline ──► gate
                                 │ exact, contains, checks                │ regressed?       │ 0  pass
                                 │ rubric / decide: a model grades        │ moved? missing?  │ 1  regressed
                                 │ custom: Scorer.make                    │ only noise?      │ 5  could not decide
```

File discovery, CLI execution (`vibe eval`), and bundle exclusion are specified in [eval files](eval-declarations.md).

## Specification

```ts
effect function greet(name: string) {
  return `Hello, ${name}`
}

const polite = Experimental.Scorer.make({
  name: "polite",
  version: "1",
  score: (run: { output: string; expected: string }) => run.output === run.expected ? 1 : 0
})

export default Experimental.Eval.suite("greet", {
  target: greet,
  cases: [{ name: "ada", input: ["Ada"], expected: "Hello, Ada" }],
  scorers: [polite],
  gate: { min: 1, tolerance: 0 }
})
```

### Module Surface

`Experimental.Eval` and `Experimental.Scorer` are in scope without imports per [platform stdlib](../effect/platform-stdlib.md) (requires `"builtins"` in `vibe.experimental`; see [configuration](config-files.md)). Their runtime subpaths are `vibelang-runtime/experimental/Eval` and `vibelang-runtime/experimental/Scorer`.

| Call | Meaning | Reference engine counterpart |
| --- | --- | --- |
| `Eval.suite(name, { target, cases, scorers, trials?, concurrency?, gate? })` | Declare a suite without executing it | `Suite.make`, `Binding.make` |
| `Eval.run(suite, { runId?, trials?, k? })` | Execute every case and score every output | `Runner.run` + `CaseExecutor` |
| `Eval.baseline(run)`, `Eval.write`, `Eval.load` | Build a baseline from a run, serialize to text, and parse back | `Baseline.fromRun`, `Baseline.write`, `Baseline.load` |
| `Eval.compare(baseline, run, tolerances?)` | Compute regressions, nondeterminism, and missing observations | `Regression.compare` |
| `Eval.gate(report, { mean?, min?, perCase?, tolerance? })` | Produce `{ verdict, exitCode, summary }` synchronously | `Gate.check`, `Gate.ciGrade`, `ScoreGate` |
| `Eval.fromJsonLines(text, options)` | Load eval cases from JSONL text | `Suite.fromJsonLines` |
| `Eval.passAtK(n, c, k)` | Probability that at least one of `k` trials passes given `c` passes in `n` | `Trials.passAtK` |

| Scorer API | Behavior | Reference engine counterpart |
| --- | --- | --- |
| `Scorer.exact` | Whitespace-collapsed equality for strings; canonical JSON equality otherwise | `Scorers` |
| `Scorer.contains(text?)` | Containment check (falls back to case `expected` when `text` is omitted) | `Scorers` |
| `Scorer.checks([...])` | Pure data-record text checks (`includes`, `excludes`, `words`, `excludesOpener`, `complete`) | `Checks` |
| `Scorer.rubric(criteria, { model, layer? })` | Model-graded rubric against written criteria | `Rubric` |
| `Scorer.decide(decision, { model, layer?, pass? })` | `DecisionModel` judge (`Decision.probability`, `Decision.rate`, or `Decision.classify`) | `DecisionModel` / Jev |
| `Scorer.calibrate(scorer, labelled)` | Measure judge agreement against labelled examples | `Rubric` calibration |
| `Scorer.make({ name, version, config?, score })` | Custom scorer mapping `{ input, output, expected }` to a number or Effect of a number | `Scorer.make` |
| `Scorer.bind(scorer, W, { sampling, timeout? })` | Layer scoring live workflow runs | `Binding.make`, `Sampling` |
| `Scorer.ScoreStore`, `Scorer.memory`, `Scorer.layerSql`, `Scorer.sampled` | Score persistence (`recordOnce`, `observations`, `aggregate`, `prune`) and FNV-1a sampling | `SqlScoreStore`, `Sampling` |

### Core Rules

1. **Finite scores in `[0, 1]`.** Any score outside `[0, 1]` or non-finite is refused.
2. **Stable scorer identity (`scorerKey`).** A scorer's identity is the SHA-256 of the RFC 8785 canonical JSON of `{ id: name, version, config }`, recorded on every score it produces. Changing grader logic requires bumping `version`. Duplicate `scorerKey`s in a suite are refused. Every scorer configuration, check list, and rubric declaration is copied and frozen on creation so caller mutation cannot alter grading under the same key.
3. **Failure vs. inconclusive.** A scorer that fails, times out, or self-interrupts records an inconclusive observation with a reason and code rather than failing the suite or becoming score `0`. A target that fails or self-interrupts is a failed case (not score `0`).
4. **Regression vs. nondeterminism.** Each case's step key is the first 16 hex digits of SHA-256 of the output's canonical JSON (with sets and maps sorted; non-JSON outputs get one step key per type). A score drop at a changed step key is a regression; score movement at an unchanged step key is nondeterminism. Leftover scores at changed step keys pair by score rank. `trials` executes a case multiple times to measure spread (a trial requires a fresh call rather than replaying one recording).
5. **Explicit baselines.** `Eval.baseline` records successful scores only and never updates itself automatically. `Eval.write` produces version-1 baseline JSON with sorted keys/records and one record per line so diffs show one line per changed score (interoperable with `Baseline.load`).
6. **Pure gating.** `Eval.gate(report, options)` is a pure synchronous function returning `{ verdict, exitCode, summary }`. `min` sets the lowest passing score, `mean` sets the lowest passing average, `perCase` checks per-case thresholds, and `tolerance` ignores regressions/nondeterminism within that bound (`Eval.compare` also supports `{ absolute, relative }` tolerances).
7. **Three exit codes.**
   - `0`: every case cleared the gate (a partial pass never exits `0`).
   - `1`: a score regressed, a target failed, or an observation is missing on either side.
   - `5`: the gate could not decide (empty score set, inconclusive scorer, judge outage, or invalid threshold). An inconclusive observation accounts for one baseline record so a judge outage exits `5` rather than `1`.
8. **Model-graded judges (`rubric` and `decide`).**
   - `Scorer.rubric` requires an explicit judge `{ model: seat }` (never defaulting to the model under test) and includes the seat, criteria, examples, rule, and instructions in `scorerKey`. `layer` supplies the `LanguageModel` (defaulting to `Experimental.Model.use(model)`).
   - `Scorer.decide` grades `{ context, focus?, output }` via `Decision.probability`, `Decision.rate` (mapped from 0 at lowest to 1 at highest), or `Decision.classify` (probability of `pass` labels, with `meta.pass` recording label pass). Locate decisions are refused; refused/missing/invalid answers are inconclusive.
   - `Scorer.calibrate(scorer, labelled)` checks agreement (`meta.pass` or score `>= threshold`, default `1`; inconclusive agrees with nothing).
   - There is no default tolerance: a suite combining a `rubric` or `decide` scorer with a gate and no `tolerance` records a warning in `suite.warnings` and logs it via `Effect.logWarning` before execution. `scorer.judge` exposes the judge's seat.
9. **Live workflow scoring and retention.**
   - `Scorer.bind(scorer, W, { sampling, timeout })` returns a layer wrapping `W`'s registered body on `WorkflowEngine`, scoring only successful completions. Sampling is `"all"`, `"none"`, or a ratio in `(0, 1)` with a seed via FNV-1a (`Scorer.sampled`) over run ID, `scorerKey`, and seed.
   - Observations key on workflow, run ID, and `scorerKey` (idempotent across replays/resumes/joins). Default `timeout` is 1 minute; any scorer failure, timeout, or self-interruption records an inconclusive observation and never alters the workflow result.
   - `Scorer.ScoreStore` persists observations via `Scorer.memory` or `Scorer.layerSql` (`score_observations` table on Effect's `SqlClient`). `Durable.sweep({ olderThan })` leaves scores intact so trends outlive pruned runs; `ScoreStore.prune({ olderThan })` deletes older observations explicitly and returns the count.
10. **Non-throwing constructors and limits.** `Eval.suite` and `Scorer.make` never throw synchronously: invalid scorer identity records `scorer.problem`, `Eval.run` refuses malformed suites with `invalid_suite` and the offending path before execution, and `Eval.passAtK` returns `NaN` for impossible counts. A suite holds at most 10,000 cases and runs at most 1,024 concurrently (`Suite.limits`); a case's scorers run sequentially so at most `concurrency` targets or scorers run at once. `Eval.run`'s `runId` defaults to the suite name plus `Clock` start time.

### Host Needs

None for pure scoring. Rubric and decision judges need a model ([`Experimental.Model`](../agent/std-model.md)). Persisted live observations need the SQL store provided by [`Experimental.Durable`](../durable/std-durable.md).

## Comparison

Equivalent evaluation and gate in the reference engine 1.x:

```ts
import { Baseline, CaseExecutor, Gate, Regression, Runner, Suite } from "@smthrs/evals"
import { Binding, Scorer } from "@smthrs/scorers"
import { Effect, Layer } from "effect"

const greet = (name: string) => Effect.succeed(`Hello, ${name}`)

const exactMatch = Scorer.make({
  id: "example/exact-match",
  version: "1",
  name: "exact-match",
  score: ({ groundTruth, output }) => Effect.succeed({ score: output === groundTruth ? 1 : 0 })
})

const executor = CaseExecutor.make((suiteCase) =>
  Effect.map(greet((suiteCase.input as { readonly name: string }).name), (output) => ({
    output,
    stepKey: suiteCase.name,
    latencyMs: 0,
    target: { name: "greet" }
  }))
)

export const gate = (committed: string) =>
  Effect.gen(function*() {
    const suite = yield* Suite.make({
      name: "greet",
      cases: [{ name: "ada", input: { name: "Ada" }, expected: "Hello, Ada" }],
      bindings: [Binding.make({ scorer: exactMatch, appliesTo: { name: "greet" }, groundTruth: "Hello, Ada" })],
      concurrency: 1
    })
    const run = yield* Runner.run(suite, { runId: "nightly-2026-11-09", at: "2026-11-09T00:00:00.000Z" })
    const report = yield* Regression.compare(yield* Baseline.load(committed), run)
    return Gate.ciGrade(yield* Gate.check(report))
  }).pipe(Effect.provide(Layer.succeed(CaseExecutor.CaseExecutor)(executor)))
```

| Program | Tokens (`o200k_base`) | Lines |
| --- | --- | --- |
| Vibe | 130 | 16 |
| Reference engine 1.x | 392 | 34 |

## Dependencies

- [`Experimental.Model`](../agent/std-model.md) — rubric and decision judges (optional for pure suites).
- [`Experimental.Durable`](../durable/std-durable.md) — persisted live workflow scores (optional for suite runs).
- [Eval files](eval-declarations.md) — `*.eval.vibe` discovery and `vibe eval` runner.


## Carried over from VIP-69 (main, through 2026-12-08)

Status in VIP-69 as last updated on main:

> **Status:** accepted by Will, 2026-11-23 — **standard library only (no compiler or language changes)**. Will: "58 I accept. I accept every other language proposal but ones that don't require a change to the language and are purely library functions that don't require compiler changes at all should be marked as such". Implemented in the runtime as `Experimental.Eval` and `Experimental.Scorer`. Since 2026-11-30 a judge's `layer` is optional and defaults to `Experimental.Model.use(model)` for `rubric` and `Experimental.Model.decide(model)` for `decide`. The [coverage table](../archived/2026-11-30-stdlib-coverage.md), checked by a test, maps each name this VIP specifies to its export and a test that uses it, as of 2026-11-30.
