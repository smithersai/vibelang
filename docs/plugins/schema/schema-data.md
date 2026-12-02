# Serializable tagged unions (`schema data`)

- **Plugin:** `schema`
- **Feature:** Serializable tagged unions (`schema data`)
- **Lowered via:** contentMapper (`Schema.TaggedUnion`)
- **Status:** Active
- **Origin:** migrated from VIP-74

## Specification

`schema data Name { VariantA; VariantB { field: Type } }` is the serializable twin of [`data`](../data/data-declarations.md), parallel to how [`schema error`](schema-errors.md) is the serializable twin of [`error`](../effect/error-declarations.md). It is lowered through the `tsgo` `contentMappers` pipeline to Effect 4's `Schema.TaggedUnion`.

### Syntax

```vibe
export schema data Shape {
  Empty
  Circle { readonly radius: number }
  Rectangle { width: number; height?: number }
}
```

- `schema data Name` uses the same two-word introducer rule as `schema error Name` and `schema service Name`: `schema`, `data`, and `Name` appear on the same line without line breaks between them. `schema data { … }` and `schema data = T` continue to declare an ordinary `schema` named `data`.
- Variants follow [`data` declaration](../data/data-declarations.md) syntax (`Name` or `Name { fields }`), separated by `;`, `,`, or line breaks.
- Variant fields follow [`schema` field mapping](schema-declarations.md) (`readonly` stays immutable, writable fields wrap in `Schema.mutableKey`, `?` maps to `Schema.optional` or `Schema.optionalKey` under `exactOptionalPropertyTypes`, and nested primitives, arrays, records, unions, and schema references map identically to `schema`).
- `export schema data Name { … }` exports both the `Schema.TaggedUnion` constant and its `typeof Name.Type` type companion.

### Lowering and declaration output

```ts effect
export const Shape = Schema.TaggedUnion({
  Empty: {},
  Circle: { radius: Schema.Number },
  Rectangle: {
    width: Schema.mutableKey(Schema.Number),
    height: Schema.mutableKey(Schema.optional(Schema.Number)),
  },
})
export type Shape = typeof Shape.Type
```

- Lowers directly to Effect 4's `Schema.TaggedUnion({ ... })` plus `type Name = typeof Name.Type`, preserving full compatibility with Effect 4 `Schema.TaggedUnion` (`.cases`, `.guards`, `.isAnyOf`, `.match`, `.matchOrElse`, `Schema.decodeUnknownEffect`, `Schema.encodeEffect`) and `@effect/ui` models/messages.
- Every variant's decoded type carries a literal `_tag` discriminant, so [`match`](../match/match.md) compile-time exhaustiveness checking (`EK4701`) works automatically with `when { _tag: "Variant", ... }`.
- Declaration emit (`.d.ts` and `.d.vibe.ts`) emits `export declare const Name: Schema.TaggedUnion<...>;` followed by `export type Name = typeof Name.Type;`.

### Static rules and diagnostics

| Mistake | Code |
| --- | --- |
| A variant field named `_tag` | `EK1601` |
| `export default schema data Name { … }` | `EK1603` |
| Missing variant body (`schema data Name`) | `EK1604` |
| Missing separator between variants | `EK1605` |
| Invalid variant name or parenthesized payload (`Variant(x: number)`) | `EK1606` |
| Type parameters (`schema data Name<T> { … }`) | `EK1502` |
| Missing separator between variant fields | `EK1504` |
| Non-field member inside a variant body (e.g., a method) | `EK1505` |
| Ambient `declare schema data Name { … }` | `EK1506` |
| Unsupported field type or non-schema reference | `EK2109` |

## Motivation

Effect 4 and `@effect/ui` applications frequently define serializable discriminated unions (messages, API responses, persisted state machines). `schema data` completes the 2×2 matrix (`error` / `schema error`, `data` / `schema data`, `service` / `schema service`) with zero new runtime helpers, eliminating manual `Schema.TaggedUnion` and companion type boilerplate.
