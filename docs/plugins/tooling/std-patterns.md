# `Experimental.Patterns` and `PACKAGE.vibe`

- **Plugin:** `tooling`
- **Feature:** `Experimental.Patterns` and `PACKAGE.vibe`
- **Lowered via:** standard library pack
- **Status:** Active
- **Origin:** migrated from VIP-73

## Overview

`Experimental.Patterns` is a standard-library module (no compiler or grammar changes) implementing higher-order orchestration patterns—review loops, panels, debates, merge queues, runbooks, sagas, and related control shapes—as plain Effect functions. Alongside it, `PACKAGE.vibe` is a build-graph convention allowing packages to declare build targets in VibeLang anywhere `PACKAGE.ts` is accepted today, upholding the rule that anything writable in TypeScript is writable in VibeLang.

```text
question ──► Panel.run ──┬─► astra  ─┐
                         ├─► sol    ─┤ opinions, keyed by name, in declaration order
                         ├─► fable  ─┼──────────────────────────────────────────────► moderator ──► verdict
                         └─► opus   ─┘

goal ──► ReviewLoop.run ──► produce ──► review ──► approved?  yes ──► { _tag: "Approved", output }
                                           ▲          │ no, rounds left
                                           └─ revise ◄┘          none left ──► { _tag: "Exhausted", output, review }
```

## Specification

```ts
task Ask {
  effect call(reviewer: string, question: string) { return try Review(reviewer, question) }
}

workflow SpecGate {
  effect call(revision: string) {
    return try Experimental.Patterns.Panel.run(revision, {
      panelists: {
        astra: (revision) => Ask("astra", revision),
        sol: (revision) => Ask("sol", revision),
        fable: (revision) => Ask("fable", revision),
        opus: (revision) => Ask("opus", revision)
      },
      moderator: effect ({ opinions }) => Object.values(opinions).every((grade) => grade.lgtm)
    })
  }
}
```

### `Experimental.Patterns` Module Surface

In scope without imports per [platform stdlib](../effect/platform-stdlib.md) (requires `"builtins"` in `vibe.experimental`; see [configuration](config-files.md)). Its runtime subpath is `vibelang-runtime/experimental/Patterns`, depending only on `effect`. Each pattern lives in its own sub-namespace (`Experimental.Patterns.Panel`, `Experimental.Patterns.ReviewLoop`, etc.), and each `run` function's options type is named `Options`.

| Call | Meaning | Reference engine counterpart |
| --- | --- | --- |
| `Panel.run(input, { panelists, moderator, concurrency? })` | Run every panelist on `input`, then pass the moderator a record of opinions | `Panel.run` |
| `ReviewLoop.run(input, { produce, review, revise, maxRounds, stall? })` | Produce, review, and revise until approved, stalled, or rounds exhausted | `ReviewLoop.run` |
| `Debate.run(input, options)` | Bounded alternating exchange settled by a judge | `Debate.run` |
| `Escalation.run(input, { rungs })` | Try each rung in order until one result is accepted | `Escalation.run` |
| `MapReduce.run(input, options)` | Split, map each part, and reduce the results | `MapReduce.run` |
| `Bounded.run(members, { concurrency })` | Execute Effects up to `concurrency` at a time, highest priority first | `Bounded.run` |
| `Quarantine.run(members, options)`, `Quarantine.settle(result)` | Continue past failed members and classify each as `Succeeded` or `Quarantined` | `Quarantine` |
| `Saga.run(input, { steps })` | Forward steps whose compensations unwind in reverse on failure | `Saga.run` |
| `CheckSuite.run(input, { checks, strategy })` | Run independent checks under a concurrency bound and reduce to one verdict | `CheckSuite.run` |
| `MergeQueue.run(input, { members, concurrency })` | Land members in prioritized order under queue-owned concurrency | `MergeQueue.run` |
| `Runbook.run(input, { steps, approve, onDeny })` | Ordered steps gated by approval according to step risk | `Runbook.run` |
| `Kanban.run(items, { columns })` | Move items through ordered columns with per-column bounds | `Kanban.run` |
| `Supervisor.run(input, options)` | Boss plans, workers execute, boss reviews, retriable work re-delegated | `Supervisor.run` |
| `Sidecar.run(input, options)` | Run a shadow beside the primary and measure divergence | `Sidecar.run` |
| `DriftDetector.run(input, options)` | Capture a snapshot, compare against baseline, and alert on drift | `DriftDetector.run` |
| `Intervene.run(input, options)` | Read target, propose change, apply behind optional approval, report | `Intervene.run` |
| `Trellis.validate(plan, envelope)`, `Trellis.execute(plan, options)` | Validate and execute a model-authored delegation plan inside a fixed envelope | `Trellis` |
| `DelegationChain.run(prompt, options)` | Fixed chain: refine, plan, derisk, execute, review, settle | `DelegationChain.run` |
| `Optimizer.run(input, options)` | Generate, evaluate, and improve until target score or iteration bound | `Optimizer.make` |
| `ScanFixVerify.run(input, options)` | Scan for issues, fix concurrently, verify, repeat until clean | `ScanFixVerify.make` |
| `Recursion.run(input, options)` | Bounded recursive expansion inside a depth and fan-out envelope | `Recursion.recurse` |
| `Burndown.run(items, options)` | Work down a backlog round by round under bounded concurrency and capacity | `Burndown.round` |
| `PatternError` | `Data.TaggedError` (`_tag: "PatternError"`) carrying `code`, `message`, `cause?` | `PatternError` |

