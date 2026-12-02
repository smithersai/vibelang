# Durable waits (timers, signals, and human answers)

- **Plugin:** `durable`
- **Feature:** Durable waits (timers, signals, and human answers)
- **Lowered via:** contentMapper (`Experimental.Durable`)
- **Status:** Active
- **Origin:** migrated from VIP-56

## Summary

**One sentence.** Inside a `workflow`, a durable wait parks the run instead of holding a fiber, and the `durable` plugin lowers three library forms into plan nodes: `Experimental.Durable.sleep` / `until` for time, a signal's `wait()` for a typed external value, and `Experimental.Human` for a person.

**One paragraph.** A workflow waiting a week for an approval must not keep a process alive for a week. The durable engine records the wait in the journal and releases the run; a timer, token, or human answer wakes it later on any machine. This specification adds no new syntax keywords. Instead, the `durable` language plugin recognizes wait calls by resolved declaration binding (`checkFile` + `queryType`), lowers them via `contentMapper` / `transformEmit` into durable plan nodes inside [`workflow` bodies](tasks-and-workflows.md), and rejects in-memory fiber waits (`sleep`, `timeout`) inside workflows where they would hold a process and vanish on restart.

```text
 Release("build-42")
   │
   ├─ Human.confirm("ship", …)   park: approval   no process held   ◄── Human.answer(Release, run, "ship", true)
   ├─ Durable.sleep("1 minute")  park: timer      wake time is in the journal
   └─ Deploy("build-42")         runs once
```

## Specification

```ts
task Deploy {
  static readonly tier = "irreversible"
  static readonly idempotencyKey = (build: string) => `deploy:${build}`
  effect call(build: string): string
}

export workflow Release {
  effect call(build: string) {
    const approved = try Experimental.Human.confirm("ship", `Ship ${build}?`, { timeout: "6 hours" })
    if (!approved) return "held"
    try Experimental.Durable.sleep("1 minute")
    return try Deploy(build)
  }
}

export effect function approve(run: string) {
  try Experimental.Human.answer(Release, run, "ship", true)
}
```

A signal carries a typed value into a run. Both ends import the same value (signals are library values recognized by the plugin; there is no `signal` keyword):

```ts
schema Paid { amount: number }
export const paid = Experimental.Durable.signal("paid", Paid)

export workflow Checkout {
  effect call(order: string) {
    const payment = try.race [paid.wait(), Experimental.Durable.sleep("1 day")]
    return payment ? try Ship(order, payment.amount) : try Cancel(order)
  }
}

export effect function onWebhook(run: string, amount: number) {
  try paid.send(Checkout, run, { amount })
}
```

### Signals

- `Experimental.Durable.signal(name, schema)` declares a typed wait point. The schema is a durable boundary ([durable values](durable-values.md)): its identity comes from canonical JSON, and its stored and transmitted bytes come from the injected `RpcSerialization` (defaulting to `RpcSerialization.layerJson`). Encoding produces the schema's encoded value (for example, a `Date` encoded as an ISO string and decoded back to a `Date`), and the serializer turns that encoded value into bytes.
- `name` is local to a run. A wait address consists of the workflow, the run id, and the signal name, so two workflows may both use `"paid"`.
- `try paid.wait()` in a workflow body waits for the value. An optional wait-point name may be passed as the last argument on both ends: `try paid.wait("second")` and `try paid.send(W, run, value, "second")`.
- `try paid.send(W, run, value)` in Effect code delivers a value to run `run` of declared workflow `W`. `try handle.send(paid, value)` delivers through a `Run` handle. Declared-workflow targets are supported uniformly across `send`, `answer`, `run`, `spawn`, and `start`.
- **The first delivery wins.** Later deliveries do not replace it (`flow/docs/guides/wait-for-an-external-signal.md`).
- **Early deliveries are retained.** A delivery arriving before the run reaches the wait is kept and returned when the run reaches it. The target run must exist: calling `send` for an unknown run is a defect.
- **Delivery wakes the run.** Both `send` and `Human.answer` resume the run after recording, so an engine restarted after a crash wakes it.
- **An address is not a credential.** Anyone who knows the workflow and run id can construct the address, so endpoints calling `send` must authorize callers first.
- A parked run decodes with the schema it parked under. Changing a signal's schema requires changing its name.

### Timers and deadlines

| Call | Meaning | Engine lowering |
| --- | --- | --- |
| `try Experimental.Durable.sleep("7 days")` | Park for a duration | `Sleep.action.call({ millis })` / `DurableClock` |
| `try Experimental.Durable.until(date)` | Park until an instant (`Date` or epoch ms) | `Sleep.action.call({ until })` / `DurableClock` |
| `static readonly deadline = "1 hour"` on a workflow | Bound the whole run across restarts (`DeadlineExceeded` on expiry) | `Flow.make` `deadline` |
| `try.race [Step(), Experimental.Durable.sleep("30 seconds")]` | Bound one step; winner is recorded | `Node.race` / `Experimental.Durable.race` |

