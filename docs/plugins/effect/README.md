# `effect` Plugin Pack

The `effect` plugin pack provides VibeLang's first-class syntax, prelude, and static checks for writing [Effect 4](effect-version.md) programs on top of TypeScript.

## Architecture and Design Principles

- **Composable `tsgo` lowering:** All `effect` plugin features are implemented as composable TypeScript language plugins lowered through the minimal `tsgo` `contentMappers` patch (`directive`, `checkFile` + `queryType`, and `transformEmit`), rather than a monolithic compiler fork.
- **Lowering targets:** Surface syntax lowers directly to public Effect 4 APIs — `Effect.gen`, `Effect.fn`, `yield*`, `Effect.catch`, `Data.TaggedError`, `Effect.all` / `Effect.raceAll` / `Effect.raceAllFirst` / `Effect.forEach`, `Effect.forkChild` / `Effect.forkIn` / `Effect.forkScoped` / `Effect.forkDetach` / `Fiber.join`, `Stream.runForEachWhile` / `Stream.callback`, `Effect.uninterruptibleMask` / `Effect.interruptible`, and an auto-imported Effect prelude (`Effect` globals, Effect root/subpath namespaces, and `Experimental`).
- **Explicit function coloring:** Effectful callables are always marked explicitly with the `effect` keyword (`effect function`, `effect () =>`, `effect function*`, `effect { }`). Plain functions and arrows remain ordinary TypeScript/JavaScript with no unmarked-lambda guessing, and `async` / `await` keeps its native Promise semantics.
- **Standard module calls and `|>` pipelines:** Operations compose through ordinary Effect module calls and the [`|>` pipe operator](../syntax/pipe.md) — never through receiver-type dot-method dispatch (`datamethods`) or implicit service-call shorthands.
- **Dependency-injected platform I/O:** `.vibe` code accesses host and platform APIs exclusively through injected Effect services (or escapes to `.ts` files / named top-level `module` blocks), checked statically via `checkFile` + `queryType`.

## Feature Specifications

### Core Effect Syntax, Types, and Error Handling

| Document | Feature | Lowered via | Status |
| --- | --- | --- | --- |
| [`effect-and-async-functions.md`](effect-and-async-functions.md) | `effect` and `async` functions | `contentMapper` (`Effect.gen` / `Effect.fn`) | Active |
| [`effect-blocks-and-do.md`](effect-blocks-and-do.md) | `effect { }` blocks and TC39 `do { }` expressions | `contentMapper` (`Effect.gen`, IIFE/expression) | Active |
| [`effect-type-shorthand.md`](effect-type-shorthand.md) | `A!E!R` Effect type shorthand | `contentMapper` (`Effect.Effect<A, E, R>`) | Active |
| [`throw.md`](throw.md) | `throw` and calls that may throw | `contentMapper` + `checkFile`/`queryType` | Active |
| [`try-runs-effects.md`](try-runs-effects.md) | `try` runs Effects and `catch` handles typed errors | `contentMapper` (`yield*`, `Effect.catch`) | Active |
| [`error-declarations.md`](error-declarations.md) | `error` declarations | `contentMapper` (`Data.TaggedError`) | Active |
| [`throw-expressions.md`](throw-expressions.md) | TC39 `throw` expressions | `contentMapper` | Active |
| [`tagged-catch.md`](tagged-catch.md) | Concise tagged `catch` (`e catch { when ... }`) | `contentMapper` (`Effect.catch` + pattern match lowering) | Active |

### Concurrency, Streams, and Interruption

| Document | Feature | Lowered via | Status |
| --- | --- | --- | --- |
| [`fork.md`](fork.md) | `fork` and `join` | `contentMapper` (`Effect.forkChild` / `Effect.forkScoped` / `Fiber.join`) | Active |
| [`concurrent.md`](concurrent.md) | Concurrent Effects (`try.all`, `try.race`, `try.any`, `try.allSettled`) | `contentMapper` (`Effect.all` / `Effect.raceAll` / `Effect.raceFirst`) | Active |
| [`for-concurrent.md`](for-concurrent.md) | `for concurrent` loops | `contentMapper` (`Effect.forEach` with concurrency) | Active |
| [`for-try.md`](for-try.md) | Iterating a Stream with `for try` | `contentMapper` (`Stream.runForEach`) | Active |
| [`producers.md`](producers.md) | Producers (`effect function*` returning `Stream`) | `contentMapper` (`Stream.callback`) | Active |
| [`interruption-blocks.md`](interruption-blocks.md) | Interruption blocks (`uninterruptible`, `restore`, `interruptible`) | `contentMapper` (`Effect.uninterruptibleMask` / `Effect.interruptible`) | Active |
| [`defer-finalizers.md`](defer-finalizers.md) | `defer` scoped finalizers in `effect` code (from VIP-79) | `contentMapper` (`Effect.addFinalizer` / scope) | Active |

### Prelude, Runtime Contract, and Platform Policy

| Document | Feature | Lowered via | Status |
| --- | --- | --- | --- |
| [`effect-globals.md`](effect-globals.md) | Effect globals in scope | `contentMapper` prelude | Active |
| [`effect-modules-in-scope.md`](effect-modules-in-scope.md) | Effect modules in scope | `contentMapper` prelude | Active |
| [`top-level-and-main.md`](top-level-and-main.md) | Top-level `await` and explicit entry points | `contentMapper` | Active |
| [`effect-version.md`](effect-version.md) | Effect runtime version compatibility (`^4.1.0`) | runtime / package contract | Active |
| [`platform-stdlib.md`](platform-stdlib.md) | Platform standard library and host-call policy | `contentMapper` prelude + `checkFile` | Active |

### Future Proposals (Open RFPs)

| Document | Feature | Lowered via | Status |
| --- | --- | --- | --- |
| [`effectify-the-universe.md`](effectify-the-universe.md) | Effectify the universe (future proposal) | RFP (not yet lowered) | Open RFP |

## Pinned TC39 Specification Snapshots

Two features in this plugin pack adopt pinned TC39 proposal drafts verbatim for grammar, precedence, and parenthesization rules:

- [`tc39-do-expressions/README.md`](tc39-do-expressions/README.md) — Pinned TC39 `do` expressions snapshot (referenced by [`effect-blocks-and-do.md`](effect-blocks-and-do.md)).
- [`tc39-throw-expressions/README.md`](tc39-throw-expressions/README.md) — Pinned TC39 `throw` expressions snapshot (referenced by [`throw-expressions.md`](throw-expressions.md)).
