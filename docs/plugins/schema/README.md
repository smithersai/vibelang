# `schema` plugin

Provides declarative, type-safe `effect/Schema` declarations for structs, aliases, serializable errors, serializable tagged unions, and RPC/worker-capable services, lowered through the `tsgo` `contentMappers` pipeline (with `.lang` meta-DSL support for declarative forms).

## Surface syntax

```ts
schema User { id: string; nickname?: string; role: "admin" | "member" }
schema Code = "root_missing" | "read_failed"
schema error NotFound { id: string }
schema data Shape { Empty; Circle { readonly radius: number } }
schema service Stats { summarize(values: readonly number[]): Summary!EmptySample }
import statsWorker from "./stats.vibe" with { type: "worker" }
```

## Lowering target

- `schema` lowers to `Schema.Struct` / `Schema.Literals` / `Schema.Union` / etc. paired with `type Name = typeof Name.Type`.
- `schema error` lowers to `Schema.TaggedError` / `Schema.TaggedErrorClass`.
- `schema data` lowers to `Schema.TaggedUnion` paired with `type Name = typeof Name.Type`.
- `schema service` lowers to an ordinary service paired with a generated `<Name>Rpcs` `RpcGroup` and `$worker(...)` / `Experimental.Rpc` stubs for worker imports.

## Specifications

- [`schema` declarations](schema-declarations.md) — struct and alias syntax, TypeScript type/mutability/optionality mapping, conservative reference admission, computed keys, and diagnostics (`EK1501`–`EK1505`, `EK2109`).
- [Serializable errors (`schema error`)](schema-errors.md) — `Schema.TaggedError` lowering, transport codecs, bodyless errors, `@throws {never}`, and `_tag`-preserving computed keys.
- [Serializable tagged unions (`schema data`)](schema-data.md) — `Schema.TaggedUnion` lowering, declaration emit, exhaustiveness integration, and diagnostics (`EK1601`–`EK1606`, `EK1502`–`EK1506`, `EK2109`).
- [`schema service` and worker imports](schema-services-and-workers.md) — RPC-capable services, `with { type: "worker" }` imports, `Experimental.Rpc`, lowering, and diagnostics (`EK5701`–`EK5703`).
- [`brand` and `where` on `schema`](schema-brand-where.md) — nominal brands and refinements on schema fields (from VIP-77).
- [`api` declarations](api-declarations.md) — first-class `export api Name { ... }` HTTP API declarations (from VIP-78).
