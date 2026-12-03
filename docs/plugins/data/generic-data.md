# Generic `data` unions

- **Plugin:** `data`
- **Feature:** Generic `data` unions
- **Lowered via:** contentMapper (`Data.TaggedEnum.WithGenerics`)
- **Status:** Active
- **Origin:** migrated from VIP-28

## Specification

A [`data` declaration](data-declarations.md) may declare type parameters, lowered through the `tsgo` `contentMappers` pipeline to Effect's `Data.TaggedEnum.WithGenerics` pattern:

```ts
// VibeLang
data Outcome<A, E> { Ok { value: A }; Err { error: E } }

// Lowered Effect TypeScript
type Outcome<A, E> = Data.TaggedEnum<{ Ok: { value: A }; Err: { error: E } }>
interface $Outcome$Definition extends Data.TaggedEnum.WithGenerics<2> {
  readonly taggedEnum: Outcome<this["A"], this["B"]>
}
const Outcome = Data.taggedEnum<$Outcome$Definition>()
```

### Type parameter rules

- **Arity limit:** A generic `data` declaration may have up to 4 type parameters, matching Effect's `Data.TaggedEnum.WithGenerics` limit. Declaring more than 4 type parameters is a compile error that names the limit.
- **No constraints:** A type constraint on a generic `data` type parameter (for example, `data Box<A extends string>`) is a compile error (`EK2126`).
- **No defaults:** A default type argument on a generic `data` type parameter (for example, `data Box<A = string>`) is a compile error. Write type defaults on a separate `type` alias instead.
- **No syntactic ambiguity:** Generic type parameters follow the `data` declaration name directly, with no ambiguity against other TypeScript constructs.

### Hygienic helper naming

The generated `WithGenerics` interface helper receives a hygienic, non-reserved name rather than occupying a user-visible identifier. For `data Outcome<A>`, the helper is named `$Outcome$Definition`. If the enclosing module already declares that name, the plugin appends `$2`, `$3`, … and selects the first unused identifier.
