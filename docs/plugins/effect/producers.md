# Producers (`effect function*` returning `Stream`)

- **Plugin:** `effect`
- **Feature:** Producers (`effect function*` returning `Stream`)
- **Lowered via:** contentMapper (`Stream.callback`)
- **Status:** Active
- **Origin:** migrated from VIP-21

## Specification

```ts
effect function* ticks() {
  yield 1
  try sleep("1 second")
  yield 2
}
for try (const t of ticks()) { … }       // consumed with `for try`

// lowers to Effect's Stream.callback
function ticks() {
  return Stream.callback<number>((queue) => Effect.gen(function* () {
    yield* Queue.offer(queue, 1)
    yield* Effect.sleep("1 second")
    yield* Queue.offer(queue, 2)
  }).pipe(Effect.andThen(Queue.end(queue))), { bufferSize: 1, strategy: "suspend" })   // ends the stream when the body returns
}
```

- `effect function*` returns an Effect `Stream`, mirroring how `async function*` returns an `AsyncIterable`. Inside the body, `yield x` emits `x` to the stream queue and `try` runs Effects (see [`try` runs Effects and `catch` handles typed errors](try-runs-effects.md)).
- A plain `function*` remains a standard JavaScript generator.
- There is no syntactic ambiguity for `effect function* name()`. The shorthand `effect *name()` exists only for methods, matching `async *gen()` in TypeScript (at top level it could parse as multiplication).
- Lowering chains `Effect.andThen(Queue.end(queue))` after the body so the stream completes cleanly when the body returns.

### Buffering and backpressure

- Producers lower to `Stream.callback` with a one-element suspending buffer (`{ bufferSize: 1, strategy: "suspend" }`).
- For a single sequential emitter, the producer may run up to two elements ahead of the consumer: one in the buffer and one waiting to be offered.
- With concurrent yields (for example inside [`for concurrent`](for-concurrent.md)), each active item fiber can evaluate a value before waiting in `Queue.offer`; the one-element buffer does not bound all pending offers or upstream work. Unbounded concurrency has no constant global lead bound; a finite concurrency limit bounds active pending emitters in addition to the buffered element and work already consumed.
- Exact pull semantics, which would require a continuation runtime, are not provided.

### Return values, delegation, and parameter `yield` checks

- **Return values (`EK2128`):** `return value` in a producer is a compile error (`EK2128`), because a `Stream` has no return value. A bare `return` ends the stream. *(The retired code `EK2101` is never reassigned.)*
- **No `yield*` delegation:** `yield*` in a producer is currently a compile error, reserved until stream delegation is specified.
- **Parameter `yield` ownership (`EK2104`):** `yield` in directly evaluated formal-parameter initialization of any `effect` callable — including a producer — reports `EK2104`. A producer owns `yield` in its body, not in its parameter initializers; nested native generators and ordinary `async` callables keep their own contexts. Non-producer `effect` bodies continue to reject `yield`.

### Type inference and explicit return contracts

- **Inferred requirements:** The body's requirements `RBody` are inferred as for an `Effect`, and the returned `Stream` exposes `Exclude<RBody, Scope.Scope>` because `Stream.callback` supplies its own `Scope`. Other service requirements remain on the `Stream`, and values of type `Scope.Scope` are unchanged. Each callback consumption owns its provided `Scope`, adding no new scheduling or finalizer order. See [Producers](../../design/src/002-running.md#producers) and the [typed lifetime witness](../../design/src/008-runtime.md).
- **Written return annotations (`EK2102`):** Explicit return annotations follow TypeScript's ordinary contract checking on the `Stream.callback` lowering (via `checkFile` + `queryType`). A written `Stream.Stream<A, E, R>` checks the yielded values, escaping errors, and supplied requirements; otherwise the body channels are inferred and the resulting `Stream` is checked against the annotation. Type aliases, `any`, `unknown`, and compatible unions are accepted; an incompatible annotation reports `EK2102`. This adds no new annotation syntax.

## Prior art

JavaScript's `async function*`, Kotlin's `flow { emit(x) }`, Python's async generators.
