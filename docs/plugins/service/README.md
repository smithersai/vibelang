# `service` plugin

Provides declarative service keys (`service`) and scoped dependency injection blocks (`provide`), lowered through the `tsgo` `contentMappers` pipeline (with `.lang` meta-DSL support for declarative forms).

## Surface syntax

```ts
service Users {
  find(id: string): User!NotFound
}

provide AppLive, Users = testUsers {
  const user = try (try Users).find(id)
}
```

## Lowering target

- `service` lowers to a `Context.Service` / `ServiceMap.Service` class (or `Context.Reference` when `static readonly defaultValue` is declared) with a derived or explicit runtime key.
- `provide` lowers to `yield* Effect.provide(Effect.gen(function* () { … }), [...])`, converting `Key = value` entries to `Layer.succeed(Key, value)`.

## Specifications

- [`service` declarations](service-declarations.md) — body and type-annotation forms, derived/explicit keys, `defaultValue`, recursive shapes, misuse diagnostics (`EK0902`, `EK0906`–`EK0907`, `EK3001`–`EK3005`), and transitional warnings (`EK4854`–`EK4855`).
- [`provide` blocks](provide.md) — provider syntax, contextual keyword and line-break rules (`EK1201`–`EK1202`), and transparent block completion semantics.
