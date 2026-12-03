# `syntax` plugin

Provides general-purpose TC39 syntax extensions in VibeLang—the Hack pipe operator (`|>`) and inline TypeScript `module` declarations—lowered through the `tsgo` `contentMappers` pipeline.

## Surface syntax

```ts
const n = fetchUser(id) |> retry(%, policy) |> timeout(%, "1 second")

module parse {
  /** @throws {RangeError} */
  export function port(raw: string): number {
    const n = Number(raw)
    if (!Number.isInteger(n) || n < 1 || n > 65535) throw new RangeError(`bad port: ${raw}`)
    return n
  }
}
import { port } from parse
```

## Lowering target

- `|>` lowers to nested expressions evaluating each `%` topic once in source order without hoisting temporaries across branches or short-circuits.
- `module name { … }` projects each body as a virtual `.ts` (or `.tsx` in `.vibex`) external module via `contentMappers` and emits a sibling JS/declaration file (`<basename>.<encoded>.js` / `.d.ts`) imported by the parent module.

## Specifications

- [The pipe operator `|>`](pipe.md) — evaluation semantics, arrow-boundary rules, and `EK2301`.
- [TC39 pipe operator pinned snapshot](tc39-pipeline-operator/README.md) — vendored TC39 Hack pipe proposal commit and grammar reconciliations.
- [`module` declarations (TypeScript inside `.vibe`)](module-declarations.md) — inline TypeScript module bodies, extraction equivalence, `@throws` boundary, canonical emit naming, tooling, and diagnostics (`EK4001`–`EK4009`).
- [Compile-time checked `sql` tagged templates](typesafe-sql.md) — `sql`...`` queries checked against the schema (from VIP-80).
- [Native FFI (`vibe:ffi` and `foreign`)](native-ffi.md) — zero-dependency multi-language native FFI (from VIP-81).