- A timer records its absolute wake time before parking, so restarts do not reset the delay.
- A deadline or wake time that has already passed settles the node immediately.
- Two sleeps of the same length are distinct waits.
- Both `Experimental.Durable.sleep` and `Experimental.Durable.until` accept `{ name }`. A named timer's identity is independent of which concurrent branch reaches it first; an unnamed timer is numbered in the order the run reaches it.
- `Experimental.Durable.until` accepts a `Date` or epoch milliseconds. A wake time that is not a valid instant (such as `NaN`) dies with `Experimental.Durable.TimerInvalid`.

### `Experimental.Human`

| Call | Person supplies | Result type |
| --- | --- | --- |
| `Human.confirm(name, prompt, options?)` | Yes or no | `boolean` |
| `Human.ask(name, prompt, options?)` | Prose | `string` |
| `Human.select(name, prompt, choices, options?)` | One of `choices` | Union of `choices` |
| `Human.json(name, prompt, Schema, options?)` | A value matching `Schema` | `Schema`'s decoded type |

- `options` is `{ timeout?, maxAttempts? }`. `maxAttempts` defaults to `10` (`HumanTask.defaultMaxAttempts`).
- A refused/invalid answer is recorded and the run parks on the next attempt. Refusing an invalid answer is an answer, not a transport failure.
- Failures use `Human.Failed`, carrying `{ code, question, attempts, rejections, message }`, where `code` is `"request_invalid"`, `"rejected"`, or `"timeout"`, and `question` holds the call's first argument (`name`).
- `Human.answer(W, run, name, value)` records an answer by reading the current attempt from the run's open waiting row, then wakes the run. It records the value as-is and lets the run validate it.
- `Human.answer` fails with `Human.AnswerInvalid`, whose `code` is `"answer_invalid"` (value is not JSON or exceeds 256 KiB) or `"answer_not_open"` (the run is not parked on that question).
- `Human.answer` is crash-retryable: re-sending an equal answer already in the journal does not record it twice and still wakes the run.
- `Human.validate(value, request)` validates an answer before sending, taking `{ kind, choices?, schema? }` where `schema` is the question's Effect Schema.
- `Human.json` takes one Effect Schema and derives the display JSON Schema from it automatically (eliminating schema-mismatch defects); the derived JSON Schema is published for UI display and performs no runtime validation itself.
- A question's deadline is journaled once when first asked. An answer already recorded wins over a deadline that elapsed while the run was down.
- **An answer approves only the workflow's question.** It grants no file, network, or process permission; permission prompts belong to [capabilities](capabilities.md).

### Waiting state and durable races

| Wait | Waiting reason | Wakes on |
| --- | --- | --- |
| `Durable.sleep`, `Durable.until` | `timer`, with `wakeAt` | The clock |
| Signal `wait()` | `event`, with the token | `send` |
| `Human.*` | `approval`, with the attempt's token | `Human.answer` |

These reasons correspond to `WaitingAnnotation` (`flow/docs/concepts/suspension-and-replay.md`). Each wait is recorded as one step whose start carries its waiting reason.

- `Experimental.Durable.waiting(run)` reads a run's open waits from its journal as `{ reason, name, seq, since, wakeAt?, token?, attempt?, request? }`. `Human.answer` reads the current `attempt` from this waiting row.
- `try.race` (and `try.any`) in a workflow body lowers to `Experimental.Durable.race({ name, success, error?, effects })` / `Experimental.Durable.raceSteps`, built on Effect's `DurableDeferred.raceAll` with its own scope. The winner is journaled under `name`, and task calls and unnamed timers inside the race are numbered within that scope.
- Placing a task call or an unnamed timer directly inside Effect's low-level `DurableDeferred.raceAll` or `into` dies with `Experimental.Durable.UnstableStep`, because a recorded race skips its body on replay and subsequent unnamed step numbers would shift.

### Plugin lowering and runtime execution

The `durable` plugin recognizes wait calls by the declaration their callee resolves to (`checkFile` + `queryType`). Importing under an alias preserves recognition; a local function named `sleep` gains none.

When lowering to the `@smthrs/flow` plan API:

| In a workflow body | Lowered plan node |
| --- | --- |
| `try Experimental.Durable.sleep(d)` | `Sleep.action.call({ millis })` |
| `try paid.wait()` | `WaitFor.action.call({ name: "paid" })`, then `Node.map` with the schema's decoder |
| `try Experimental.Human.confirm(name, prompt, { timeout })` | `HumanTask.action.call({ name, kind: "confirm", prompt, timeoutMs })` |

| In Effect code | Lowered call |
| --- | --- |
| `paid.send(Checkout, run, v)` | `DurableDeferred.succeed(gate, { token, value })`, with `gate = WaitFor.deferred("paid")` and `token = DurableDeferred.tokenFromExecutionId(gate, { flow: Checkout, executionId: run })` |
| `Experimental.Human.answer(W, run, name, v)` | `HumanTask.answer({ token, value })`, with token built from `HumanTask.deferred(name, attempt)` |

