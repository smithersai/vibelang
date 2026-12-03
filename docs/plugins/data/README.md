# `data` plugin

Provides tagged-union (`data`) declarations for immutable discriminated sums in VibeLang, lowered through the `tsgo` `contentMappers` pipeline (with `.lang` meta-DSL support for declarative forms).

## Surface syntax

```ts
data Delivery { Waiting; Sent { tracking: string }; Rejected { reason: string } }
data Outcome<A, E> { Ok { value: A }; Err { error: E } }
```

## Lowering target

- Non-generic `data` lowers to `type Name = Data.TaggedEnum<{ … }>` paired with `const Name = Data.taggedEnum<Name>()`.
- Generic `data` (up to 4 type parameters) lowers to `Data.TaggedEnum<{ … }>`, a hygienic `$Name$Definition extends Data.TaggedEnum.WithGenerics<N>` interface, and `Data.taggedEnum<$Name$Definition>()`.

## Specifications

- [`data` declarations (tagged unions)](data-declarations.md) — syntax, variant rules, payload erasure, pattern matching on `_tag`, and diagnostics (`EK1602`–`EK1606`).
- [Generic `data` unions](generic-data.md) — type parameter limits (up to 4), constraint/default restrictions (`EK2126`), and hygienic helper naming.
