# Iterating a Stream with `for try`

- **Plugin:** `effect`
- **Feature:** Iterating a Stream with `for try`
- **Lowered via:** contentMapper (`Stream.runForEach`)
- **Status:** Active
- **Origin:** migrated from VIP-20

## Specification

```ts
for try (const row of rows) {
  if (row.skip) continue
  if (row.last) break
  try save(row)
}

// lowers to
yield* Stream.runForEachWhile(rows, (row) => Effect.gen(function* () {
  if (row.skip) return true
  if (row.last) return false
  yield* save(row); return true
}))
```

- `for try (const x of stream)` consumes an Effect `Stream` inside an `effect` function or block, pulling one element at a time in order. It mirrors `for await` over `AsyncIterable`s, which keeps its standard JavaScript meaning (see [`try` runs Effects and `catch` handles typed errors](try-runs-effects.md)).
- `continue` skips the current element (returning `true` to `Stream.runForEachWhile`), and `break` stops consuming (returning `false`).
- `return` from the enclosing function and labeled `break` or `continue` targeting a statement outside the `for try` loop are compile errors (matching [`for concurrent`](for-concurrent.md)).
- A failure in the body fails the loop.
- There is no syntactic ambiguity: `try` is a reserved word, and JavaScript's `for` can only be followed by `(` or `await`.

### Bindings, operands, and head scope

- **Bindings:** The loop head accepts every `ForBinding` that `for…of` accepts (`const`, `let`, destructuring), except `var`.
- **Operands:** The operand must be an Effect `Stream`. Passing an `AsyncIterable` is a compile error directing the user to `Stream.fromAsyncIterable`.
- **Lexical environment and jumps:** The operand is evaluated in ECMAScript's separate lexical environment with uninitialized head bindings (TDZ). Closures created in the RHS retain those TDZ cells; each item receives fresh initialized bindings, and the body keeps its own block scope. The loop's outward-jump restrictions apply to both head binding initialization (including defaults and computed keys) and the body, while nested source functions keep their own jump targets. The RHS retains the enclosing activation's permitted outward completions. The native per-element `true`/`false` continuation protocol is preserved after each item completes. See [Running Effects](../../design/src/002-running.md#for-try).

### Fiber ownership inside `for try`

- `Stream.runForEachWhile` runs the item callback on the current consuming fiber without creating a per-item owner.
- A plain `fork` child (see [`fork` and `join`](fork.md)) can therefore outlive both an individual item and successful completion of the loop while that owning fiber continues; it is not implicitly joined and is interrupted when the owner terminates.
- The consuming fiber may itself be another child fiber or a `for concurrent` item's fiber.
- Explicit fork-owner forms (`fork.in`, `fork.scoped`, `fork.detached`) and `Stream` finalization keep their native Effect behavior, with no new start-order guarantee or implicit per-item scope. See [Running Effects](../../design/src/002-running.md#for-try) and the [ownership witness](../../design/src/008-runtime.md#for-try-fiber-owner).

## Prior art

JavaScript's `for await`; Kotlin's `flow.collect { }`; Rust's `while let Some(x) = s.next().await`.
