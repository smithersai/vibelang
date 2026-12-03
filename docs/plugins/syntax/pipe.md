# The pipe operator `|>`

- **Plugin:** `syntax`
- **Feature:** The pipe operator `|>`
- **Lowered via:** contentMapper
- **Status:** Active
- **Origin:** migrated from VIP-23

## Specification

The `syntax` plugin lowers the TC39 Hack pipe operator (`|>`) through the `tsgo` `contentMappers` pipeline. Along with standard module calls, `|>` is the idiomatic way to compose operations in VibeLang (rather than receiver-type dot-method dispatch).

```ts
const n = fetchUser(id) |> retry(%, policy) |> timeout(%, "1 second")
try n
```

### Lowering and evaluation semantics

- A pipe lowers to nested calls with each topic evaluated once into a temporary: conceptually `const t1 = fetchUser(id); const t2 = retry(t1, policy); const n = timeout(t2, "1 second")`.
- **No hoisting of temporaries:** The temporary bindings above illustrate a pipe occupying an entire initializer. In any expression position—such as a short-circuit arm, conditional branch, or JSX expression in a [`.vibex`](../jsx/vibex.md) file—the pipe remains a single expression: each topic evaluates once, at its source position, and only when execution reaches the pipe ([The pipe operator](../../design/src/002-running.md#the-pipe-operator)). For example, `flag && (tick() |> % + 1)` calls `tick` only when `flag` is truthy; no temporary is hoisted before the branch.
- **Calls remain cold:** Under [`try` runs Effects](../effect/try-runs-effects.md), piping into a function returning an Effect never executes that Effect implicitly; `try` runs it explicitly.
- Effect's `pipe(x, f, g)` function remains available via [Effect modules in scope](../effect/effect-modules-in-scope.md).

### Pinned TC39 grammar

- `|>` follows the TC39 Hack pipe proposal pinned to `tc39/proposal-pipeline-operator` commit `5ac4dfd624e68b649e6f947885bf5ef67bac19f4` (head as of 2026-10-28 UTC), vendored with explicit reconciliations in [`tc39-pipeline-operator/`](tc39-pipeline-operator/README.md).
- `%` is the topic reference (the left-hand operand's value, evaluated once). Topic-versus-modulo disambiguation follows TC39 unchanged, adding no ambiguity beyond TC39's grammar.
- **Arrows at the right edge:** An `EffectArrow` is treated as an arrow under the pinned pipe-body covering restriction, just like `AsyncArrowFunction`. A `PipeExpression` input cannot end in an open `catch` arrow handler (recursively through a pipe body), so a following `|>` belongs to the handler's concise body. Parentheses, a closed handler, or a block-bodied arrow ends the handler boundary.

### Diagnostics

- `EK2301`: Adopted pipe grammar and early errors without a more specific diagnostic code (per [compiler and tooling](../tooling/compiler-and-tooling.md)), including a pipe body missing a `%` topic reference or an unparenthesized plain, `async`, or `effect` arrow body. Parenthesize arrow bodies: `x |> (() => %)`.

## Prior art

TC39 Hack pipes (stage 2), Hack, F#, and Elixir `|>`.
