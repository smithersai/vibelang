# `Experimental.Fuzz`

- **Plugin:** `tooling`
- **Feature:** `Experimental.Fuzz`
- **Lowered via:** standard library pack
- **Status:** Active
- **Origin:** migrated from VIP-70

## Overview

`Experimental.Fuzz` and `Experimental.FuzzSimulation` are standard-library modules (no compiler or grammar changes) providing coverage-guided fuzzing and deterministic fiber-schedule simulation for Effect programs. `Experimental.Fuzz.run` generates inputs directly from a Vibe `schema` (or an Effect `Arbitrary`), tracks coverage using Effect's existing spans, error tags, and observations, mutates interesting inputs, and shrinks failures into replayable findings. With `Experimental.FuzzSimulation`, the scheduler and virtual clock become part of the fuzzed input so concurrency races are discovered, shrunk, and replayed deterministically.

```text
seed ─► pick a kept input ─► mutate ─► generate a value ─► run the property
                                                                │
  kept inputs ◄── new feedback: spans, error tags, observations ┤
                                                                │
                      failure ─► shrink, same signature ─► recheck ─► finding + replay token
```

## Specification

```ts
schema Bytes = ReadonlyArray<number>

effect function parse(bytes: Bytes) {
  try Experimental.Fuzz.observe(`length:${Math.min(bytes.length, 4)}`)
  return bytes.length
}

export effect function campaign() {
  const report = try Experimental.Fuzz.run(Bytes, (bytes) => as(parse(bytes), true), { seed: 1, executions: 500_000 })
  return Experimental.Fuzz.formatReport(report)
}
```

### Module Surface

`Experimental.Fuzz` and `Experimental.FuzzSimulation` are in scope without imports per [platform stdlib](../effect/platform-stdlib.md) (requires `"builtins"` in `vibe.experimental`; see [configuration](config-files.md)). Their runtime subpaths are `vibelang-runtime/experimental/Fuzz` and `vibelang-runtime/experimental/FuzzSimulation`.

| Call | Meaning |
| --- | --- |
| `Fuzz.run(input, property, options?)` | Run a fuzzing campaign (`input` is a `Schema` or an `Arbitrary`) and return a report |
| `Fuzz.target(input, property, { id, revision, codec? })`, `Fuzz.runTarget(target, options)` | Define and run a target with a stable identity so a corpus store persists failures across runs |
| `Fuzz.observe(label)` | Record reaching a coverage stage (no-op outside a fuzz run) |
| `Fuzz.score(label, value)` | Record a numeric maximization objective to guide search across gradients |
| `Fuzz.formatReport(report)` | Format a printable failure report, or return `undefined` if the campaign passed |
| `Fuzz.Corpus` | Service storing kept corpus inputs and confirmed failures |
| `FuzzSimulation.execution()` | Execution mode fuzzing fiber scheduling and virtual time |

`Fuzz.run` options: `seed`, `executions`, `duration`, `plateau`, `maxFindings`, `feedback`, `execution`, `replay`.

### Rules

