# Eval files (`*.eval.vibe`) and `vibe eval` CLI

- **Plugin:** `tooling`
- **Feature:** Eval files (`*.eval.vibe`) and `vibe eval` CLI
- **Lowered via:** toolchain / CLI
- **Status:** Active
- **Origin:** migrated from VIP-59

## Overview

Agentic behavior is probabilistic, so evals have the same toolchain standing as unit tests—with no new language syntax. A unit test is `it.effect(…)` in a `*.test.vibe` file; an eval is `Experimental.Eval.suite(…)` in a `*.eval.vibe` (or `*.eval.vibex`) file. TypeScript inference already types each case's `input` and `expected` against the target function. What the toolchain provides is discovery by file name, a runner command (`vibe eval` / `vibelang eval`) with CI exit codes, and exclusion from production bundles. Because live evals can spend tokens, the default run replays recordings and spends nothing unless `--live` is explicitly passed.

```text
              a test                               an eval
 file         src/greet.test.vibe                  src/greet.eval.vibe
 declares     it.effect("…", () => effect { … })   export default Experimental.Eval.suite("greet", { target, cases, scorers })
 asserts      equal, or it fails                   a score in [0, 1], compared with a committed baseline
 command      vitest                               vibe eval            replays recordings, spends nothing
                                                   vibe eval --live     calls models, writes recordings
 exit code    0 pass, 1 fail                       0 pass, 1 regressed, 5 could not decide
```

The runtime library—scorers, judges, baselines, regression comparisons, and gates—is specified in [`Experimental.Eval` and `Experimental.Scorer`](std-eval.md).

## Specification

```ts
// src/greet.eval.vibe
effect function greet(name: string) {
  return `Hello, ${name}`
}

export default Experimental.Eval.suite("greet", {
  target: greet,
  cases: [{ name: "ada", input: ["Ada"], expected: "Hello, Ada" }],
  scorers: [Experimental.Scorer.exact]
})
```

```text
$ vibe eval
greet  ada  exact 1.00  (baseline 1.00)
1 suite, 1 case, 0 regressed. 0 model calls.
```

### Rules

1. **File kind.** A file named `*.eval.vibe` or `*.eval.vibex` is an eval file. Its default export is one suite or an array of suites.
2. **Declaration.** `Experimental.Eval.suite(name, { target, cases, scorers, trials?, gate? })` constructs a suite value and runs nothing. Importing an eval file never spends a token.
3. **Typing.** `target` is any function returning an `Effect`: an `effect function`, a `task`, or a `workflow`. `input` is inferred as the target's parameter tuple and `expected` as its success type; a mismatched case is an ordinary type error.
4. **Identity.** A case's baseline key combines the suite name, case name, and target tag. A `task` or `workflow` supplies its derived tag; a plain function supplies its name.
5. **Static discovery.** `vibe eval --list` imports each eval file and prints its suites and cases without invoking any target.
6. **Default run spends nothing.** `vibe eval` provides a recorded model layer ([`Experimental.Test`](std-test.md)). Any model call without a recording is not sent: the case is undecided and the run exits `5`. `vibe eval --live` calls live models and writes recordings. No environment variable switches between replay and live modes.
7. **Baselines and exit codes.** Runs compare scores against the committed baseline file beside the eval file (`greet.eval.baseline.json`) and exit `0` (pass), `1` (regressed), or `5` (undecided). `--update` rewrites the baseline, and never rewrites it when any case failed, went undecided, or had an inconclusive scorer.
8. **Production bundle exclusion.** Eval files are never reachable from an application entry. Bundler plugins (`vibelang-vite` and `vibelang-unplugin`) refuse imports of eval files from non-eval files.
9. **No `eval` keyword.** `eval` retains its JavaScript meaning (and remains banned in effect code per [`effect` functions](../effect/effect-and-async-functions.md)).

### Why No Grammar Syntax

| What a keyword would have to earn | Does it? |
| --- | --- |
| Something the compiler must derive | No—`Parameters` and the success type come from TypeScript inference. |
| Something the compiler must erase | No—a file kind excludes evals from bundles, just like tests. |
| Fewer tokens | Only ~8 tokens per suite (`export default Experimental.Eval.suite(` vs. `eval greet {`). |
| TypeScript or TC39 precedent | None. Ecosystem precedent is Evalite (`evalite("name", { data, task, scorers })` in `*.eval.ts`). |

By contrast, `theorem` ([theorems](../proofs/theorems.md)) uses syntax because the compiler lowers and erases it for formal proving. Evals execute at runtime and produce sampled scores rather than universal proofs.

### CLI and Runner Behavior

`vibe eval [--list] [--live] [--update] [--trials N] [path...]` (also aliased as `vibelang eval`, implemented in `packages/compiler/eval.mjs`) imports each eval file through `vibelang/register` and executes its suites using `Experimental.Eval` and `Experimental.Test` resolved from the eval file's own dependency graph so suites and runner share a single copy of the runtime and `effect`.

```text
src/greet.eval.vibe             the suites
src/greet.eval.baseline.json    committed scores; written only by --update
src/greet.eval.recording.json   model calls; written only by --live
```

