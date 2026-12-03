# `Experimental.Durable` runtime

- **Plugin:** `durable`
- **Feature:** `Experimental.Durable` runtime
- **Lowered via:** standard library pack
- **Status:** Active
- **Origin:** migrated from VIP-60

## Summary

**One sentence.** `Experimental.Durable` is the standard-library runtime pack that executes `task` and `workflow` declarations: it journals each step, replays runs after a crash, caches reusable results, and inspects, forks, or rewinds a run's history.

**One paragraph.** `Experimental.Durable` is a pure TypeScript / Effect library pack requiring zero compiler or language changes. It wraps the durable execution engine (modeled on the eight `@smthrs/*` packages: `engine`, `engine-store`, `journal`, `run-store`, `step-cache`, `time-travel`, `keys`, and `canonical`) behind one namespace. A program chooses a persistence backend by providing one layer: `Durable.memory` for tests, or `Durable.sqlite` / `Durable.postgres` for persistent servers. Everything else is a function over run ids and journal positions. Three concerns stay strictly separate: a run's live execution state, its append-only committed history, and its evictable step cache.

```text
 workflow Triage ──► Durable ──► journal      append-only events, one order per run
                        │   ──► run store    one row per run: status, owner, heartbeat
                        │   ──► step cache   results by content key, shared across runs
                        ▼
                  time travel:   replay(at)  read the past       changes nothing
                                 fork(at)    branch a new run    reuses steps before `at`
                                 rewind(at)  truncate the run    undoes compensable steps
```

## Specification

```ts
export effect function main() {
  provide Layer.provideMerge(Triage.layer, Experimental.Durable.sqlite({ filename: ".vibe/runs.db" })) {
    return try Triage("smithersai/vibelang")     // kill the process mid-run; the next start resumes the same run
  }
}
```

```ts
export effect function forkAt(run: string, seq: number) {
  const events = try Stream.runCollect(Stream.map(Experimental.Durable.history(run), (entry) => entry.eventType))
  const copy = try Experimental.Durable.fork({ run, seq })
  return { events, copy }
}
```

*(Note: `fork` is a reserved keyword in Effect code (`EK1702`), so bindings use names such as `copy` rather than `const fork = …`.)*

### Module

`Experimental.Durable` is in scope with no import under [platform standard library](../effect/platform-stdlib.md) conventions (`vibelang-runtime/experimental/Durable`). The timers, signals, and waiting-state helpers from [durable waits](durable-waits.md) live in the same namespace.

**Engines.** Each layer supplies the engine required by a workflow's layer. None is installed by default: invoking a workflow without providing an engine is a missing-requirement type error.

| Layer | Store | Underlying model |
| --- | --- | --- |
| `Durable.memory` | In-process, discarded on exit (real engine, not a mock) | `FlowEngine.layerMemory` |
| `Durable.sqlite({ filename, workspace?, owner? })` | Single SQLite file | `NodeRuntime.layerHost` / `BunRuntime.layerHost` |
| `Durable.postgres({ url, owner? })` | PostgreSQL | Same runtime over `@effect/sql-pg` |

**Runs.** Repeat calls with equal inputs join the existing run under [durable values](durable-values.md) identity; [`Experimental.Trigger`](std-triggers.md) and `W.start` explicitly start new runs.

| Call | Meaning | Underlying model |
| --- | --- | --- |
| `Durable.run(W, id)` | Construct a `Run<A, E>` handle for a stored run | `W.poll`, `W.execute`, `W.interrupt`, `W.resume` |
| `Durable.runs({ status?, workflow? })` | Stream of run summary rows | `RunStore` |
| `Durable.plan(W, ...args)` | Static plan `W` would run for these arguments: nodes, edges, keys, digest, task tiers and capabilities | `Graph.build(flow, payload, { callbackIdentity: "stable" })`, `Graph.drafts`, `Plan.compile` |
| `Durable.diff(planA, planB)` | Added, removed, and re-keyed plan nodes | `PlanDiff` |

**History and time travel.** A journal position is `{ run, seq }`: a run id and a sequence number in its journal.

| Call | Meaning | Underlying model |
| --- | --- | --- |
| `Durable.history(run)` | Stream of `{ seq, eventType, payload }` journal entries | `Journal.entries` (paged) |
| `Durable.replay(at, { initial, reduce })` | Fold the journal up to `at`; executes no tasks and needs only journal + cache | `ReadOnlyTimeTravel.replay` |
| `Durable.fork(at)` | Branch a new run reusing every completed step before `at` | `TimeTravel.fork` |
| `Durable.rewind(at)` | Truncate the run back to `at`, undoing compensable steps | `TimeTravel.rewind` |

`fork` and `rewind` fail with `Durable.TimeTravelError`, whose `code` is a closed list of twelve values: `busy`, `live_parent`, `live_child`, `not_found`, `invalid`, `already_crossed`, `rate_limited`, `compensation_failed`, `irreversible`, `fence_lost`, `limit_exceeded`, `unknown`. Rewinding across an `irreversible` step is always refused (`irreversible`).

**Cache.** A task opts in via `static readonly cache = { ttlMs?, scope? }` (`Action.withCache`), where `scope` is `"run"`, `"flow"`, or `"shared"`. `Durable.remoteCache({ url })` adds a shared tier speaking the action-cache half of Bazel's Remote Execution cache protocol (`RemoteCacheStore`). Cache entries may expire or be evicted at any time; a run's committed result never depends on cache retention.

