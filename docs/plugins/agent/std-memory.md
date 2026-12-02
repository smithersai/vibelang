# `Experimental.Memory`

- **Plugin:** `agent`
- **Feature:** `Experimental.Memory`
- **Lowered via:** standard library pack
- **Status:** Active
- **Origin:** migrated from VIP-66

## Summary

**One sentence.** `Experimental.Memory` persists cross-run knowledge as scoped facts, append-only notes, and message threads in a database, and recalls ranked entries by query within a strict byte budget.

**One paragraph.** `Experimental.Memory` is a pure TypeScript / Effect standard-library pack requiring zero compiler or language changes. While a durable journal records what one run did, memory persists what subsequent runs should know. Modeled on `@smthrs/memory`, it stores facts, notes, and threads in SQLite or PostgreSQL, isolates access by namespace, and plugs in replaceable recall strategies (keyword, full-text search, or semantic embeddings). Programs call `Memory.remember` and `Memory.recall` directly, models receive a namespace-bound `Memory.tools(namespace)` `Toolkit`, and tests swap in an in-memory store with `provide Experimental.Memory.test`.

```text
 run 1:  Memory.remember({ bank: "global-notes", key: "release", text: "cut 0.1.0" })
                                   │
                              ┌────▼─────┐   facts      one row per bank and key
                              │  Memory  │   notes      append-only, corrected by supersession
                              │  store   │   threads    messages, appended once by id
                              └────┬─────┘
 run 2:  Memory.recall({ banks: ["global-notes"], query: "release" })
                                   └─► ranked rows, cut to a byte budget, ready for a prompt
```

## Specification

```ts
export effect function notes() {
  provide Experimental.Memory.test {
    try Experimental.Memory.remember({ bank: "global-notes", key: "release", text: "cut 0.1.0" })
    return try Experimental.Memory.recall({ banks: ["global-notes"], query: "release" })
  }
}
```

### Module

`Experimental.Memory` is in scope with no import under [platform standard library](../effect/platform-stdlib.md) conventions (`vibelang-runtime/experimental/Memory`).

| Call | Meaning | Underlying model |
| --- | --- | --- |
| `Memory.remember({ bank, key, text })` | Write or update a fact | `Flows.runRemember` |
| `Memory.recall({ banks, query, maxBytes? })` | Return ranked rows `{ bank, key, text, score, updatedAtMs }` within byte budget | `Flows.runRecall`, `Recall` |
| `Memory.note(bank, text, { supersedes? })` | Append an immutable note; superseded notes drop out of recall | `MemoryStore` notes |
| `Memory.thread(id)` | Returns `{ append(message), history({ limit }) }` for one conversation | `MemoryStore` threads & messages |
| `Memory.scoped(namespace)(effect)` | Restrict all reads and writes inside `effect` to one namespace | `Flows.runRecallFor`, `Flows.runRememberFor` |
| `Memory.tools(namespace)` | Return an Effect `Toolkit` (`remember`, `recall`) permanently bound to `namespace` | `Flows.handlersFor` |
| `Memory.sweep({ ttl, keep })` | Finite Effect that deletes expired rows and trims history when scheduled by the program | `Maintenance` |

Stores and recall layers:

| Layer / Option | Meaning | Underlying model |
| --- | --- | --- |
| `Memory.test` | Fresh in-memory database with keyword recall | `TestMemory.layer`, `RecallKeyword.layer` |
| `Memory.sqlite({ filename, recall? })` | SQLite-backed memory store | `MemoryStore.layer` |
| `Memory.postgres({ url, recall? })` | PostgreSQL-backed memory store | `MemoryStore.layer` (PostgreSQL driver) |
| `recall: "keyword"` | Keyword matching; requires nothing beyond the store (default) | `RecallKeyword` |
| `recall: "fts"` | Database full-text search | `RecallFts` |
| `recall: "semantic"` | In-process embedding similarity search; requires `EmbeddingModel` | `RecallSemantic`, `Embedding` |

### Rules

1. **Four bank namespace kinds.** A bank is a string namespace belonging to one of four kinds: `flow`, `agent`, `user`, or `global`. `Memory.scoped` binds one namespace; any read or write targeting another namespace fails with `invalid_namespace` prior to I/O.
2. **Model memory is always namespace-bound.** `Memory.tools(namespace)` requires an explicit namespace argument; no toolkit exposes every bank globally.
3. **Strict recall byte budget.** Because recalled rows feed into prompts, recall output is always bounded to `maxBytes`.
4. **Idempotent thread writes.** Appending an identical message id and payload is a no-op; reusing the same id with different content fails with `idempotency_conflict`.
5. **Immutable notes.** Notes are never mutated in place; corrections append a new note referencing `supersedes`.
6. **Recalled text is untrusted data.** Memory entries grant no capabilities, and facts written by a model are assertions rather than instructions.
7. **Unified error type.** Failures use `Memory.MemoryError` with a stable `code` and optional field path.
8. **Explicit deletion only.** Nothing is purged automatically; programs invoke `Memory.sweep` explicitly. Sweeping deletes memory rows only and does not retroactively erase copies captured inside historical durable step journals.
9. **Capability enforcement.** Reads require `memory:read` and writes require `memory:write`. Under [capabilities](../durable/capabilities.md), `memory:write` is classified as `irreversible`.
10. **Durable recall inside tasks.** Inside a `task`, `Memory.recall` is recorded as a durable step so replay observes the exact rows recalled during the original execution, even if newer writes occur later.

