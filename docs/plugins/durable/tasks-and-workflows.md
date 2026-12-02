# `task` and `workflow` declarations

- **Plugin:** `durable`
- **Feature:** `task` and `workflow` declarations
- **Lowered via:** contentMapper (`Experimental.Durable`) + `checkFile`
- **Status:** Active
- **Origin:** migrated from VIP-55

## Summary

**One sentence.** A `task` is one recorded step and a `workflow` is a static plan over tasks, and the `durable` language plugin derives each declaration's schemas, durable-engine definition, and static plan from explicit `effect` code.

**One paragraph.** Building on [durable values](durable-values.md), this specification defines `task` and `workflow` declarations as a composable TypeScript language plugin lowered through the `tsgo` `contentMappers` pipeline (`directive`, `checkFile` + `queryType`, `transformEmit`). A `task` body is ordinary Effect code that the durable engine records and retries. A `workflow` body is restricted Effect code that the plugin lowers into a static plan before anything runs: every `try` names a durable step, and everything else is pure. The plugin emits `Action.make`, `Flow.make`, and `Node` combinators targeting `Experimental.Durable` (modeled on the `@smthrs/flow` and `@smthrs/plan` packages) and generates complete `Node.capture` records by static free-variable analysis, which a library alone cannot check at runtime. The runtime pack is [`Experimental.Durable`](std-durable.md) (enabled under `"vibe": { "experimental": ["builtins"] }` during alpha rollout until promoted).

```text
 source                          compile time                         run time
 ──────                          ────────────                         ────────
 task FetchIssues { call }  ──►  Action "triage#FetchIssues"  ─┐
 task LabelIssues { call }  ──►  Action "triage#LabelIssues"  ─┼─►  plan: nodes, edges, keys  ──►  engine journals each step
 workflow Triage  { call }  ──►  Flow   "triage#Triage"       ─┘    inspect it before it runs      a restart skips finished steps
```

## Specification

```ts
schema Issues = ReadonlyArray<{ number: number; title: string }>
schema Labels { labels: ReadonlyArray<{ number: number; type: "bug" | "feature" | "question" | "chore" }> }

task FetchIssues {
  static readonly retryPolicy = { initialMs: 1000, factor: 2, maxMs: 4000, maxAttempts: 3 }
  effect call(repo: string): Issues!string {
    return try mapError(effect {
      const spawner = try ChildProcessSpawner.ChildProcessSpawner
      const json = try spawner.string(ChildProcess.make("gh", ["issue", "list", "--repo", repo, "--json", "number,title"]))
      return try Schema.decodeEffect(Schema.fromJsonString(Issues))(json)
    }, (error) => error.message)
  }
}

task LabelIssues {
  effect call(issues: Issues): Labels!AiError.AiError {
    const prompt = `Label each issue bug, feature, question or chore:\n${JSON.stringify(issues)}`
    return (try LanguageModel.generateObject({ prompt, schema: Labels })).value
  }
}

export workflow Triage {
  effect call(repo: string) {
    return try LabelIssues(try FetchIssues(repo))
  }
}
```

```ts
export effect function main() {
  provide Layer.provideMerge(Triage.layer, Experimental.Durable.memory) {
    return try Triage("smithersai/vibelang")     // the same input again joins the recorded run: nothing calls gh or the model
  }
}
```

The host also provides `ChildProcessSpawner` and a `LanguageModel` ([`Experimental.Model`](../agent/std-model.md)).

### `task`

A `task` declaration has one `call` method with explicit `effect` coloring and optional `static readonly` members.

- `effect call(params): A!E { … }` is required. Its parameters, `A`, and `E` are written out because they are durable boundaries ([durable values](durable-values.md)). The body is ordinary Effect code.
- **The annotation is the step's boundary, not the body's type.** It states what a caller gets. The body may require services, and those become requirements of `T.layer`, matching `T.toLayer(handler)`. The `R` slot of `call` is never written.
- A `call` with no body declares a task whose implementation is supplied as a layer: `Charge.toLayer(effect (order) => { … })`. Use this to swap an implementation in tests or execute it elsewhere.
- Each `static readonly` member corresponds to one `Action.make` option and preserves its name. The plugin passes the value through and wraps `retryPolicy` in `RetryPolicy.make`.
- The plugin derives `payload` from the parameters, and `success` and `error` from the return type. A type with no schema form reports `EK2109`.
- `T.layer` is the implementation layer of a task that defines a body.