### Rules for `Experimental.Patterns`

1. **Plain Effect functions.** Every pattern accepts Effect-returning stage callbacks and returns one `Effect`, adding no keywords, declaration forms, or compiler diagnostics.
2. **Full type inference.** Result, error union, and service requirements are inferred directly from the supplied stage callbacks.
3. **Composable durability.** Patterns add no durability of their own: calling a `task` inside a `workflow` stage is durable ([`task` and `workflow`](../durable/tasks-and-workflows.md)), while calling an ordinary Effect is not.
4. **Typed option validation (`PatternError`).** Invalid options fail in the Effect error channel with `PatternError` (never thrown synchronously), preserving the nine codes (`missing_slot`, `recursion_bound`, `envelope_conflict`, `invalid_decorator`, `invalid_input`, `exhausted`, `stalled`, `quarantined`, `compensation_failed`) and matching refusal messages so handlers interoperate across libraries.
5. **Snapshot options at call time.** Options are read once when `run` is invoked; later caller mutation does not affect pending runs.
6. **Tagged multi-outcome results.** Patterns with multiple terminal states return tagged records (e.g., `ReviewLoop.run` returns `{ _tag: "Approved", output }`, `{ _tag: "Exhausted", output, review }`, or `{ _tag: "Stalled", output, review, stalled }`) suited for `match`.
7. **Declaration-order opinion records.** `Panel.run` takes a named record of panelists and passes opinions to the moderator in declaration order regardless of completion order.
8. **Shared approval vocabulary.** A review approves with `true`, `"approved"`, or an object whose own `approved` or `accepted` property is `true`.
9. **Canonical JSON stall detection.** `stall: { rounds, on }` stops a loop when reviewed output repeats `rounds` consecutive times (`on`: `"stop"`, `"park"`, or `"escalate"`), comparing canonical JSON text directly (non-JSON values such as `bigint` or class instances are not compared).

### Excluded Graph-Builder Forms

Only `run` forms are ported (`Optimizer.run`, `ScanFixVerify.run`, `Recursion.run`, and `Burndown.run` provide direct `run` equivalents for graph-only upstream shapes). Declarative `make` builders and flow-valued `Pattern` slot/decorator wrappers are omitted because VibeLang `workflow` declarations already derive static plans directly from code ([`task` and `workflow`](../durable/tasks-and-workflows.md)).

### `PACKAGE.vibe` Build Declarations

A package may declare its build targets in `PACKAGE.vibe` anywhere `PACKAGE.ts` is used:

```ts
// PACKAGE.vibe
import { Filegroup } from "@smthrs/targets/Filegroup"
import { glob } from "@smthrs/targets/Input"
import { Package as declare } from "@smthrs/targets/Package"

export const Package = declare({
  targets: {
    sources: Filegroup({ srcs: [glob("src/**/*.vibe")] })
  }
})
```

1. **Ordinary VibeLang module.** No special compiler file kind or implicit target scope; it imports target constructors and exports values just like `PACKAGE.ts`.
2. **Build-system discovery.** Discovery, loading, cache keys, and affected-file selection treat `PACKAGE.vibe` identically to `PACKAGE.ts` inside the build system (no compiler changes).
3. **One declaration per directory.** A directory containing both `PACKAGE.ts` and `PACKAGE.vibe` is an error naming both files rather than an implicit precedence rule.
4. **Pure value evaluation.** Loading `PACKAGE.vibe` constructs target values without a runtime layer or top-level Effect execution.
5. **Zero overhead for TypeScript-only repos.** `PACKAGE.ts` continues working without loading the VibeLang compiler.

### Host Needs

`Experimental.Patterns` is pure Effect code with zero host requirements (runs in browsers, Workers, Node.js, and Bun). `PACKAGE.vibe` requires the VibeLang compiler in the build system host.

## Comparison

Equivalent panel in the reference engine 1.x:

```ts
import { Panel } from "@smthrs/patterns"
import * as Effect from "effect/Effect"

declare const ask: (reviewer: string, revision: string) => Effect.Effect<{ readonly lgtm: boolean }>

export const specGate = (revision: string) =>
  Panel.run(revision, {
    panelists: {
      astra: (revision) => ask("astra", revision),
      sol: (revision) => ask("sol", revision),
      fable: (revision) => ask("fable", revision),
      opus: (revision) => ask("opus", revision)
    },
    moderator: ({ opinions }) => Effect.succeed(Object.values(opinions).every((grade) => grade.lgtm))
  })
```

## Dependencies

- [Platform stdlib](../effect/platform-stdlib.md) — `Experimental.*` namespace conventions.
- [`task` and `workflow`](../durable/tasks-and-workflows.md) — declared workflow plans replacing upstream `make`.
- [`Experimental.Test`](std-test.md) — engine conformance testing for durable fan-out.


## Carried over from VIP-73 (main, through 2026-12-08)

Status in VIP-73 as last updated on main:

> **Status:** accepted by Will, 2026-11-23 — **standard library only (no compiler or language changes)**. Will: "58 I accept. I accept every other language proposal but ones that don't require a change to the language and are purely library functions that don't require compiler changes at all should be marked as such". Implemented in the runtime as `Experimental.Patterns` (`PACKAGE.vibe` is a build-graph convention requiring no compiler changes). Checked 2026-11-30: every pattern has a behavior test; no `PACKAGE.vibe` build-graph support exists yet. The [coverage table](../archived/2026-11-30-stdlib-coverage.md), checked by a test, maps each name this VIP specifies to its export and a test that uses it, as of 2026-11-30.
