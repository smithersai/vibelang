# `Experimental.Test`

- **Plugin:** `tooling`
- **Feature:** `Experimental.Test`
- **Lowered via:** standard library pack
- **Status:** Active
- **Origin:** migrated from VIP-71

## Overview

`Experimental.Test` is a standard-library module (no compiler or grammar changes) of test layers, plan/journal assertions, and conformance suites for agentic and durable programs. Unit tests continue to run under `@effect/vitest`, with `Experimental.Test` supplying deterministic doubles for models, host files/commands, and crash-restartable durable engines.

```text
the program under test                  in production                          in a test
──────────────────────                  ─────────────                          ─────────
LanguageModel.generateObject  ◄───────  Experimental.Model.use("anthropic:…")  Test.replay(recorded)     no network, no key
FileSystem, ChildProcess      ◄───────  NodeServices.layer                     Test.host({ files })      fixed files
workflow steps                ◄───────  Experimental.Durable.sqlite(…)         Test.restartable          crashes between steps
time                          ◄───────  the clock                              TestClock (Effect)        moved by the test
```

## Specification

```ts
import { expect, it } from "@effect/vitest"
import recorded from "./fixtures/label.json" with { type: "json" }

schema Label { type: "bug" | "feature" | "question" | "chore" }

effect function label(title: string) {
  const reply = try LanguageModel.generateObject({ prompt: `Label this issue: ${title}`, schema: Label })
  return reply.value
}

it.effect("labels a crash as a bug", () => effect {
  provide Experimental.Test.replay(recorded) {
    const result = try label("Crash on start")
    try Effect.try(() => expect(result.type).toBe("bug"))
  }
})
```

### Module Surface

`Experimental.Test` is in scope without imports per [platform stdlib](../effect/platform-stdlib.md) (requires `"builtins"` in `vibe.experimental`; see [configuration](config-files.md)). Its runtime subpath is `vibelang-runtime/experimental/Test`. Effect's `TestClock` and `TestConsole` remain in scope under their own names.

**Doubles (layers):**

| Layer | Stands in for | Behavior | Reference engine counterpart |
| --- | --- | --- | --- |
| `Test.replay(fixture)` | `LanguageModel` | Strict replay: each recorded call is claimed once; unrecorded requests defect; never contacts a provider | `RecordedModel` |
| `Test.record(path, { live })` | `LanguageModel` | Replays `path`; on a miss calls `live` and writes the response | `CachedModel`, `FixtureStore.makeFile` |
| `Test.decisions(fixture)`, `Test.recordDecisions(path, { live })` | `DecisionModel` | Strict replay and record-on-miss pair for decision models | `CachedEvaluator` |
| `Test.host({ files, commands? })` | `FileSystem`, `Path`, `ChildProcessSpawner` | Deterministic virtual host from an in-memory record | `TestHost.layer` |
| `Test.durable` | Durable engine | In-memory engine on a test clock | `TestLayers.unit`, `MemoryEngine` |
| `Test.restartable` | Durable engine | In-memory engine with `Test.crash` to kill and resume runs between steps | `RestartableEngine` |
| `Test.poisoned` | Every service | Fails on any service access to prove a workflow body is pure at plan time | `TestLayers.poisoned` |

**Assertions (Effects):**

| Call | Asserts | Reference engine counterpart |
| --- | --- | --- |
| `Test.plan(W, ...args)` | Inspects nodes, edges, and keys of a workflow plan before execution | `PlanAssertions` |
| `Test.journal(run)` | Inspects which steps ran, in what order, and how many attempts occurred | `JournalAssertions` |
| `Test.divergence(runA, runB)` | Finds the first attributable difference between two run journals | `Divergence` |

**Conformance suites (for custom implementations and forks):**

| Suite | Certifies | Reference engine counterpart |
| --- | --- | --- |
| `Test.conformance.engine()` | Nine black-box cases covering identity, interruption, replay, and races | `Conformance.coreSuite` |
| `Test.conformance.host()` | Host service bundle conformance | `HostSuite.hostSuite` |
| `Experimental.Sandbox.check(provider)` | Sandbox provider conformance ([`Experimental.Sandbox`](../agent/std-sandbox.md)) | `SandboxConformance.check` |

### Rules