### Host requirements

Requires a SQL database (`SQLite` or `PostgreSQL`). `recall: "semantic"` additionally requires Effect's `EmbeddingModel` in context (supplied by `Experimental.Model.embed` in [`Experimental.Model`](std-model.md)). Browser or Worker hosts require persistent storage or a remote backend; ephemeral volatile storage is explicitly named `Memory.test`.

## Comparison

Equivalent `notes` function in hand-written `@smthrs/memory` TypeScript:

```ts
import * as Flows from "@smthrs/memory/Flows"
import * as RecallKeyword from "@smthrs/memory/RecallKeyword"
import * as TestMemory from "@smthrs/memory/test/TestMemory"
import { Effect, Layer } from "effect"

const memory = Layer.provideMerge(RecallKeyword.layer, TestMemory.layer)

export const program = Effect.gen(function*() {
  yield* Flows.runRemember({ bank: "global-notes", key: "release", text: "cut 0.1.0" })
  return yield* Flows.runRecall({ banks: ["global-notes"], query: "release" })
}).pipe(Effect.provide(memory))
```

| Program | Tokens (`o200k_base`) | Lines |
| --- | --- | --- |
| `Experimental.Memory` | 67 | 6 |
| Hand-written `@smthrs/memory` | 145 | 11 |

## Design principles

- **Zero compiler changes.** Plain functions over typed records and Effect layers.
- **Effect service layering.** Storage and recall strategies are swappable Effect services; `EmbeddingModel` reuses Effect's built-in service tag. Unlike Effect's `KeyValueStore` or `Persistence`, `Experimental.Memory` adds query ranking, namespace scoping, and prompt byte budgets.
- **Extensible recall.** Custom vector databases plug in by providing a single recall layer.

## Alternatives considered

- **Using `KeyValueStore` directly.** Provides key lookup without query ranking, namespace scoping, or byte budgeting.
- **Folding memory into `Experimental.Durable`.** Journals are append-only per-run execution logs; memory holds mutable, sweepable cross-run knowledge.
- **A `remember` keyword or durable variable syntax.** Hides database writes behind variable assignment.
- **Reading live memory during task replay.** Breaks deterministic replay when later runs update facts.
- **Tying directly to a vector database SDK.** Drops keyword fallback, prompt byte budgets, and zero-dependency `Memory.test` layers.

## Open questions

1. **Opening context integration.** Passing `memory: banks` to [`Experimental.Agent`](std-agent.md)'s `Agent.run` to shortlist and select opening prompt context (`Opening`, `Source`, `SnapshotRecorder`).
2. **Namespace kinds.** Preserving all four kinds (`flow`, `agent`, `user`, `global`) for wire/table compatibility across stores.
3. **Erasure across journals.** `Memory.sweep` deletes rows in the memory store; scrubbing historical copies from durable step journals remains governed by [`Experimental.Durable`](../durable/std-durable.md)'s retention policy.

## Related specifications

- [`Experimental.Durable`](../durable/std-durable.md): shared SQL store and recorded recall steps inside tasks.
- [`Experimental.Model`](std-model.md): `EmbeddingModel` provider for semantic recall.
- [Capabilities](../durable/capabilities.md): `memory:read` and `memory:write` permissions and tier classification.
- [`Experimental.Agent`](std-agent.md): supplying `Memory.tools(namespace)` to agents.


## Carried over from VIP-66 (main, through 2026-12-08)

Status in VIP-66 as last updated on main:

> **Status:** accepted by Will, 2026-11-23 — **standard library only (no compiler or language changes)**. Will: "58 I accept. I accept every other language proposal but ones that don't require a change to the language and are purely library functions that don't require compiler changes at all should be marked as such". Implemented in the runtime as `Experimental.Memory`, 2026-11-30, including `Memory.sqlite`, `Memory.postgres`, and `"keyword"`, `"fts"` and `"semantic"` recall. `Memory.layerSql` and `Memory.layerStore` also run it over any Effect `SqlClient` or a host's own store. `Memory.postgres` and PostgreSQL full-text recall have a test in `packages/runtime/tests/experimental-memory-layers.test.ts` that runs only when `VIBELANG_TEST_POSTGRES_URL` names a server; without it that test is skipped.
