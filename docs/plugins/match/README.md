# `match` plugin

Provides TC39 pattern matching (`match`, `async match`, and `is` expressions) with syntax-directed lowering and compile-time exhaustiveness checking (`EK4701`).

## Surface syntax

```ts
match (value) {
  when NotFound: guest;
  when Option.Some(let v): v;
  when DbError and if (retryable): reconnect();
  default: fallback;
}

if (input is { _tag: "Sent", let tracking }) { ... }
```

## Lowering target

- **Syntax-directed lowering** through `tsgo` `contentMappers`: lowers `match` expressions to ordered `if` tests terminating in `$noMatch()` (throwing `new TypeError()`), with no type-directed `$assertMatch` codegen.
- **Compile-time exhaustiveness (`EK4701`):** Checked via `checkFile`/`queryType` over finite literal, boolean, enum, `data`, `error`, `Option`/`Exit`/`Result`, and literal-discriminated object unions without altering runtime emission.

## Specifications

- [`match` expressions and exhaustiveness checking](match.md) — grammar, `async match`, custom matchers and retained Effect fixed checks, exhaustiveness (`EK4701`), narrowing, lexical binding homes, and diagnostics (`EK0702`–`EK0707`).
- [TC39 pattern matching pinned snapshot](tc39-pattern-matching/README.md) — vendored TC39 proposal commit and reconciliations with the upstream draft.