1. **Runner.** Tests use `@effect/vitest`: `it.effect` runs on `TestClock`, `it.live` runs on real time, and `it.effect.fuzz` runs a bounded campaign under [`Experimental.Fuzz`](std-fuzz.md).
2. **Replay never spends.** `Test.replay` holds no live model layer. Recording is explicitly opted into via `Test.record` naming its `live` layer. A missing recording fails the test rather than silently calling a network provider.
3. **Executable fixture integrity.** Interrupted calls are never recorded (preventing truncated streams from replaying as aborted turns), and calls rejected by the permission kernel are never recorded.
4. **Model-ID-independent matching.** Recordings match regardless of model ID so changing a model seat does not break replay tests.
5. **No secrets in fixtures.** Recorders read credentials from `Config` and never write keys into fixture files.
6. **No environment variable switches.** Whether a test records or replays is explicit in source code; the library never reads `process.env`.
7. **Cross-process HTTP mock (`Test.modelServer`).** `Test.modelServer({ fixture })` serves Chat Completions over HTTP from a fixture and returns `501` for any unrecorded request.
8. **Crash recovery testing.** `Test.durable` validates plans and journals in memory, whereas proving crash recovery requires `Test.restartable` or closing and reopening a real persistent store.
9. **Conformance scope.** `Test.conformance.engine()` verifies the nine core engine invariants; additional guarantees (such as signal delivery) require their own conformance cases before an implementation claims compliance.
10. **Runner-agnostic primitives.** Assertions are ordinary Effects and conformance suites are plain values that run under any test runner.

### Host Needs

`Test.replay`, `Test.host`, `Test.durable`, and all assertions require no host APIs and run in a browser. `Test.record` requires `FileSystem`. `Test.modelServer` requires an HTTP server.

## Comparison

Equivalent test in the reference engine 1.x:

```ts
import { Model } from "@smthrs/model"
import { CachedModel, FixtureStore } from "@smthrs/testing"
import { expect, it } from "@smthrs/testing/Vitest"
import { Effect, Layer } from "effect"
import { label, layer } from "./std-model.js"

const model = Layer.unwrap(
  Effect.gen(function*() {
    const live = yield* Model.Model
    const store = yield* Effect.acquireRelease(FixtureStore.makeFile("fixtures/label.json"), (store) => store.flush())
    return CachedModel.layer({ live, fixture: store })
  })
).pipe(Layer.provide(layer("")))

it.effect("labels a crash as a bug", () =>
  Effect.gen(function*() {
    const result = yield* label("Crash on start")
    expect(result.type).toBe("bug")
  }).pipe(Effect.provide(model)))
```

| Program | Tokens (`o200k_base`) | Lines |
| --- | --- | --- |
| Vibe (test + 7-line function under test) | 142 | 16 |
| Reference engine 1.x (test alone; function is 317 tokens more) | 185 | 19 |

## Dependencies

- [`Experimental.Durable`](../durable/std-durable.md) — durable engine interfaces mocked by `Test.durable` and `Test.restartable`.
- [`Experimental.Model`](../agent/std-model.md) — `LanguageModel` and `DecisionModel` services.
- [`Experimental.Fuzz`](std-fuzz.md) — `it.effect.fuzz`.
- [Eval files](eval-declarations.md) — `vibe eval` supplies `Test.replay` by default and `Test.record` under `--live`.


## Carried over from VIP-71 (main, through 2026-12-08)

Status in VIP-71 as last updated on main:

> **Status:** accepted by Will, 2026-11-23 — **standard library only (no compiler or language changes)**. Will: "58 I accept. I accept every other language proposal but ones that don't require a change to the language and are purely library functions that don't require compiler changes at all should be marked as such". Implemented in the runtime as `Experimental.Test`. `Test.recordDecisions`, `Test.plan`, `Test.poisoned` and `Test.conformance.host()` landed 2026-11-30. `Test.poisoned` wraps an effect instead of being a layer, because an Effect layer can add services but cannot hide one. As of 2026-11-30 a required service read under it fails, but an optional read (`Effect.serviceOption`) finds no service instead of failing, because Effect's `Context` cannot tell an optional service from a reference with a default. As of 2026-11-30 a recorder holds a lock on the fixture's canonical path, across processes on one host, from its reread to its rename; the lock is broken only when its holder's process has exited, and a lock path the recorder did not write is reported and left untouched. As of 2026-11-30 a lock under the recorder's own process ID is treated as live, so a recorder in another thread of the process never breaks it; a waiting recorder can be interrupted, and after 30 seconds under one unchanged holder it fails with the lock path and the holder's process ID named, which is how a lock left by a killed recorder whose ID was reused is reported. The same limit covers a wait behind a live process that is breaking a dead holder's lock. A recorder resolves its fixture's path once, when its layer is built, and reads, locks and replaces that file wherever the working directory goes afterwards. A recorded decision is unanswered for the reason the live answer was. The [coverage table](../archived/2026-11-30-stdlib-coverage.md), checked by a test, maps each name this VIP specifies to its export and a test that uses it, as of 2026-11-30.
