# Trailing blocks

- **Plugin:** `archived`
- **Feature:** Trailing blocks
- **Lowered via:** N/A (denied)
- **Status:** Archived (Denied)
- **Origin:** migrated from VIP-11

## Outcome

VibeLang has no trailing-block syntax. Pass callback and Effect arguments as ordinary function arguments, matching TypeScript:

```ts
withSpan("load", () => { … })          // ordinary function argument, as in TypeScript
Layer.effect(Users, effect { … })      // Effect block argument
```

## What Was Proposed

Early VibeLang allowed writing a block immediately after a call as its final argument (inspired by Kotlin trailing lambdas and Swift trailing closures):

```ts
withSpan("load") { … }                 // previously meant withSpan("load", () => { … })
```

## Why It Was Denied

- **Not TypeScript.** Diverges sharply from TypeScript call syntax.
- **Grammar ambiguity.** Made `provide(AppLive) { … }` ambiguous with [`provide` blocks](../service/provide.md).
- **Implicit effect lifting.** Silently turned trailing blocks into Effect programs wherever an `Effect` was expected, conflicting with VibeLang's explicit `effect` coloring.

## Diagnostic Specification (`EK1101`)

Although trailing-block syntax is denied, the compiler provides a dedicated rejection diagnostic (`EK1101`) to guide manual migration from legacy code:

- **Parse-position trigger.** A `{` on the same line after an identifier, property access, or call—in a position where no TypeScript or VibeLang production admits `{`—reports `EK1101` at the `{`. It suppresses only a redundant missing-separator `TS1005` for the same rejection while retaining independent native errors.
- **Non-triggers.** A `{` admitted by any valid production is never a trailing block: `effect { … }`, interruption blocks, `match (x) { … }`, `namespace A.B { … }`, `error E { … }`, `service S { … }`, `schema S { … }`, `data D { … }`, a `{` after a line break, an optional chain, a heritage clause, or the provider expression of a `provide` block.
- **Versioned Effect-dual calls.** Retain the native call error (`TS2345`, `TS2554`, or `TS2769`), or transitional `EK1023` when the appended call type-checks with changed meaning, with no duplicate `EK1101`. Preserve the original data-first or curried argument position.
- **Manual replacement rules.** Rewrite the block explicitly as the call's final argument matching its actual semantic kind:
  - `f(args, effect { … })` where it ran as an Effect value;
  - `f(args, effect () => { … })` where it ran as an Effect function (such as `it.effect("…") { … }`);
  - `f(args, () => { … })` otherwise (the callee's expected parameter type alone is insufficient: an ordinary callback returning a held Effect must stay an ordinary arrow function).
  Preserve argument and receiver evaluation order, callback count, coldness, captures, failures and defects, public declarations, and explicit `try` operations.
