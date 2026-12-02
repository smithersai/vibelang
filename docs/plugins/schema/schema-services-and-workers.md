# `schema service` and worker imports

- **Plugin:** `schema`
- **Feature:** `schema service` and worker imports
- **Lowered via:** contentMapper (`Schema` RPC / worker stubs)
- **Status:** Active
- **Origin:** migrated from VIP-57

## Overview

`schema service` declares a service whose calls can cross a thread or network boundary, and a layer decides where its implementation runs: on the current fiber, in a pool of worker threads, or on another machine.

VibeLang combines typed interfaces ([`service`](../service/service-declarations.md)) and typed serialization ([`schema`](schema-declarations.md), [durable values](../durable/durable-values.md)) on top of Effect's RPC layer. A service whose every member has a schema is an `RpcGroup`, and Effect runs `RpcGroup`s over worker threads, HTTP, and sockets. `schema service Stats { … }` is to `service` what `schema error` is to `error`: the same declaration, with wire codecs. Callers (`stats.summarize(values)`) do not change when the implementation moves. One import attribute, `with { type: "worker" }`, instructs the compiler and bundler plugins to build a module as a worker entry.

```text
                      schema service Stats { summarize(values): Summary!EmptySample }
                                              │
   provide StatsLive            provide Experimental.Rpc.workers(statsWorker, { size: 4 })      provide Experimental.Rpc.client(Stats)
   ─────────────────            ──────────────────────────────────────────────────────────      ──────────────────────────────────────
   this fiber                   4 worker threads, Rpc over postMessage                          another machine, Rpc over HTTP
                                              ▼
                        const stats = try Stats;  try stats.summarize(values)      unchanged in all three
```

## Specification

```ts
// stats.vibe
schema Summary { mean: number; max: number }
schema error EmptySample {}

export schema service Stats {
  summarize(values: readonly number[]): Summary!EmptySample
}

export default Layer.succeed(Stats, {
  summarize: effect (values) => {
    if (values.length === 0) throw new EmptySample()
    return { mean: values.reduce((a, b) => a + b, 0) / values.length, max: Math.max(...values) }
  }
})
```

```ts
// main.vibe
import { Stats } from "./stats.vibe"
import statsWorker from "./stats.vibe" with { type: "worker" }

export effect function main(samples: readonly (readonly number[])[]) {
  provide Experimental.Rpc.workers(statsWorker, { size: 4 }) {
    const stats = try Stats
    return try forEach(samples, (values) => stats.summarize(values), { concurrency: "unbounded" })
  }
}
```

### `schema service`

1. Every member must be a method returning an `Effect` or a `Stream`. Properties, getters/setters, plain non-Effect methods, and overloaded or generic methods (which have no single wire schema) are compile errors (`EK5701`).
2. Every parameter, success/element type, and error type must be a durable boundary type ([durable values](../durable/durable-values.md)). Any type with no schema form reports `EK2109`. Optional parameters map to `Schema.optional`.
3. The declaration remains an ordinary `service`: same key, same `Stats.Shape`, same `Layer.succeed(Stats, …)`. Providing a local layer executes in-process with zero serialization.
4. The plugin also generates the service's `RpcGroup` (one `Rpc` per member, payload keyed by parameter name; `Stream` return types become streaming RPCs).
5. Only the declared method inputs, outputs, and errors cross the boundary. Services used by the implementation are resolved on the worker or server side from its own layer—nothing is serialized from the caller's environment.

### Worker imports

1. `import w from "./m.vibe" with { type: "worker" }` binds `w` to a handle for the module as a worker entry without importing implementation code into the calling thread. Import attributes follow ECMAScript 2025; the value `"worker"` is VibeLang's worker entry marker.
2. The module's default export must be a `Layer`. Every service it provides must be an exported `schema service`. Its requirements are services provided by the worker host.
3. The `contentMappers` lowering emits a worker entry serving those services, and bundler plugins emit it as a dedicated chunk.
4. A worker runs in a separate realm with separate module state. **It is not a security boundary.** For isolation, use a sandbox ([`std-sandbox`](../agent/std-sandbox.md)).
5. Values are copied through their schemas by default. Nothing is shared or transferred unless an explicit Effect `Transferable` schema opts into transfer semantics (preventing silent buffer neutering).