| Member | `Action.make` option | Default |
| --- | --- | --- |
| `key` | The tag (first argument) | Derived: see below |
| `tier` | `"sealed"`, `"compensable"`, or `"irreversible"` | `"sealed"` |
| `retryPolicy` | `{ initialMs, factor, maxMs, maxAttempts?, expirationMs?, jitterRatio?, retryable?, nonRetryable? }` | None: see below |
| `attemptTimeoutMs`, `heartbeatTimeoutMs` | Bound a single attempt | None |
| `idempotencyKey` | A string, an object, or a function of the parameters | None |
| `implementationVersion` | A string | Derived where the engine requires one |
| `capabilities`, `effects` | Capability ceiling and effect envelope, as literals ([capabilities](capabilities.md)) | The caller's |
| `cache` | `{ ttlMs?, scope? }`, lowered via `Action.withCache` | None |
| `placement` | `"local"`, `{ sandbox }`, or `{ remote: target }` (`Placement`; see [`schema service` and workers](../schema/schema-services-and-workers.md)) | `"local"` |
| `nondeterministic`, `interruptRetryPolicy`, `fileBoundary`, `annotations` | Passed through | None |

**Tag derivation.** The tag is derived from the package name and declaration name: `"triage#FetchIssues"` for `task FetchIssues` in package `triage`. Unlike [`service` declarations](../service/service-declarations.md), a durable tag omits the file path because tags are persisted in the journal: a tag that changed when a file moved would orphan recorded runs and repeat finished steps. Two declarations producing the same tag in one package are a compile error (`durable-key`), settled by setting `static readonly key`.

**Retry semantics.** Retries follow the durable engine (`engine/src/FlowEngine/Dispatch.ts`). With a `retryPolicy`, every failure the policy admits is retried. With no `retryPolicy`, a typed failure is not retried. The engine still retries transient infrastructure faults — 5 seconds doubling to 5 minutes for 2 hours (`RetryPolicy.transient`) — whenever repeating is safe: the task has an `idempotencyKey`, or it declares an `effects` envelope with no writes and is not `irreversible`. A retry policy is plain data, not an Effect `Schedule`: the next delay is computed from the persisted attempt count so backoff survives a restart. Effect's `retry(effect, schedule)` keeps its in-process meaning and stays outside the journal.

**`implementationVersion`.** Required by the engine for a `sealed` task with an `idempotencyKey`, because its result can be reused across runs. When omitted there, the plugin defaults it to a digest of the body and the `.vibe` functions it calls so cache reuse never serves a result computed by different code. Because changes to an injected service are invisible to that digest, set `implementationVersion` explicitly when an injected implementation changes.

### `workflow`

A `workflow` declaration has one `effect call(params) { … }` method and optional `static readonly` members for `Flow.make` options: `key`, `maxRounds`, `deadline`, `idempotencyKey`, `capabilities`, `effects`, `description`, `modelInvocable`, and `suspendedRetryPolicy`. The return type may be omitted because every leaf of the plan has a declared type.

The body defines a static plan. The plugin accepts the following forms and rejects all others:

| In a workflow body | Plan node (`@smthrs/plan` `Node` and `@smthrs/flow` API) |
| --- | --- |
| `try T(a, b)`, `T` a task | `T.call({ a, b })` |
| `try W(a)`, `W` a workflow | `W.call({ a })`: `W`'s steps join this plan |
| `try W.child(a)` | `W.child({ a })`: `W` runs as its own execution, and this run waits |
| `return W.to(a)` | `W.to({ a })`: this round ends and the next starts |
| `const x = try A(); try B(x.id)` | `Node.bindPlanned(A.call({}), (x) => B.call({ id: x.id }))` |
| `try A(); try B()` | `Node.andThen(A.call({}), B.call({}))` |
| A pure expression over a result, `x.items.length > 0` | `Node.map(node, Node.capture(captures, (x) => x.items.length > 0))` |
| `if`, `?:`, `&&`, `\|\|`, `??`, and `match` on a result | `Node.branch(node, { if, then, else })`, both arms stored |
| `try.all [A(), B()]` | `Node.all({ 0: A.call({}), 1: B.call({}) })` |
| `try.race [...]`, `try.any [...]` | `Node.race`, `Node.any` |
| `A() catch (e) => fallback`, `catch effect (e) => { … }` | `Node.catch(node, { onFailure })` |
| `for concurrent (const x of xs)`, `xs` from parameters | `Node.all` over the list, fixed when the plan is built |