1. **Property contract.** Matches `Arbitrary.checkEffect`: returning `true` (or an `Effect` succeeding with `true`) passes; returning anything else, failing, or dying is a finding. Defects are always findings.
2. **Stopping budget.** A campaign stops at the first reached limit among `duration` (default 10 seconds if no budget is given), `executions`, `plateau`, and `maxFindings` (default `1`). Runs bounded only by `duration` are not execution-count reproducible across machines.
3. **Five feedback sources.** Spans (enabled by default), exit and error tags, `Fuzz.observe` labels, `Fuzz.score` values, and generated input structure. A report showing only structure and causes indicates no active coverage signal.
4. **Stable finding signatures.** Signatures are `ReturnedFalse`, `PropertyError:<tag>`, `Died:<constructor>`, or `Deadlock`. Shrinking preserves the signature so one failure never shrinks into an unrelated failure.
5. **Confirmation.** Every shrunk finding is re-executed once more; failures that do not reproduce identically are reported as flaky rather than falsified.
6. **Deterministic replay.** `finding.replay` captures the generator tape, schedule tape, and shrink path; `Fuzz.run(input, property, { replay })` reproduces the exact failure. Replaying against a changed generator reports a mismatch rather than a pass.
7. **Corpus persistence.** Confirmed failures are persisted as JSON-encoded values using the schema's codec so they survive generator changes; kept corpus inputs are a search cache keyed to `revision`.
8. **Closed-world simulation.** Under `FuzzSimulation.execution()`, each execution runs on an isolated scheduler and virtual clock that advances to the next timer when no fiber is runnable. An unfinished property with no runnable fibers and no pending timers is a `Deadlock` finding.
9. **Closed-world boundaries.** Real I/O, foreign `Promise`s, `Date.now()`, and shared mutable state lie outside the simulation and make properties nondeterministic. Non-yielding synchronous loops cannot be interrupted and must be bounded in a separate process or worker.
10. **Test integration.** `it.effect.fuzz` runs a bounded fuzz campaign inside `@effect/vitest` ([`Experimental.Test`](std-test.md)).

### Empirical Benchmarks

From the upstream fuzz guide: a parser guarded by a four-byte magic prefix passes 100,000 random `checkEffect` runs, while `Fuzz.run` finds the crash across all seeds 1–8 in a median of 93,017.5 executions using only existing Effect spans. Two concurrent check-then-write balance withdrawals trigger a lost update at execution 5 under `FuzzSimulation.execution()` and shrink to amounts `[1, 1]`.

### Host Needs

None—runs in browsers, Workers, Node.js, and Bun. File-backed corpus persistence requires `FileSystem`.

## Comparison

Equivalent campaign in the reference engine 1.x:

```ts
import { Fuzz } from "@smthrs/fuzz"
import { Arbitrary, Effect, Schema } from "effect"

const Bytes = Schema.Array(Schema.Number)

const parse = (bytes: ReadonlyArray<number>) =>
  Effect.gen(function*() {
    yield* Fuzz.observe(`length:${Math.min(bytes.length, 4)}`)
    return bytes.length
  })

export const main = Effect.gen(function*() {
  const report = yield* Fuzz.run(Arbitrary.schema(Bytes), (bytes) => parse(bytes).pipe(Effect.as(true)), {
    seed: 1,
    executions: 500_000
  })
  return Fuzz.formatReport(report)
})
```

| Program | Tokens (`o200k_base`) | Lines |
| --- | --- | --- |
| Vibe | 90 | 11 |
| Reference engine 1.x | 143 | 18 |

## Upstream Path

`Experimental.Fuzz` tracks the upstream Effect fuzzing contribution file for file (adding the `Schema` convenience overload that delegates to `Arbitrary.schema`). Once Effect ships a built-in `Fuzz` module, `Experimental.Fuzz` can retire in favor of bare `Fuzz` ([Effect modules in scope](../effect/effect-modules-in-scope.md)).


## Carried over from VIP-70 (main, through 2026-12-08)

Status in VIP-70 as last updated on main:

> **Status:** accepted by Will, 2026-11-23 — **standard library only (no compiler or language changes)**. Will: "58 I accept. I accept every other language proposal but ones that don't require a change to the language and are purely library functions that don't require compiler changes at all should be marked as such". Implemented in the runtime as `Experimental.Fuzz` and `Experimental.FuzzSimulation`. Since 2026-11-30 `it.effect.fuzz` is `Experimental.Fuzz.extend(it).effect.fuzz`, because `@effect/vitest` has no `fuzz` of its own. The [coverage table](../archived/2026-11-30-stdlib-coverage.md), checked by a test, maps each name this VIP specifies to its export and a test that uses it, as of 2026-11-30.
