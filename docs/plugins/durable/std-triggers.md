# `Experimental.Trigger` and `Experimental.WorkQueue`

- **Plugin:** `durable`
- **Feature:** `Experimental.Trigger` and `Experimental.WorkQueue`
- **Lowered via:** standard library pack
- **Status:** Active
- **Origin:** migrated from VIP-61

## Summary

**One sentence.** `Experimental.Trigger` starts a workflow on a durable schedule or from a verified webhook, and `Experimental.WorkQueue` dispatches work from a workflow to a pool of workers and parks until a worker answers.

**One paragraph.** `Experimental.Trigger` and `Experimental.WorkQueue` are pure TypeScript / Effect standard-library modules requiring zero compiler or language changes. Modeled on `@smthrs/triggers` and `@smthrs/flow`'s `DurableQueue`, `Trigger` persists cron schedules as durable rows with explicit overlap and catch-up policies and types each trigger's `input` as the target workflow's parameter tuple. Cron expressions are parsed using Effect's built-in `Cron` module and do not run until registered with a host scheduler via `Trigger.layer`. `WorkQueue` persists request payloads and worker exits so workflows can offload slow work safely across restarts.

```text
 "0 3 * * *" ──► Trigger ──► claim the occurrence ──► start Report("#ops")      one run per occurrence, across hosts
                    │ last run still going?  overlap: skip | buffer-one | supersede
                    │ host was down?         catchUp: none | one | all

 workflow ──► WorkQueue.process(Renders, job) ── park ──► worker pool ──► result recorded ──► workflow resumes
```

## Specification

```ts
workflow Report {
  effect call(channel: string) { return try Post(channel, try Summarize()) }
}

export const nightly = Experimental.Trigger.cron(Report, {
  id: "nightly-report",
  cron: "0 3 * * *",
  timezone: "UTC",
  input: ["#ops"],
  overlap: "skip",
  catchUp: "one"
})

export effect function main() {
  provide Experimental.Trigger.layer([nightly]) {
    try never
  }
}
```

### `Experimental.Trigger`

In scope with no import under [platform standard library](../effect/platform-stdlib.md) conventions (`vibelang-runtime/experimental/Trigger`).

| Call | Meaning | Underlying model |
| --- | --- | --- |
| `Trigger.cron(W, options)` | Declare a typed schedule for workflow `W`; fails with `TriggerError` on an invalid expression | `Trigger.make` |
| `Trigger.layer(triggers)` | Register triggers and run the scheduler for the lifetime of the scope | `SqlTriggerStore`, `Scheduler` |
| `Trigger.webhook(W, { path, verify, input })` | Verified HTTP endpoint that starts `W` or delivers a signal | `Channel`, `Webhook` |
| `Trigger.fires(id)` | Read the fire ledger for a trigger | `DispatchReader` |

Options for `Trigger.cron`:

| Option | Values | Default |
| --- | --- | --- |
| `id` | Stable trigger identifier | Required |
| `cron` | Five-field cron expression (unsatisfiable calendar expressions are rejected) | Required |
| `timezone` | IANA timezone name | `"UTC"` |
| `input` | `W`'s parameter tuple | Required |
| `overlap` | `"skip"`, `"buffer-one"`, or `"supersede"` | `"skip"` |
| `catchUp` | `"none"`, `"one"`, or `"all"`, bounded by `maxCatchUp` | `"none"` (`maxCatchUp: 0`) |
| `enabled` | `boolean` | `true` |

Rules:

1. **A trigger is a durable row.** Multiple hosts sharing a database claim scheduled occurrences via leases.
2. **One occurrence starts one run.** Dispatch is at-least-once: lease recovery may re-attempt dispatching an occurrence. The scheduler attaches a deterministic idempotency key per occurrence so the engine deduplicates retries and joins the run already started (`agent/triggers/README.md`).
3. **Distinct occurrences create distinct runs, even with equal input.** Unlike direct `try Report("#ops")` calls (which join the first run under [durable values](durable-values.md)), each trigger occurrence keys on `(triggerId, scheduledInstant)`, so tonight's run is distinct from last night's. (Directly starting a second run with equal input uses `W.start`.)
4. **A trigger grants no authority.** A scheduled run inherits only the authority configured on the host; a verified webhook selects a workflow and cannot widen its capability ceiling.
5. **`verify` receives raw request bytes** prior to JSON or body parsing.
6. **Catch-up is strictly bounded.** A host returning after extended downtime launches at most `maxCatchUp` missed occurrences.

### `Experimental.WorkQueue`

Ports `DurableQueue` from `@smthrs/flow` while leaving Effect's `Queue` and `DurableQueue` names untouched.

```ts
schema RenderJob { page: string }

export const Renders = Experimental.WorkQueue.make("Renders", { payload: RenderJob, success: Schema.String, key: (job) => job.page })

export const RendersWorker = Experimental.WorkQueue.worker(Renders, effect (job) => `<html>${job.page}</html>`, { concurrency: 4 })

export effect function render() {
  return try Experimental.WorkQueue.process(Renders, { page: "home" })
}
```