Rules:

1. **Statement order is a barrier.** `try A(); try B()` runs `A`, then `B`. Only `try.all` runs steps concurrently. A workflow body preserves the sequential semantics of an `effect` function.
2. **The operand of `try` must be a durable call:** a task, a workflow, `.child`, a durable wait ([durable waits](durable-waits.md)), or `try.all`, `try.race`, and `try.any` over those. `try sleep("1 second")` is a compile error naming `Experimental.Durable.sleep`.
3. **Everything else is pure.** A workflow body reads only its parameters and step results. It reads no service, clock, randomness, or module-level `let`. It may call plain functions declared in project source files, which `checkFile` checks for the same purity rules. Work that needs ambient services or impurity belongs in a `task`.
4. **A step result is a reference until the step runs.** An expression reading a step result lowers to `Node.map`, and a condition on one lowers to `Node.branch`. A condition on parameters alone is decided when the plan is built for that input.
5. **No loops over step results, no reassignment, no recursion through `try W(…)`.** A workflow may not loop in v1. Any iteration whose count depends on a step result is expressed as a bounded lineage of rounds ending with `return W.to(next)` and bounded by `static readonly maxRounds` (`flow/docs/concepts/trampoline-rounds.md`).
6. **Captures are complete.** The plugin computes the free variables of every lowered callback and emits `Node.capture(captures, callback)` along with a digest of each plain function the callback calls.
7. **`W.layer` is deterministic canonical composition:** `Interpreter.layerWithImplementations(W, …)` over `T.layer` for every task with a body reached by `W`'s plan. It registers against an isolated table, rejects callbacks without stable identity, and validates every step (including untaken branches) before first dispatch. A task without a body remains an unsatisfied requirement in `W.layer`'s type. Because each task with a body has exactly one implementation, no implicit service resolution or ambiguity occurs.

### Calling from Effect code

| Form | Meaning | Durable engine lowering |
| --- | --- | --- |
| `try W(a)` | Run to completion. Equal input joins the run that input already started | `W.execute({ a })` under `Flow.derived` |
| `spawn W(a)` | Start or join that run and return a `Run<A, E>` immediately | `W.executionId({ a })`, then `W.execute({ a }, { executionId, discard: true })` |
| `try W.start(a)` | Always start new work and return its `Run` | `W.start({ a })` |
| `try run.result` | Wait for the run | `W.execute(payload, { executionId })` |
| `try run.poll` | `Option<Exit<A, E>>`, `None` while running | `W.poll(id)` |
| `try run.cancel`, `try run.resume` | Cancel or re-drive the run | `W.interrupt(id)`, `W.resume(id)` |
| `Experimental.Durable.run(W, id)` | Rebuild a handle from a stored id | Thin value wrapper over `id` |

- **Run identity follows [durable values](durable-values.md).** Repeat calls with equal inputs join the first run, so a program that crashes and restarts resumes its run without saving an id. Triggers ([`Experimental.Trigger`](std-triggers.md)) and `W.start` explicitly create a new run. `static readonly idempotencyKey` customizes what counts as equal for a workflow. While the underlying engine defaults to `Flow.fresh`, the lowered layer installs `Flow.derived` with sorted sets and maps.
- `spawn` is reserved in Effect code, alongside `fork` and `join`.
- Calling `try T(a)` outside a workflow body is a compile error (`task-outside-workflow`): a task records into a run, and no run exists outside a workflow.
- Runtime modules keep their `Experimental.*` names under the [platform standard library](../effect/platform-stdlib.md) convention until promoted.

