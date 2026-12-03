# `provide` blocks

- **Plugin:** `service`
- **Feature:** `provide` blocks
- **Lowered via:** contentMapper (`Effect.provide`)
- **Status:** Active
- **Origin:** migrated from VIP-12

## Specification

The `service` plugin lowers `provide` blocks through the `tsgo` `contentMappers` pipeline into `Effect.provide`:

```ts
// VibeLang
provide AppLive, Users = testUsers {
  try a()
  try b()
}

// Lowered Effect TypeScript
yield* Effect.provide(
  Effect.gen(function* () { yield* a(); yield* b() }),
  [AppLive, Layer.succeed(Users, testUsers)]
)
```

### Syntax and semantics

- `provide providers { … }` is exact sugar for `Effect.provide`. It is a statement that executes where it stands (like `do { }`), and every Effect inside the block is still run with [`try`](../effect/try-runs-effects.md).
- Each provider in the comma-separated list is either a `Layer` expression or `Key = value`, which lowers to `Layer.succeed(Key, value)`. Effect's own `Effect.provide` handles all type checking; VibeLang adds no separate typing rules.
- **Global shadowing:** Under [Effect globals](../effect/effect-globals.md), the contextual `provide` keyword removes the bare `provide` global, so Effect's function is called as `Effect.provide`.

### Contextual keyword and line-break rules

- `provide` acts as a keyword only when the tokens from `provide` through an opening `{` on the line where the last provider ends parse as the head of a `provide` statement. Otherwise `provide` remains an ordinary identifier in any code (`provide(x)`, `provide[0] = 1`, and `provide - 1` stay valid TypeScript). Because trailing blocks do not exist ([trailing blocks (denied)](../archived/trailing-blocks-denied.md)), `provide(x) { … }` cannot be parsed as a call.
- **No line break at provider commas:** There may be no line break after `provide`, no line break immediately before or after a top-level comma separating providers, and the body's opening `{` must sit on the line where the last provider ends. Line breaks *inside* an individual provider expression are allowed. The formatter never wraps a `provide` list at a comma; keep a long list on one line or combine layers with `Layer.mergeAll(…)`.
- **Bounded provider-comma recovery (`EK1202` / `EK1201`):** At a statement start, a head that otherwise parses through its opening `{` remains recognized when only a line break immediately before or after a top-level provider-separating comma violates the grammar. That recovered head is rejected with `EK1202` and produces no lowering (outside Effect code, `EK1201` still applies). Ordinary calls, breaks inside provider expressions, and expression readings after `return` are unaffected.

### Ordinary block semantics and completions

- `provide` is a transparent ordinary block: `return`, `break`, and `continue` inside it reach the enclosing function or loop, just like any TypeScript block. (`for concurrent` and `for try` keep their own rules because their bodies run per item.)
- **Completion values:** A transparent `provide` block preserves its source completion kind, value (including `empty`), and target. A surrounding `do` expression observes its normal completion value or a value carried through a consumed jump; generated callbacks never discard it. Completions transfer only after the region Effect and its finalizers succeed, while failures and finalization retain Effect's semantics. Observer payloads and source completions follow [runtime guarantees](../tooling/runtime-guarantees.md) and [Runtime](../../design/src/008-runtime.md).

## Prior art

Effect's `Effect.provide`, Kotlin's `withContext(ctx) { … }`.
