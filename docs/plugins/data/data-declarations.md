# `data` declarations (tagged unions)

- **Plugin:** `data`
- **Feature:** `data` declarations (tagged unions)
- **Lowered via:** contentMapper (`Data.TaggedEnum` + `Data.taggedEnum`)
- **Status:** Active
- **Origin:** migrated from VIP-16

## Specification

The `data` plugin lowers `data` declarations through the `tsgo` `contentMappers` pipeline (with `.lang` meta-DSL support for declarative forms) into Effect's `Data.TaggedEnum` type and `Data.taggedEnum` constructors.

```ts
// VibeLang
data Delivery { Waiting; Sent { tracking: string }; Rejected { reason: string } }
const d = Delivery.Sent({ tracking: "1Z" })
match (d) { when { _tag: "Sent", let tracking }: tracking; default: "none"; }

// Lowered Effect TypeScript
type Delivery = Data.TaggedEnum<{ Waiting: {}; Sent: { tracking: string }; Rejected: { reason: string } }>
const Delivery = Data.taggedEnum<Delivery>()
```

### Syntax and semantics

- `data Name { Variant; Variant { fields } }` declares Effect's `Data.TaggedEnum` type and its `Data.taggedEnum` constructors under one name.
- **Zero variants:** `data Empty {}` is allowed and lowers to an empty `Data.TaggedEnum`.
- **Generic unions:** Up to 4 type parameters are supported; see [generic `data` unions](generic-data.md).
- **Contextual keyword:** `data` is a contextual keyword only when followed by a declaration name on the same line, so `const data = …` remains valid TypeScript.
- **No dot-method dispatch:** Operations on `data` values use standard module functions and the [`|>` pipe operator](../syntax/pipe.md) rather than receiver-type dot-method dispatch.

### Pattern matching

Variants are matched with TC39 object patterns on `_tag` (see [`match`](../match/match.md)). In the pinned TC39 pattern-matching grammar, a bare key such as `{ tracking }` only tests that the property exists; binding the value requires `let tracking` (shorthand for `tracking: let tracking`). Variant constructors receive no custom matchers. Compile-time exhaustiveness checking (`EK4701`) runs via `checkFile`/`queryType` and never alters runtime matching.

### Payload key admission and erasure

- Payload fields follow ordinary TypeScript type-member computed-name checks. Duplicate members retain native TypeScript checking and merging.
- A broad entity-name key can form an index signature, while a dynamic expression can still report `TS1170`; a `PropertyKey` result alone is not an admission proof.
- Payload types are erased at emit time, so computed key expressions introduce no runtime lookup, call, or TDZ read when a `data` type is declared or constructed. Separate value declarations retain normal evaluation.
- The generated `Data.TaggedEnum` constraint rejects any payload member that conflicts with `_tag`.

### Diagnostics

| Code | Rule |
| --- | --- |
| `EK1602` | Variant names `$is` and `$match` are reserved for Effect's helpers (including in generic `data` declarations). Rename the variant and its resolved references; all other variants retain the exact `Data.taggedEnum` constructors. |
| `EK1603` | Direct `export default data D { … }` is disallowed. Declare `D` and write `export { D as default }`. |
| `EK1604` | Incomplete `data` declaration missing its required variant body. An explicitly written empty body (`data Empty {}`) is admitted; recovery does not synthesize one. |
| `EK1606` | Malformed `data` variant or a payload member that is not a `Field`. (`EK1601` through `EK1605` retain their specific triggers.) |

## Prior art

Rust and Swift enums with payloads, Kotlin sealed classes, Effect's `Data.TaggedEnum`.
