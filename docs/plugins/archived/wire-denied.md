# `wire` automatic layer composition

- **Plugin:** `archived`
- **Feature:** `wire` automatic layer composition
- **Lowered via:** N/A (denied)
- **Status:** Archived (Denied)
- **Origin:** migrated from VIP-24

## Outcome

There is no `wire` compiler intrinsic. Compose layers explicitly using Effect's `Layer` API:

```ts
const AppLive = UsersLive.pipe(Layer.provide(DbLive), Layer.provideMerge(ConfigLive))
```

## What Was Proposed

`wire(UsersLive, DbLive, ConfigLive)` was a compiler intrinsic (inspired by ZIO's `ZLayer.make`) that inspected each argument's `Layer<Out, E, In>` type, topologically ordered layer dependencies, synthesized wiring code, and reported missing inputs (`EK3201`), duplicate outputs (`EK3202`), cycles (`EK3203`), and aliasing/storing the intrinsic (`EK3208`).

## Why It Was Denied

- **Type-directed code generation.** Emitted JavaScript depended on resolved checker types, violating VibeLang's syntax-directed translation rule ([compiler and tooling](../tooling/compiler-and-tooling.md)).
- **Call/intrinsic ambiguity.** `wire(…)` looks like an ordinary function call yet cannot be aliased, stored, or passed as a value.
- **No Effect equivalent.** Effect provides explicit `Layer.provide` / `Layer.provideMerge` / `Layer.mergeAll` combinators directly.