| Call | Meaning | Underlying model |
| --- | --- | --- |
| `WorkQueue.make(name, { payload, success?, error?, key })` | Declare a typed durable work queue | `DurableQueue.make` |
| `WorkQueue.process(queue, payload)` | Enqueue payload, park the workflow, and resume with the worker's result | `DurableQueue.process` |
| `WorkQueue.worker(queue, handler, { concurrency })` | Layer running `handler` for queued items | `DurableQueue.worker` |

Rules:

1. **`key` is required.** It scopes an occurrence counter so replaying the same offer derives the exact same queue item.
2. **No dropped items.** Any delivery that fails to start is redelivered.
3. **At-least-once handler execution.** Until the worker's exit is recorded, a crash re-runs the handler; handlers must keep side effects idempotent.
4. **Waiting annotation.** A workflow parked on `WorkQueue.process` reports waiting reason `event`, matching signals ([durable waits](durable-waits.md)).
5. **Request/reply semantics, not a broker.** `WorkQueue` does not guarantee cross-host ordering or batch acknowledgements.

### Runtime adapter and host requirements

- The scheduler keeps the underlying `Runner` port and supplies a default adapter targeting [`Experimental.Durable`](std-durable.md) (decoupled from product-specific control planes).
- Hosts require a SQL store (shared with [`Experimental.Durable`](std-durable.md)), a clock, and an HTTP server for webhooks. Running a scheduler requires a persistent process or scheduled host wakeup (not an ephemeral browser tab; see [consistent platform code](../tooling/consistent-platform-code.md)).

## Comparison

Equivalent cron trigger in hand-written `@smthrs/triggers` TypeScript:

```ts
import * as Trigger from "@smthrs/triggers/Trigger"

export const nightly = Trigger.make({
  id: "nightly-report",
  flowId: "reports/nightly",
  input: { channel: "#ops" },
  cron: "0 3 * * *",
  timezone: "UTC",
  overlap: "skip",
  catchUp: "one",
  maxCatchUp: 1,
  enabled: true
})
```

| Program | `Experimental.Trigger` / `WorkQueue` | Hand-written `@smthrs/*` |
| --- | --- | --- |
| Cron trigger (including target workflow signature) | 76 tokens, 12 lines | 92 tokens, 13 lines |
| Work queue, worker, and `process` call | 98 tokens, 9 lines | 119 tokens, 13 lines |

Beyond token savings (`o200k_base`), `Trigger.cron(Report, …)` binds directly to the declared workflow so mismatched `input` tuples are caught at type-check time rather than relying on an untyped `flowId` string and raw JSON.

## Design principles

- **Pure library pack.** Plain functions over typed records; zero syntax changes.
- **Built on Effect `Cron`.** Uses Effect's `Cron` parser while adding durable lease claiming, overlap handling, bounded catch-up, and a fire ledger that `ClusterCron` does not provide.
- **Extensible.** Additional trigger sources are ordinary functions that start workflows or deliver signals.

## Alternatives considered

- **A `static readonly cron` member on `workflow`.** A single workflow often has multiple schedules with different inputs; scheduling is a deployment concern rather than a workflow definition property.
- **Effect's `ClusterCron`.** Requires a cluster singleton and does not specify overlap policies, catch-up bounds, or a fire ledger.
- **Modeling a queue as a `task` with a concurrency setting.** Obscures cross-process dispatch and worker redelivery semantics.

## Open questions

1. **Remote workflows not imported locally.** Supporting string targets such as `Trigger.cron("reports#Nightly", { input })` with `input: unknown` validated against the workflow's schema at registration time.
2. **Webhook verification presets.** Provider-specific signature verifiers (GitHub, Stripe) remain user-space integrations rather than built-in stdlib dependencies.
3. **Schedule changes.** When a trigger's cron expression changes, whether missed occurrences from the previous expression are dropped and recorded in the fire ledger.

## Related specifications

- [`task` and `workflow` declarations](tasks-and-workflows.md): target workflows started by triggers.
- [`Experimental.Durable`](std-durable.md): backing SQL store and durable engine.
- [Durable waits](durable-waits.md): webhooks delivering typed signals to parked runs.


## Carried over from VIP-61 (main, through 2026-12-08)

Status in VIP-61 as last updated on main:

> **Status:** accepted by Will, 2026-11-23 — **standard library only (no compiler or language changes)**. Will: "58 I accept. I accept every other language proposal but ones that don't require a change to the language and are purely library functions that don't require compiler changes at all should be marked as such". Implemented in the runtime as `Experimental.Trigger` and `Experimental.WorkQueue`. The [coverage table](../archived/2026-11-30-stdlib-coverage.md), checked by a test, maps each name this VIP specifies to its export and a test that uses it, as of 2026-11-30. `WorkQueue.process` runs inside a workflow run, and `Trigger.layer` also needs `Trigger.memory` or `Trigger.layerSql` and a durable engine.
