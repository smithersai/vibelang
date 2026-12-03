# `schema` declarations

- **Plugin:** `schema`
- **Feature:** `schema` declarations
- **Lowered via:** contentMapper (`effect/Schema`)
- **Status:** Active
- **Origin:** migrated from VIP-15

## Specification

The `schema` plugin lowers `schema` declarations through the `tsgo` `contentMappers` pipeline (with `.lang` meta-DSL support for declarative forms) into `effect/Schema` constants paired with their decoded TypeScript types.

```ts
// VibeLang
schema User { id: string; nickname?: string; role: "admin" | "member"; home: Address }
schema Code = "root_missing" | "read_failed"           // alias form

// Lowered Effect TypeScript
const User = Schema.Struct({
  id: Schema.mutableKey(Schema.String),
  nickname: Schema.mutableKey(Schema.optional(Schema.String)),
  role: Schema.mutableKey(Schema.Literals(["admin", "member"])),
  home: Schema.mutableKey(Address),
})
type User = typeof User.Type
const Code = Schema.Literals(["root_missing", "read_failed"])
type Code = typeof Code.Type
```

Decoding and encoding use Effect's standard `Schema` API (available via [Effect modules in scope](../effect/effect-modules-in-scope.md)):

```ts
const user = try Schema.decodeUnknownEffect(User)(input)   // fails with a SchemaError
```

### Syntax and type mapping

- `schema Name { fields }` and `schema Name = type` declare a `Schema` constant and its decoded type under one name.
- `schema` is a contextual keyword only when followed by its declaration name on the same line, with no syntactic ambiguity.
- Refinements and transformations stay ordinary `Schema` constants, which a field references directly (for example, `name: NonEmptyString`).
- Type mappings mirror TypeScript, mutability included (matching Effect 4.1.1):
  - Primitives → `Schema.String`, `Schema.Number`, `Schema.Boolean`, etc.
  - Single literal `"a"` → `Schema.Literal("a")`; union made solely of literals → `Schema.Literals([...])`.
  - General union → `Schema.Union([...])`.
  - `null` / `undefined` → `Schema.Null` / `Schema.Undefined`.
  - `T[]` → `Schema.mutable(Schema.Array(S))`; `readonly T[]` → `Schema.Array(S)`.
  - `[A, B]` → `Schema.mutable(Schema.Tuple([A, B]))`; `readonly [A, B]` → `Schema.Tuple([A, B])`.
  - `Record<K, V>` → `Schema.Record(K, Schema.mutableKey(V))`; `Readonly<Record<K, V>>` → `Schema.Record(K, V)`.
  - Nested object types → `Schema.Struct({ … })`, with `Schema.mutableKey` for mutable fields.
  - **Durable value types:** `Date`, `URL`, `RegExp`, `Uint8Array`, `Error`, `ReadonlySet<T>`, and `ReadonlyMap<K, V>` map per the [durable values schema mapping](../durable/durable-values.md#schema-mapping). `Set<T>` and `Map<K, V>` remain `EK2109` with a diagnostic note naming the read-only form. These names resolve to the TypeScript-library bindings via ordinary type lookup; a shadowing declaration supplies no schema.
  - Any type outside this mapping is a compile error (`EK2109`).

### Optional properties and `exactOptionalPropertyTypes`

The project's `exactOptionalPropertyTypes` setting controls mapped optional fields and tuple elements, matching TypeScript under the same configuration:

| Source optional field or tuple element | Setting off (default) | Setting on |
| --- | --- | --- |
| `name?: T` / `T?` | `Schema.optional(S)`: missing or present `undefined` | `Schema.optionalKey(S)`: missing only |
| `name?: T \| undefined` / `(T \| undefined)?` | `Schema.optional(S)` | `Schema.optional(S)` |

- An optional field or tuple element maps explicit top-level `undefined` union arms through `Schema.optional`, preserving the underlying codec type (`name?: string | undefined` lowers to `Schema.optional(Schema.String)`). Required positions retain explicit `undefined` arms.
- This rule applies to ordinary schemas, [`schema error`](schema-errors.md), [`schema data`](schema-data.md), and nested mappings. `Schema.mutableKey` stays outside the optional wrapper.
- Native [`data`](../data/data-declarations.md) payloads follow TypeScript's optional-property types directly. Without `exactOptionalPropertyTypes`, programs needing `Schema.optionalKey` write Effect's schema directly.

### Mapped generic bindings

The generic built-ins `Array<T>`, `ReadonlyArray<T>`, `Record<K, V>`, and `Readonly<T>` refer to the corresponding TypeScript-library type bindings selected by ordinary type lookup and alias resolution, not by spelling. A local or imported type binding can shadow a library type; a value-only binding does not replace the separate library type binding. When the resolved binding is not a mapped built-in, normal Schema-value lookup and arity rules apply; a reference with no suitable Schema value reports `EK2109` (declare a schema or name a `Schema` value). Arbitrary user type aliases are not expanded, and generic `schema` declarations are not admitted. The array syntax `T[]` and `readonly T[]` remains independent of any written `Array` binding. See [Shadowing mapped built-ins](../../design/src/006-data.md#shadowing-mapped-built-ins).

### Referenced schema modifiers

Referenced schemas preserve source modifier promises through conservative admission:

- A required source field, a required fixed tuple position (before or after rest), or a required `Record` value position requires the referenced schema's inferred decoded-key optionality to be required.
- An effectively readonly field or readonly `Record` value position requires readonly decoded-key mutability.
- Resolved schema flags are checked through aliases at the mapped occurrence (not by constructor spelling). Conflicting or unprovable flags are rejected by the field-mapping rules; use an unmodified value schema and write modifiers on the source occurrence.
- Admission applies recursively in nested mappings. Writable fields/records and optional source occurrences retain their normal mappings, and encoded/constructor-input defaults retain Effect's behavior.
- `schema error` payload keys are effectively readonly even without a written `readonly` (shallow key readonlyness, not deeply readonly decoded values). See [Data chapter's mapping](../../design/src/006-data.md#schema-declarations).

### Computed keys

Computed keys use native TypeScript runtime object-literal grammar and property-key type checks for the `Schema` fields object, including admitted calls, parentheses, and element access. Each key evaluates once in native property order, preserving getters, coercion, TDZ, thrown values, and source-context throw checks. The public type is inferred from the actual `Schema` value rather than a synthetic type literal containing a key call. Reference modifiers and special-property-name rules retain their normal meaning.

### Written schema type companions

For either ordinary `schema X` form, a single written, nongeneric `type X = typeof X.Type` in the same scope replaces the synthesized alias, in either source order. Its type query resolves to that schema value. Each declaration preserves its own JSDoc, order, and export status as on a native constant/type pair, under native comment and visibility emit options. Other type-name collisions remain errors.

### Diagnostics

| Code | Rule |
| --- | --- |
| `EK1501` | Direct `export default schema S …` is disallowed. Declare `S` and write `export { S as default }`. |
| `EK1502` | Type parameters on a `schema` declaration are disallowed. Use an ordinary generic TypeScript factory function. |
| `EK1503` | Incomplete ordinary `schema` declaration missing its required body or alias form. Recovery does not synthesize an empty struct. (Bodyless `schema error` follows [serializable errors](schema-errors.md).) |
| `EK1505` | Member of an ordinary `schema` body that is not a `Field`. |
| `EK2109` | Unsupported field type or reference with no suitable `Schema` value (including mutable `Set<T>` and `Map<K, V>`). |

## Prior art

Effect's `Schema.Struct`, Zod's `z.object`, Pydantic models.