**Retention.** `Durable.sweep({ olderThan })` deletes expired run history and unreferenced artifacts. Nothing is deleted automatically unless scheduled by the program.

### Runtime guarantees

1. **A finished step never runs twice in one run.** Each step opens a journal row before executing and settles it afterward; restarts read the committed record.
2. **An unfinished step may run again.** A crash after an external side effect and before recording repeats the handler. Delivery is at-least-once, so `irreversible` tasks carry an `idempotencyKey` for downstream deduplication.
3. **One owner per run.** Every durable write is fenced against the active run owner. A stale process resuming after losing ownership fails with `fence_lost`.
4. **Atomic step commits.** A step's journal event and state update commit in a single transaction, preventing partial history.
5. **Cross-run reuse is opt-in.** Sharing cached results across runs requires an `idempotencyKey`, an `implementationVersion`, and a hard file boundary. Memoized model answers are never promoted to the shared cache.
6. **Plan changes are refused, not silently rerun.** Resuming a run whose rebuilt plan differs from the recorded plan fails with `plan_changed` instead of masking divergence under a new key.
7. **Credentials never enter the journal.** Payloads are scrubbed prior to encoding (`flows/journal/README.md`).
8. **Canonical identity and injected serialization.** Follows [durable values](durable-values.md): canonical JSON + SHA-256 for identity, and injected `RpcSerialization` for stored bytes.

### Engine alignment notes

- Identity sorting (`sortCollections`, sorted derived ids, unified payload identity) is integrated in `@smthrs/flows`; migrating stored results from fixed `Schema.toCodecJson` to `RpcSerialization.codecFor` completes [durable values](durable-values.md) storage injection.
- Package peer dependencies must align with the pinned Effect version ([Effect version pinning](../effect/effect-version.md)).

### Host requirements

| Requirement | Purpose |
| --- | --- |
| SQL client | SQLite or PostgreSQL; browser hosts use SQLite over OPFS in a worker, and Cloudflare Workers use one Durable Object per run |
| Effect `Crypto` digest | Keys and plan digests |
| `jj` 0.39.0+ on `PATH` | Required **only** for `fork`, `compensable` tasks, and `rewind` crossing a compensable task (workspace restoration). `replay`, `sealed`, and `irreversible` tasks do not require `jj`. Hosts build without it, and attempting a `jj` operation without it fails with `not_installed`. |

Cross-host support details are tracked in [consistent platform code](../tooling/consistent-platform-code.md).

## Comparison

Equivalent `forkAt` function in hand-written `@smthrs/time-travel` TypeScript:

```ts
import { Engine } from "@smthrs/flows"
import { TimeTravel } from "@smthrs/time-travel"
import { Effect } from "effect"

export const forkAt = (runId: string, seq: number) =>
  Effect.gen(function*() {
    const timeTravel = yield* TimeTravel
    const position = { runId, frame: { lineageId: Engine.FlowEngine.Lineage.root(runId), seq } }
    const events = yield* timeTravel.inspect<ReadonlyArray<string>>(position, {
      initial: [],
      reduce: (seen, entry) => [...seen, entry.eventType]
    })
    const fork = yield* timeTravel.fork(position)
    return { events, fork }
  })
```

| Program | Tokens (`o200k_base`) | Lines |
| --- | --- | --- |
| `Experimental.Durable` | 62 | 5 |
| Hand-written `@smthrs/time-travel` | 153 | 15 |

## Design principles

- **Zero compiler coupling.** Pure library pack exposing Effects, Layers, and Streams; requires no compiler changes.
- **Coexistence with Effect's `WorkflowEngine`.** Effect's `WorkflowEngine` stays in scope untouched; `Experimental.Durable` targets the static-plan, step-cache, and time-travel engine aligned with [durable values](durable-values.md).
- **Swappable storage seam.** Backends swap cleanly by providing another layer above `FlowEngine.Encoded`.
- **No silent ephemeral fallback.** Omitting an engine layer is a compile-time missing-requirement error rather than silently falling back to in-memory storage.

## Alternatives considered

- **Using Effect's `WorkflowEngine` / `ClusterWorkflowEngine` directly.** Lacks static plan inspection, step caching, time travel, and the canonical identity pipeline of [durable values](durable-values.md).
- **Exposing the eight underlying engine packages separately.** Users operate on runs, so organizing the API around runs avoids forcing callers to assemble `Journal`, `RunStore`, `CacheStore`, and `TimeTravel` manually.
- **Defaulting to an in-memory engine.** Risks silently discarding durable runs in production.
- **CLI-only time travel.** Programs that self-repair or branch runs programmatically need `replay`, `fork`, and `rewind` as callable Effects.

## Open questions

1. **Public journal event schema.** `Durable.history` yields versioned raw entries; clarifying which step and wait event types form the stable public contract.
2. **Schema evolution under parked runs.** Resuming a run recorded under an older schema currently fails with `payload_changed`. Allowing backwards-compatible evolution (such as adding optional fields) is deferred past v1.

## Related specifications

- [Durable values](durable-values.md): canonical hashing and injected `RpcSerialization`.
- [`task` and `workflow` declarations](tasks-and-workflows.md): surface declarations executed by this runtime.
- [Durable waits](durable-waits.md): timers, signals, human tasks, and `Durable.waiting` / `Durable.race`.
- [Capabilities](capabilities.md): guarded host services and journaled grants.
- [`Experimental.Trigger` and `Experimental.WorkQueue`](std-triggers.md): scheduled runs, webhooks, and worker queues.