### `Experimental.Rpc`

Exposed in scope as `Experimental.Rpc` (extending Effect's RPC module under [platform stdlib](../effect/platform-stdlib.md)), implemented by `vibelang-runtime/experimental/Rpc`:

| Call | Gives | Effect code underneath |
| --- | --- | --- |
| `Experimental.Rpc.workers(w, { size })` or `{ minSize, maxSize, timeToLive }`, with optional `concurrency` | A layer that provides `w`'s services from a pool of threads | `RpcClient.layerProtocolWorker(options)`, `RpcClient.make(group)`, the host's `Worker.Spawner` |
| `Experimental.Rpc.client(Stats)` | A layer that provides `Stats` by calling a server | `RpcClient.make(group)`; needs `RpcClient.Protocol` |
| `Experimental.Rpc.serve(Stats)` | A layer that serves `Stats` to callers | `RpcServer.layer(group)`; needs `Stats` and `RpcServer.Protocol` |

The transport is Effect's and is chosen with [`provide`](../service/provide.md): `RpcClient.layerProtocolHttp`, `RpcServer.layerProtocolHttp`, socket protocols, and `RpcSerialization.layerNdjson` or another serializer. [Durable value serialization rules](../durable/durable-values.md) apply unchanged.

```ts
// Running Stats on another machine
provide Layer.provide(Experimental.Rpc.client(Stats), RpcClient.layerProtocolHttp({ url: "https://stats.internal/rpc" })) {
  const stats = try Stats
  return try stats.summarize(values)
}
```

- **Failures:** A transport failure is a defect by default so call sites remain identical across local, worker, and remote layers. When a member's declared error channel explicitly includes Effect's `RpcClientError`, transport failures surface as typed errors.
- **Limits:** A pool bounds its threads (`size`) and concurrent calls per thread (`concurrency`). Message size is bounded by the transport.
- **Cancellation:** Interrupting the calling fiber sends RPC's interrupt signal to the far side (without proving the far side stopped). A pool's scope owns its worker threads and terminates them when closed.

### Execution scales

| To run code | Use | Defined in |
| --- | --- | --- |
| On another thread | A worker import and `Experimental.Rpc.workers` | This spec |
| On another machine you run | `Experimental.Rpc.serve` there, `Experimental.Rpc.client` here | This spec |
| On a machine made for the job | `provide Experimental.Sandbox.container(…) { … }`: the same `FileSystem` and `ChildProcess` code runs there | [`std-sandbox`](../agent/std-sandbox.md) |
| As a durable step on another engine | `static readonly placement = { remote: "compute" }` on a `task` | [Tasks and workflows](../durable/tasks-and-workflows.md) |

A placed durable task compiles to remote durable RPC placement ([tasks and workflows](../durable/tasks-and-workflows.md)), preserving `implementationVersion` and refusing unbound remote targets at startup rather than silently falling back to local execution. A lost reply is retried under the same invocation key so the caller joins the recorded run.

### Lowering

For `stats.vibe`, beside the ordinary service:

```ts
export class EmptySample extends Schema.TaggedError<EmptySample>()("EmptySample", {}) {}
export const Summary = Schema.Struct({ mean: Schema.mutableKey(Schema.Number), max: Schema.mutableKey(Schema.Number) })

export class StatsRpcs extends RpcGroup.make(
  Rpc.make("summarize", {
    payload: { values: Schema.Array(Schema.Number) },
    success: Summary,
    error: EmptySample
  })
) {}
```

For the worker entry of `stats.vibe`:

```ts
const server = RpcServer.layer(StatsRpcs).pipe(
  Layer.provide(StatsRpcs.toLayer({ summarize: ({ values }) => Effect.flatMap(Stats, (stats) => stats.summarize(values)) })),
  Layer.provide(defaultExportLayer),
  Layer.provide(RpcServer.layerProtocolWorkerRunner),
  Layer.provide(hostWorkerRunnerLayer)        // NodeWorkerRunner.layer on Node
)
runMain(Layer.launch(server))
```

For `Experimental.Rpc.workers(statsWorker, { size: 4 })`:

```ts
Layer.effect(Stats, Effect.map(RpcClient.make(StatsRpcs), (client) => ({
  summarize: (values) => client.summarize({ values })
}))).pipe(
  Layer.provide(RpcClient.layerProtocolWorker({ size: 4 })),
  Layer.provide(hostWorkerLayer(statsWorkerUrl))      // NodeWorker.layer(() => new Worker(url)) on Node
)
```

### Lowering details

- **Syntactic mapping:** Like `schema` fields, return types are read syntactically as written: `A!E`, `Effect<A, E>`, `Effect.Effect<A, E>`, `Stream<A, E>`, or `Stream.Stream<A, E>`. `void` success and `never` error are omitted per `Rpc.make`'s defaults.
- **Generated `RpcGroup`:** Named `<Name>Rpcs`, declared before the service and exported when the service is exported. Standard Effect APIs (`RpcServer.layer(StatsRpcs)`, `RpcClient.make(StatsRpcs)`) operate on it directly.
- **Service key metadata:** The service key class holds its group via `class Stats extends $schemaService("app/stats#Stats", () => StatsRpcs, ["remote"]) {}`. The third argument lists members declaring `RpcClientError` (which is never part of the wire schema).
- **Worker import lowering:** The importing thread needs the service keys and schemas, so the worker module exports each `schema service` provided by its default `Layer`, and the import lowers to `import { Stats as w$Stats } from "./stats.js"` and `const w = $worker(new URL("./stats.js", import.meta.url), [w$Stats])`. The binding's type is `Experimental.Rpc.WorkerHandle<L>`, not the `Layer`.
- **Worker entry execution:** Unbundled, the host's `WorkerHost` layer launches the runtime worker entry on the module URL, importing the module and serving the schema services of its default `Layer` (`runWorker`). Bundler plugins emit a worker entry chunk and pass its URL: `$worker(url, services, true)`.
- **Host layers:** `Experimental.Rpc.workers` requires `Experimental.Rpc.WorkerHost`, provided by `ExperimentalNodeServices`, `ExperimentalBunServices`, and `ExperimentalBrowserServices`.
- **RPC tags:** `Experimental.Rpc.client` and `serve` preserve the group's tags unchanged for interoperability with hand-written Effect peers. Worker pools prefix each tag with the service key so multiple services in one worker can share member names.
- **Out of scope:** Stateful addressed entities (`effect/cluster` `Entity`) and shared-memory structs.

### Diagnostics

Diagnostic codes are allocated from the `EK57xx` block:

| Code | Slug | When |
| --- | --- | --- |
| `EK5701` | `schema-service-member` | A member is a property, accessor, overload, generic method, or does not return an `Effect` or `Stream`. Also: a rest or destructured parameter (no payload key), a return type naming channels through a type alias, a member declaring requirements, a `defaultValue`, or `schema service Name: Type` (no body to read). |
| `EK5702` | `worker-default-export` | A module imported `with { type: "worker" }` has no default-export `Layer`, provides a service that is not a `schema service`, or provides a `schema service` the module does not export. |
| `EK5703` | `worker-binding` | A worker import uses named or namespace bindings, or no binding, instead of a default binding. |

`EK2109` reports any parameter, success, or error type with no schema form, as in a `schema` field.

## Comparison with hand-written Effect TypeScript

The equivalent program in plain Effect TypeScript (on `effect` 4.1.1 and `@effect/platform-node` 4.1.1) spans three files (and `new Worker(…)` is banned by `EK4402` inside `.vibe` files):

```ts
// Effect TS: stats.ts
import { Schema } from "effect"
import { Rpc, RpcGroup } from "effect/rpc"

export class EmptySample extends Schema.TaggedError<EmptySample>()("EmptySample", {}) {}

export const Summary = Schema.Struct({ mean: Schema.Number, max: Schema.Number })

export class Stats extends RpcGroup.make(
  Rpc.make("summarize", {
    payload: { values: Schema.Array(Schema.Number) },
    success: Summary,
    error: EmptySample
  })
) {}
```

```ts
// Effect TS: worker.ts
import * as NodeRuntime from "@effect/platform-node/NodeRuntime"
import * as NodeWorkerRunner from "@effect/platform-node/NodeWorkerRunner"
import { Effect, Layer } from "effect"
import { RpcServer } from "effect/rpc"
import { EmptySample, Stats } from "./stats.ts"

const StatsLive = Stats.toLayer({
  summarize: ({ values }) =>
    values.length === 0
      ? Effect.fail(new EmptySample())
      : Effect.succeed({ mean: values.reduce((a, b) => a + b, 0) / values.length, max: Math.max(...values) })
})

const server = RpcServer.layer(Stats).pipe(
  Layer.provide(StatsLive),
  Layer.provide(RpcServer.layerProtocolWorkerRunner),
  Layer.provide(NodeWorkerRunner.layer)
)

NodeRuntime.runMain(Layer.launch(server))
```

```ts
// Effect TS: main.ts
import * as NodeWorker from "@effect/platform-node/NodeWorker"
import { Effect, Layer } from "effect"
import { RpcClient } from "effect/rpc"
import { Worker } from "node:worker_threads"
import { Stats } from "./stats.ts"

const workers = RpcClient.layerProtocolWorker({ size: 4 }).pipe(
  Layer.provide(NodeWorker.layer(() => new Worker(new URL("./worker.ts", import.meta.url))))
)

export const main = (samples: ReadonlyArray<ReadonlyArray<number>>) =>
  Effect.gen(function*() {
    const stats = yield* RpcClient.make(Stats)
    return yield* Effect.all(samples.map((values) => stats.summarize({ values })), { concurrency: "unbounded" })
  }).pipe(Effect.scoped, Effect.provide(workers))
```

| Program | Tokens (`o200k_base`) | Lines | Files |
| --- | --- | --- | --- |
| VibeLang | 193 | 22 | 2 |
| Effect TypeScript | 451 | 49 | 3 |

## Design principles and alternatives

- **TypeScript-first & Effect-second:** Uses standard ECMAScript import attributes and lowers directly to Effect's `Rpc`, `RpcGroup`, `RpcClient`, `RpcServer`, and `Worker`. Call sites (`try stats.summarize(values)`) stay identical regardless of execution layer; transports are swappable via `provide`.
- **Rejected alternatives:**
  - `worker task T { … }` with a `target` member ties plain thread pools to a durable journal and covers only one method per declaration.
  - `spawn module { … }` conflicts with [`module` declarations](../syntax/module-declarations.md) and durable `spawn`.
  - Using raw module exports (`import * as stats … with { type: "worker" }`) provides no way to declare worker layer dependencies or a remote service contract.
  - Library-only construction requires a `.ts` escape hatch to instantiate `new Worker(…)`.

## Dependencies

- [Durable values](../durable/durable-values.md) (RPC boundary serialization)
- [`service` declarations](../service/service-declarations.md) and [`schema error`](schema-errors.md)
- Host worker spawners from `@effect/platform-{node,browser,bun}`
- Durable remote placement in [tasks and workflows](../durable/tasks-and-workflows.md)


## Carried over from VIP-57 (main, through 2026-12-08)

Status in VIP-57 as last updated on main:

> **Status:** accepted by Will, 2026-11-23. Will: "57 I accept but I want you to read it and polish it too it's a messy vip". Polished on 2026-11-23 to remove duplicated decision bullets, reconcile the Effect/Stream member rule, scrub internal reference-engine commits, and drop the stale VIP-54 blocker. Implemented 2026-11-23 (codes `EK5701` to `EK5703`). *(Previously reopened 2026-11-11 awaiting Will's review.)* Verified 2026-11-30: `schema service`, its `<Name>Rpcs` group, worker imports, `EK5701` to `EK5703`, `Experimental.Rpc.workers`, `client` and `serve`, and the worker entry chunks of `vibelang-vite` and `vibelang-unplugin` are implemented and tested by the `vip57-*` cases, the `TestSchemaService*` and `TestWorker*` Go tests, `packages/runtime/tests/experimental-rpc.test.ts` and the plugins' `worker-imports.test.mjs`. Three statements are not met as written: a worker import still evaluates the worker module once on the importing thread, because its lowering imports the module's schema services by name (see Implementation notes); the esbuild plugin refuses a worker import instead of emitting a chunk; and the Appendix A grammar derives no `schema service` declaration, so every case that declares one is listed in the admission survey's no-derivation baseline. Remote durable placement of a `task` is [VIP-55](../durable/tasks-and-workflows.md)'s and was not verified here.
