# `error` declarations

- **Plugin:** `effect`
- **Feature:** `error` declarations
- **Lowered via:** contentMapper (`Data.TaggedError`)
- **Status:** Active
- **Origin:** migrated from VIP-13

## Specification

```ts
// VibeLang
error NotFound { id: string }
error Timeout                                   // an error with no fields

// Lowered Effect TypeScript
class NotFound extends Data.TaggedError("NotFound")<{ readonly id: string }> {}
class Timeout extends Data.TaggedError("Timeout") {}

// Usage
throw new NotFound({ id })                      // in an effect function: fails with NotFound
fetchUser(id) catch (e) => match (e) { when NotFound: guest; }
```

### Semantics and lowering

- `error Name { fields }` lowers via `contentMapper` directly to Effect's `Data.TaggedError` class. The `_tag` is always `Name`, and every payload field is `readonly`.
- **Readonly payload fields (vs. `schema`):** An `error` mirrors `Data.TaggedError`, whose payload is `readonly` regardless of source modifiers—`{ id: string }` declares `readonly id: string`, and assigning `e.id` reports TypeScript's `TS2540`. By contrast, [`schema` declarations](../schema/schema-declarations.md) mirror written TypeScript mutability (`Schema.mutableKey(Schema.String)`). [`schema error`](../schema/schema-errors.md) payload keys are `readonly`, matching `error`.
- **Contextual keyword:** `error` is a contextual keyword recognized only on the same line as its declaration name, so `const error = …` and `catch (error)` remain valid.
- **Serialization:** Plain `error` extends `Data.TaggedError`, which is not JSON-serializable. Use [`schema error`](../schema/schema-errors.md) when serializable, Schema-backed errors are needed.
- **Cross-package tag matching:** Because [`match`](../match/match.md) tests `_tag` (like Effect's `catchTag`), two packages that both declare `error NotFound` match each other.

### Body restrictions and diagnostics

- **Allowed members:** Methods and getters are allowed in the body (for example, `get message() { return \`no user ${this.id}\` }`).
- **No `extends` or `_tag` override (`EK2117`):** An `error` declaration always extends `Data.TaggedError`. Both `extends` (`error UserNotFound extends NotFound { … }`) and overriding `_tag` are rejected with `EK2117`. Group related errors with a union type (`type LookupError = NotFound | Timeout`), because tagged errors match by `_tag` and subclassing would match two tags.
- **Disallowed members and generics:** Constructors, user-written `static` members, and setters are disallowed in `error` and `schema error` bodies. Type parameters (`error Invalid<T> { value: T }`) are also compile errors.
- **Computed payload keys and erasure:** Plain `error` payload fields are `Data.TaggedError`'s generic type argument and use native TypeScript `TypeLiteral` member checks. Expression shape matters as well as key type: an identifier or property access of type `number` can be admitted, while a call returning a literal, a parenthesized key, or an element access receives native `TS1170`. Admitted plain payload keys are erased at runtime—causing no runtime lookup, evaluation, or TDZ read—while declaration output retains the type. Actual runtime methods and getters keep TypeScript's normal computed-name evaluation. Admitted [`schema error`](../schema/schema-errors.md) field keys belong to the runtime Schema fields object and evaluate normally under its native key admission rules. See [Error declarations](../../design/src/003-failures.md#error-declarations).
- **Member diagnostic priority:** A getter, setter, or constructor rejected for an `effect` modifier receives the applicable function-modifier diagnostics without an extra error-body category diagnostic, for both `error` and `schema error`. In particular, `async effect get x() { }` reports both `EK0104` and `EK0105` (see [`effect` and `async` functions](effect-and-async-functions.md)). Other rejected members report the first applicable member rule, with the general category rule as the fallback.

## Prior art

Zig's `error{NotFound}`, Swift's `enum: Error`, Rust's `thiserror`, Effect's `Data.TaggedError`.
