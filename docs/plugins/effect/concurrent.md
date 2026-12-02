# Concurrent Effects (`try.all`, `try.race`, `try.any`, `try.allSettled`)

- **Plugin:** `effect`
- **Feature:** Concurrent Effects (`try.all`, `try.race`, `try.any`, `try.allSettled`)
- **Lowered via:** contentMapper (`Effect.all` / `Effect.raceAll` / `Effect.raceFirst`)
- **Status:** Active
- **Origin:** migrated from VIP-18

## Specification

```ts
const [u, o] = try.all [fetchUser(id), fetchOrders(id)]  // yield* Effect.all([…], { concurrency: "unbounded" })
const fast   = try.race [primary(), mirror()]            // yield* Effect.raceAllFirst([…])   first to finish
const ok     = try.any [primary(), mirror()]             // yield* Effect.raceAll([…])        first to succeed
const rs     = try.allSettled [a(), b()]                 // yield* Effect.all([Effect.exit(a()), Effect.exit(b())], { concurrency: "unbounded" })
```

- These forms mirror TC39's stage-1 await-operations proposal, running Effects with `try` ([`try` runs Effects and `catch` handles typed errors](try-runs-effects.md)) instead of `await`. Each is exact sugar for its Effect counterpart, lowered through the `effect` plugin's `tsgo` `contentMapper`.
- Their semantics follow JavaScript's `Promise` combinators:
  - `try.all` runs all Effects concurrently (`{ concurrency: "unbounded" }`), like `Promise.all` (even though `Effect.all` defaults to sequential execution).
  - `try.race` returns the first Effect to finish (`Effect.raceAllFirst`).
  - `try.any` returns the first Effect to succeed (`Effect.raceAll`).
  - `try.allSettled` returns each element's `Exit` (success, failure, defect, or interruption), and the whole never fails, matching `Promise.allSettled`.
- They use the `keyword.name` shape (like `fork.in` in [`fork` and `join`](fork.md)). There is no syntactic ambiguity because `try` is a reserved word, so `try.` cannot start any other construct.
- Unlike [`do` expressions](effect-blocks-and-do.md), [`match`](../match/match.md), and [`|>`](../syntax/pipe.md), no TC39 draft snapshot is pinned here: the exact semantics are defined directly by the Effect counterparts above.

### Operands and static checks

- **Unary operand grammar:** `try.all`, `try.race`, `try.any`, and `try.allSettled` take a `UnaryExpression`, matching `try` and `await` ([TryAll](../../design/src/900-appendices.md#tryall)). Member access and calls therefore bind to the operand: `try.all [a, b][0]` runs `try.all` over `[a, b][0]` (a single Effect, reporting `EK1801`), while `(try.all [a, b])[0]` indexes the first result.
- **Array operands:** All four forms take an array of Effects. An invalid operand reports `EK1801` (checked via `checkFile` + `queryType`). For an object/struct of Effects, use the `all` global from [Effect globals](effect-globals.md): `try all({ u: fetchUser(id), o: fetchOrders(id) }, { concurrency: "unbounded" })`. (An object form of `try.all` can be added in the future without breaking changes.)
- **Context check:** Because all four forms execute Effects under [`try` runs Effects](try-runs-effects.md), using any of them outside effect code reports `EK0501`.

### `try.allSettled` lowering for array literals and spreads

- **Plain array literals:** Wrapping an array literal as `[a(), b()].map(Effect.exit)` would fail TypeScript type-checking when the elements have different types. For an array literal without spreads, lowering wraps each element directly — `Effect.all([Effect.exit(a()), Effect.exit(b())], { concurrency: "unbounded" })` — which yields the same `Exit` values while preserving tuple typing.
- **Non-literal array operands:** Any non-literal operand `xs` lowers using `xs.map(Effect.exit)`.
- **Array literals with spreads:** A literal containing a spread (such as `[a(), ...xs, b()]`) is evaluated once, in native element order, with each spread consulting its value's own iterator. Lowering wraps the resulting array by index (`source.map(Effect.exit)`) and performs no extra iteration of a compiler-created array, so a modified `Array.prototype[Symbol.iterator]` observes the exact same calls that native `[a(), ...xs, b()]` makes. Literal tuple typing, spread-as-array typing, and non-literal heterogeneous-tuple rules remain unchanged.

## Prior art

`Promise.all`, `Promise.race`, `Promise.any`, and `Promise.allSettled`; TC39's await-operations proposal.