- **Paths.** Each path argument is an eval file or a directory searched recursively for eval files (default: current working directory). `node_modules`, `dist`, `build`, `coverage`, and dot-prefixed directories are skipped.
- **Recordings.** One recording file per eval file (`<name>.eval.recording.json`, written in `Experimental.Test.record` format). Suites in the same file share it, and each recorded call is claimed once.
- **Live models.** Under `--live`, unrecorded calls use the eval file's `live` export—a `LanguageModel` layer such as `export const live = Experimental.Model.use("anthropic:…")`. A file without a `live` export fails any case that invokes a model; suites that call no model need no `live` export.
- **Multiple suites per file.** A single-suite file stores the baseline output of `Experimental.Eval.write`. A multi-suite file stores `{"suites":[…],"version":1}` with one baseline per suite. Duplicate suite names in the same file are refused.
- **`--update`.** Rewrites the baseline only when no case failed, went undecided, or had an inconclusive scorer, then grades the run against the written baseline so `gate` thresholds still govern the exit code.
- **Missing baseline.** Running without a baseline file exits `1`, names `--update`, and writes nothing.
- **Trials.** `--trials N` overrides any suite-declared `trials`; `--trials` greater than `1` requires `--live` (replaying one recording multiple times measures replay rather than spread).
- **Exit codes.** `0` (pass), `1` (regressed or missing baseline), `5` (undecided, compile failure, missing suite export, or no eval files found); `1` outranks `5` across suites and files. Invalid CLI arguments (including `--trials > 1` without `--live`) exit `2` without running. `--list` with no eval files exits `0`.
- **Bundler refusal.** `vibelang-vite` and `vibelang-unplugin` refuse imports that resolve to an eval file from any non-eval importer during both build and dev server execution, including served `*.eval.vibex.jsx` IDs and inline module-declaration outputs. An eval file may be an entry point and may import another eval file.
- **Current scope limits.** `--list` prints target tags, while baseline record keying by target tag lives in `Experimental.Eval` ([`std-eval`](std-eval.md)). The default runner injects `LanguageModel` only; a `DecisionModel` required by a target is provided by the suite itself.

## Comparison

Equivalent suite in the reference engine 1.x:

```ts
import { CaseExecutor, Runner, Suite } from "@smthrs/evals"
import { Binding, Scorer } from "@smthrs/scorers"
import { Effect, Layer } from "effect"

const greet = (name: string) => Effect.succeed(`Hello, ${name}`)

const exact = Scorer.make({
  id: "example/exact",
  version: "1",
  name: "exact",
  score: ({ groundTruth, output }) => Effect.succeed({ score: output === groundTruth ? 1 : 0 })
})

const executor = CaseExecutor.make((suiteCase) =>
  Effect.map(greet(suiteCase.input as string), (output) => ({
    output,
    stepKey: suiteCase.name,
    latencyMs: 0,
    target: { name: "greet" }
  }))
)

export const program = Effect.gen(function*() {
  const suite = yield* Suite.make({
    name: "greet",
    cases: [{ name: "ada", input: "Ada", expected: "Hello, Ada" }],
    bindings: [Binding.make({ scorer: exact, appliesTo: { name: "greet" }, groundTruth: "Hello, Ada" })],
    concurrency: 1
  })
  return yield* Runner.run(suite, { runId: "local", at: "2026-11-09T00:00:00.000Z" })
}).pipe(Effect.provide(Layer.succeed(CaseExecutor.CaseExecutor)(executor)))
```

| Program | Tokens (`o200k_base`) | Lines |
| --- | --- | --- |
| Vibe | 69 | 9 |
| Reference engine 1.x | 320 | 31 |

## Alternatives Considered

- **`eval Name { case … }` syntax:** clashes with JavaScript's `eval`, adds grammar with no compiler-derived benefit.
- **Live by default, replay by flag:** makes CI or automated loops spend money by accident.
- **Evals inside `*.test.vibe` (`it.eval`):** mixes paid live runs into fast, free `vitest` runs.
- **`eval` members inside `task`:** couples test fixtures to production code and durable plan identity.

## Dependencies

- [`Experimental.Eval` and `Experimental.Scorer`](std-eval.md) — suites, scorers, baselines, and gates.
- [`Experimental.Test`](std-test.md) — recorded model replay and recording layers.


## Carried over from VIP-59 (main, through 2026-12-08)

Status in VIP-59 as last updated on main:

> **Status:** accepted by Will, 2026-11-23 (toolchain/CLI — `*.eval.vibe` file kind, `vibelang eval`, bundler refusal; no grammar changes). Will: "58 I accept. I accept every other language proposal but ones that don't require a change to the language and are purely library functions that don't require compiler changes at all should be marked as such". Implemented: `vibelang eval` with `--list`, `--live`, `--update` and `--trials` in the `vibelang` package (`packages/compiler/eval.mjs`), and the refusal of eval-file imports in `vibelang-vite` and `vibelang-unplugin`. See [Implementation](#implementation). Verified 2026-11-30: rules 1 to 9 are implemented and tested by `packages/compiler/test/eval-cli.test.mjs`, the plugins' `eval-files.test.mjs`, `packages/runtime/tests/eval-target.test.ts` and the `vip59-*` cases. Two notes under "Not done here" are out of date: the runtime's baseline record now carries the target's tag (rule 4), and the default run replays a `DecisionModel` from `<name>.eval.decisions.json`. A real provider behind `--live` was not exercised; the tests use a scripted model.