**Runtime execution note.** Under the `Experimental.Durable` runtime pack ([`Experimental.Durable`](std-durable.md)), waits execute on Effect's `DurableClock` and `DurableDeferred` over `WorkflowEngine`, so waits require no extra system-action layers injected into `W.layer`. When targeting the `@smthrs/flow` reference engine directly, the plugin merges `Sleep.layer`, `WaitFor.layer`, and `HumanTask.layer` into `W.layer` for workflows that use them (because reference-engine system actions do not surface their layer requirements in caller types).

### Diagnostics

| Code | Slug | When | Message names |
| --- | --- | --- | --- |
| `EK5504` | `workflow-try` | `try sleep(…)`, `timeout(…)`, or another fiber wait in a workflow body | `Experimental.Durable.sleep`, or `try.race` with it |
| `EK5601` | `wait-outside-workflow` | A signal's `wait()`, a `Human` question, or `Durable.sleep` / `until` in Effect code outside a workflow body | `sleep`, or moving the wait into a workflow |

## Comparison

Equivalent `Release` workflow in hand-written `@smthrs/flow` TypeScript:

```ts
import { Action, DurableDeferred, Flow, HumanTask, Sleep } from "@smthrs/flow"
import { Node } from "@smthrs/plan"
import { Schema } from "effect"

export const Deploy = Action.make("release/Deploy", {
  payload: { build: Schema.String },
  success: Schema.String,
  tier: "irreversible",
  idempotencyKey: ({ build }) => `deploy:${build}`
})

export const Release = Flow.make("release/Release", {
  payload: { build: Schema.String },
  success: Schema.String,
  error: Schema.Union([HumanTask.HumanTaskFailed, Sleep.SleepRequestInvalid]),
  body: ({ build }) =>
    HumanTask.action.call({ name: "ship", kind: "confirm", prompt: `Ship ${build}?`, timeoutMs: 6 * 60 * 60 * 1000 }).pipe(
      Node.branch({
        if: (approved) => approved === true,
        then: () => Sleep.action.call({ millis: 60_000 }).pipe(Node.andThen(Deploy.call({ build }))),
        else: () => Node.succeed("held")
      })
    )
})

export const approve = (executionId: string, attempt: number) =>
  HumanTask.answer({
    token: DurableDeferred.tokenFromExecutionId(HumanTask.deferred("ship", attempt), { flow: Release, executionId }),
    value: true
  })
```

| Program | Tokens (`o200k_base`) | Lines |
| --- | --- | --- |
| `durable` plugin syntax (`Release`) | 133 | 18 |
| Hand-written `@smthrs/flow` | 299 | 30 |
| `durable` plugin syntax (`Checkout` signal) | 97 | 13 |

## Plugin architecture and design principles

- **Zero new syntax.** Wait points are plain library calls and exported values under `Experimental.Durable` and `Experimental.Human` (keeping `Experimental.*` names per [platform standard library](../effect/platform-stdlib.md)). The `durable` plugin extends its workflow lowering table with three binding-recognized rows.
- **One meaning per form.** `sleep` always means Effect's in-process `Effect.sleep`. Durable timers have distinct names (`Experimental.Durable.sleep`, `Experimental.Durable.until`), and workflows reject fiber waits with `EK5504`.
- **Clean separation from Effect's `DurableClock`/`DurableDeferred` naming.** User code writes `Experimental.Durable.*` and `Experimental.Human.*`, avoiding collision between Effect's and `@smthrs/flow`'s `DurableClock`/`DurableDeferred` modules.
- **No type-argument schema derivation.** Older `waitSignal<T>("name")` spellings are avoided because deriving runtime schemas from call-site type arguments has no TypeScript equivalent and leaves senders untyped.

## Alternatives considered

- **A `signal Paid { amount: number }` keyword.** Saves ~13 tokens per declaration, but a wait's address already scopes the name by workflow and run id, and a `signal` keyword collides with TC39's Signals proposal.
- **`waitSignal<T>("name")`.** Senders have no shared value to import, breaking end-to-end payload typing.
- **Overloading `sleep` to mean a durable timer inside workflows.** Gives one identifier two different runtime behaviors.
- **Modeling human approvals as raw signals with prompts.** `HumanTask` adds answer validation, multi-attempt re-asking, and rejection records.
- **Hiding approvals inside opaque tasks.** Removes suspension points from the inspectable static plan.

## Open questions

1. **Waits inside a task body.** Waits are currently allowed only in workflow bodies. Supporting waits inside task bodies is tied to nested task support in [`task` and `workflow` declarations](tasks-and-workflows.md).
2. **Authorization capabilities for answering.** Endpoints currently authorize callers before calling `Human.answer` or `send`. A future revision may add `human:answer:<name>` to the closed action list in [capabilities](capabilities.md).
3. **Notifications.** Out-of-band notifications (email/chat alerts that a run is parked) remain a product concern outside the runtime; a notification is never an approval.

## Related specifications

- [Durable values](durable-values.md): signal schema boundaries and serialization.
- [`task` and `workflow` declarations](tasks-and-workflows.md): workflow bodies, static plans, and `Run`.
- [`Experimental.Durable`](std-durable.md): engine and journal backing parked runs.
- [Capabilities](capabilities.md): permission prompts vs workflow human approvals.