### Lowered Effect TypeScript

The example above lowers to the following Effect TypeScript, targeting `@smthrs/flow` and `@smthrs/plan` on the pinned Effect version ([Effect version pinning](../effect/effect-version.md); see also [`Experimental.Durable`](std-durable.md#engine-alignment-notes) regarding peer dependency alignment):

```ts
import { Action, Flow, Interpreter, RetryPolicy } from "@smthrs/flow"
import { Node } from "@smthrs/plan"
import { Effect, Layer, Schema } from "effect"
import { AiError, LanguageModel } from "effect/ai"
import { ChildProcess, ChildProcessSpawner } from "effect/process"

const Issues = Schema.Array(Schema.Struct({ number: Schema.mutableKey(Schema.Number), title: Schema.mutableKey(Schema.String) }))
const Labels = Schema.Struct({
  labels: Schema.mutableKey(Schema.Array(Schema.Struct({
    number: Schema.mutableKey(Schema.Number),
    type: Schema.mutableKey(Schema.Literals(["bug", "feature", "question", "chore"]))
  })))
})

export const FetchIssues = Action.make("triage#FetchIssues", {
  payload: { repo: Schema.String },
  success: Issues,
  error: Schema.String,
  retryPolicy: RetryPolicy.make({ initialMs: 1000, factor: 2, maxMs: 4000, maxAttempts: 3 })
})

export const LabelIssues = Action.make("triage#LabelIssues", {
  payload: { issues: Issues },
  success: Labels,
  error: AiError.AiError
})

export const Triage = Flow.make("triage#Triage", {
  payload: { repo: Schema.String },
  success: Labels,
  error: Schema.Union([Schema.String, AiError.AiError]),
  body: Node.capture({}, ({ repo }: { readonly repo: string }) =>
    Node.bindPlanned(FetchIssues.call({ repo }), (issues) => LabelIssues.call({ issues })))
})

export const TriageLayer = Layer.merge(
  Flow.layerExecutionIds(Flow.derived),
  Interpreter.layerWithImplementations(
    Triage,
    Layer.mergeAll(
      FetchIssues.toLayer(({ repo }) =>
        Effect.gen(function*() {
          const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
          const json = yield* spawner.string(ChildProcess.make("gh", ["issue", "list", "--repo", repo, "--json", "number,title"]))
          return yield* Schema.decodeEffect(Schema.fromJsonString(Issues))(json)
        }).pipe(Effect.mapError((error) => error.message))
      ),
      LabelIssues.toLayer(({ issues }) =>
        Effect.gen(function*() {
          const prompt = `Label each issue bug, feature, question or chore:\n${JSON.stringify(issues)}`
          return (yield* LanguageModel.generateObject({ prompt, schema: Labels })).value
        })
      )
    )
  )
)
```

### Diagnostics

Reported by the `durable` plugin during `checkFile`:

| Slug | When | Message names |
| --- | --- | --- |
| `task-call` | A `task` or `workflow` has no `call`, two of them, or a `call` without `effect` | The single allowed `effect call` shape |
| `task-outside-workflow` | `try T(a)` in Effect code outside a workflow body | `workflow`, or a plain `effect function` |
| `durable-key` | Two durable declarations in one package derive the same tag | `static readonly key` |
| `workflow-try` | `try` on a non-durable call in a workflow body | The durable form, such as `Experimental.Durable.sleep` |
| `workflow-impure` | A workflow body reads a service, clock, randomness, or module `let` | Moving the read into a `task` |
| `workflow-loop` | A loop or reassignment depending on a step result | `return W.to(next)` and `maxRounds` |
| `workflow-recursion` | `try W(…)` reaches `W` recursively | `W.to` or `W.child` |
| `handoff-position` | `W.to(…)` anywhere other than `return` tail position | Tail position |
| `retry-unbounded` (warning) | A `retryPolicy` specifies neither `maxAttempts` nor `expirationMs` | Both bounds (such a policy never gives up) |

A durable boundary type with no schema form continues to report `EK2109`.

## Comparison

Token and line comparison for the issue-triage example:

| Program | Tokens (`o200k_base`) | Lines |
| --- | --- | --- |
| `durable` plugin syntax | 268 | 26 |
| Equivalent hand-written Effect TypeScript (`@smthrs/flow`) | 547 | 56 |
| Reference-engine `triage.ts` (using `AgentAction.make`) | 442 | 40 |
| Library-only VibeLang on `@smthrs/flow` (without `task`/`workflow` syntax) | 413 | 39 |

The reference-engine sample is shorter than the full lowered output because it labels using `AgentAction.make` (which bundles its own layer) and uses the lower-level `Interpreter.layer`, whereas the example above writes the model call as a plain `task`.

## Plugin architecture and design principles

- **Composable plugin lowering.** `task`, `workflow`, and `spawn` are recognized by the `durable` language plugin through the `tsgo` `contentMappers` pipeline (`directive`, `checkFile` + `queryType`, `transformEmit`), with no monolithic compiler fork required. The lowering table and `static readonly` pass-through are isolated seams so alternative backends (such as body-replay `Workflow.make` / `Activity.make`) can swap targets without changing surface syntax.
- **TypeScript-first surface.** `task` and `workflow` follow the same class-shaped member structure as [`service` declarations](../service/service-declarations.md): an explicit `effect call` method and `static readonly` options.
- **Static plans over body replay.** Unlike Effect's `effect/workflow` replay engine, `workflow` lowers to a static plan over `@smthrs/flow` and `@smthrs/plan` so plans can be inspected, diffed, and approved before any model or side effect runs, while preserving [durable values](durable-values.md)'s identity pipeline.
- **Coexistence with Effect's workflow modules.** Effect's `Workflow`, `Activity`, `DurableClock`, `DurableDeferred`, and `DurableQueue` stay in scope as library modules. A lint flags `Workflow.make` inside a file that declares a `workflow`.
- **One meaning per form.** `try` still runs one Effect and yields its value, and statements execute sequentially. A workflow restricts what may follow `try` without redefining `try`; the two deliberate bends are that a workflow's `effect call` lowers to a plan instead of `Effect.gen`, and a task's `A!E` annotation defines its durable boundary rather than its full internal service requirements.
- **Readable lowered output.** Emitted TypeScript matches idiomatic `@smthrs/flow` code plus statically verified `Node.capture` records.

## Alternatives considered

- **Replay the body (Effect `effect/workflow` or Temporal style).** Allows arbitrary loops and mutation, but loses static plan inspection, pre-run digest approval, and upfront divergence detection.
- **Library-only API.** Requires duplicating schemas and cannot statically prove `Node.capture` completeness (`flow/README.md`).
- **`try T.call(a)` as the call form.** In `@smthrs/flow`, `T.call(payload)` only constructs a plan node rather than executing, whereas `try Release(source)` reads uniformly as calling the declaration.
- **Required `id` and `version` on every declaration.** Adds two lines per declaration when derived `<package>#<Name>` tags already survive file moves.
- **`durable(fn)` as a compiler-known import.** Implicitly changes call semantics based on import origin and offers no natural place for retry policies or bodyless declared-only tasks.
- **Implicit auto-parallelism of independent statements.** Breaks sequential reading of statement order.

## Open questions

1. **Loop lowering.** Automatic compilation of `while` and `for` loops over step results into bounded `W.to` rounds (carrying loop variables as next-round parameters) is deferred to future work.
2. **Tasks inside tasks.** Task bodies currently cannot call another `task` directly, though the underlying engine supports nested inline actions. Revisit if [`Experimental.Agent`](../agent/std-agent.md) needs nested task calls from user code.
3. **`spawn` spelling.** Whether to keep `spawn` as a contextual keyword in Effect code or expose `W.ensure(a)`. Current design uses `spawn` for consistency with `fork` and [durable values](durable-values.md).

## Related specifications

- [Durable values](durable-values.md): boundary types, canonical identity, and injected serialization.
- [Durable waits](durable-waits.md): timers, signals, and human approvals inside workflows.
- [`Experimental.Durable`](std-durable.md): runtime engines, `Run` handles, history, and time travel.
- [Capabilities](capabilities.md): `tier`, `capabilities`, and `effects` metadata and enforcement.
