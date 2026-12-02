# Serializable errors (`schema error`)

- **Plugin:** `schema`
- **Feature:** Serializable errors (`schema error`)
- **Lowered via:** contentMapper (`Schema.TaggedErrorClass`)
- **Status:** Active
- **Origin:** migrated from VIP-29

## Specification

`schema error` combines [`error` declarations](../effect/error-declarations.md) with [`schema` field mapping](schema-declarations.md), lowered through the `tsgo` `contentMappers` pipeline:

```ts
// VibeLang
schema error NotFound { id: string }

// Lowered Effect TypeScript
class NotFound extends Schema.TaggedError<NotFound>()("NotFound", { id: Schema.String }) {}
```

### Encoding and transport semantics

Encoding and decoding use Effect's standard `Schema` API ([Effect modules in scope](../effect/effect-modules-in-scope.md)). The encoded representation follows the field codecs and is not implicit JSON serialization:

```ts
const encoded = try Schema.encodeEffect(NotFound)(err)
const back = try Schema.decodeUnknownEffect(NotFound)(encoded)
```

JSON, worker messages, and RPC transports must support the encoded representation—the declaration adds no implicit wire conversion. For example, `Schema.BigInt` encodes a `bigint` (which `JSON.stringify` cannot serialize), whereas `Schema.BigIntFromString` encodes a string:

```ts effect
import { Effect, Schema } from "effect"

class BigCount extends Schema.TaggedError<BigCount>()("BigCount", { count: Schema.BigInt }) {}
class JsonCount extends Schema.TaggedError<JsonCount>()("JsonCount", { count: Schema.BigIntFromString }) {}
const encodedBigCount = Schema.encodeSync(BigCount)(new BigCount({ count: 1n }))
const jsonTransportExit = Effect.runSyncExit(Effect.try({
  try: () => JSON.stringify(encodedBigCount), catch: (error) => error,
})) // Failure(TypeError): count is still a bigint
const encodedJsonCount = Schema.encodeSync(JsonCount)(new JsonCount({ count: 1n }))
const jsonRoundTripExit = Schema.decodeUnknownExit(JsonCount)(JSON.parse(JSON.stringify(encodedJsonCount)))
// Success(JsonCount({ count: 1n })); the encoded count was "1"
```

### Syntax and body rules

- `schema error Name { fields }` writes fields as TypeScript types mapped to `Schema` codecs per [`schema` declarations](schema-declarations.md).
- **Bodyless form:** `schema error Timeout` (with no braces) is allowed, matching `error Timeout`.
- **No syntactic ambiguity:** `schema error NotFound {` and the ordinary alias form `schema error = …` differ at the next token.
- **Body members:** Follow [`error` declaration rules](../effect/error-declarations.md): methods and getters are allowed; a constructor or `_tag` override is disallowed.
- **Constructor `@throws {never}`:** A generated `schema error` constructor carries `@throws {never}` as a static contract, like `error` and `data` constructors. A runtime validation failure at construction (effect 4.1.1 throws a plain `Error`) is treated as a defect, like any implicit throw inside `Effect.gen`.

### Referenced payload modifiers

`schema error` payload keys are effectively readonly even when no `readonly` modifier is written. Referenced schemas must therefore satisfy readonly decoded-key mutability, and required fields must satisfy required decoded-key optionality under [`schema` conservative reference admission](schema-declarations.md#referenced-schema-modifiers). Conflicting or unprovable flags are rejected; use an unmodified value schema instead. This check applies to effective field modifiers while keeping mutable nested values mutable.

### Computed keys and `_tag` preservation

- Computed field keys use native TypeScript runtime object-literal admission and evaluation, matching ordinary [`schema` declarations](schema-declarations.md#computed-keys). (Plain `error` payloads retain their separate erased TypeScript type-member counterpart.)
- A computed payload field key is rejected by the reserved-tag diagnostic unless its well-typed runtime property-key domain is proved to exclude `"_tag"`.
- Effective generic constraints and enum underlying values are taken into account; opaque primitive brands or refinements do not narrow a string's possible runtime keys. Genuine literal and template constraints in intersections are preserved, and every union component must exclude `"_tag"`.
- Known numeric and symbol domains, safe literal/template domains, and their brands are admitted; `never` has no key. `any`, `unknown`, and unresolved or unprovable domains are conservatively rejected.
- Accepted computed keys retain native evaluation and property order with no value unwrapping, decoder execution, or runtime tag guard. Ordinary TypeScript invalid-key rules remain independent, and native key admission does not imply transport compatibility.
