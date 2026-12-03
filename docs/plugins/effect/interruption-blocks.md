# Interruption blocks (`uninterruptible`, `restore`, `interruptible`)

- **Plugin:** `effect`
- **Feature:** Interruption blocks (`uninterruptible`, `restore`, `interruptible`)
- **Lowered via:** contentMapper (`Effect.uninterruptibleMask` / `Effect.interruptible`)
- **Status:** Active
- **Origin:** migrated from VIP-22

## Specification

```ts
uninterruptible {
  try charge(card)
  restore { try notify(user) }          // interruptible again inside
  try record(receipt)
}
interruptible { try poll() }

// lowers to
yield* Effect.uninterruptibleMask((restore) => Effect.gen(function* () {
  yield* charge(card)
  yield* restore(Effect.gen(function* () { yield* notify(user) }))
  yield* record(receipt)
}))
yield* Effect.interruptible(Effect.gen(function* () { yield* poll() }))
```

- `uninterruptible`, `restore`, and `interruptible` are statements inside an `effect` function or block (like [`provide`](../service/provide.md)), lowered through the `effect` plugin's `tsgo` `contentMapper`. Each is exact sugar for Effect's corresponding function.
- There is no syntactic ambiguity: these are contextual keywords followed by `{` on the same line.
- Because `uninterruptible` and `interruptible` are keywords in the `effect` plugin, the [Effect globals](effect-globals.md) prelude omits globals of the same name; Effect's functions are written `Effect.uninterruptible` and `Effect.interruptible`.

### `restore` scoping and activation boundaries

- `restore { … }` is permitted only inside an `uninterruptible` block; anywhere else it is a compile error.
- It selects the innermost enclosing `uninterruptible` block in its source activation. That entry state may already be uninterruptible; nested `restore`, `interruptible`, and `provide` blocks do not rebind the capability.
- **Source activation boundaries (`EK2202`):** Capturing an outer mask across an `effect` function declaration or expression, arrow, method, producer, or `effect { }` block reports `EK2202`, because the nested Effect can run after the mask ends. That nested activation may introduce and restore its own `uninterruptible` mask. Transparent regions and [`for try`](for-try.md) callback lowering do not introduce a source activation boundary. See [Interruption blocks](../../design/src/002-running.md#interruption-blocks).
- **`restore` inside `for concurrent` (`EK2202`):** Using `restore` inside any [`for concurrent`](for-concurrent.md) head binding initialization or body reports `EK2202`, regardless of the concurrency limit, because each item runs in its own item generator as a separate Effect that the enclosing mask does not govern. The concurrency limit expression and the iterable expression run outside the item region and retain the enclosing rule. To mask per item, use `Effect.uninterruptibleMask` inside the body, or use a plain `for` loop.

### Control flow and completion values

- **Ordinary blocks:** `uninterruptible`, `restore`, and `interruptible` are ordinary transparent blocks: `return`, `break`, and `continue` inside them reach the enclosing function or loop, as in any TypeScript block (unlike `for concurrent` and `for try`, whose bodies run per item).
- **Completion value preservation:** A transparent block preserves the source completion's kind, value (including `empty`), and target. A surrounding `do` expression can observe its normal value or a value carried through a consumed jump; lowered callbacks do not discard it. The lowering's transport transfers the completion only after the region Effect and its finalizers succeed; failures and finalization retain Effect's native rules.
- For observer payloads and source completion semantics, see [Runtime guarantees](../tooling/runtime-guarantees.md) and [Runtime](../../design/src/008-runtime.md).

## Prior art

Haskell's `mask $ \restore -> …`, Cats Effect's `uncancelable { poll => }`, ZIO's `uninterruptibleMask`, Kotlin's `withContext(NonCancellable) { }`.
