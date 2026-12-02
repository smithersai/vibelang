# Durable values

- **Plugin:** `durable`
- **Feature:** Durable values
- **Lowered via:** contentMapper + `checkFile`/`queryType`
- **Status:** Active
- **Origin:** migrated from VIP-44

## Summary

**One sentence.** A value crosses a durable boundary through its Schema: a fixed pipeline gives it an identity, and an injected serializer decides how it is stored and sent.

**One paragraph.** A durable system does three things with a value: it saves it to a journal, hashes it into a cache key or run id, and sends it to another machine. This specification defines which values can cross a durable boundary and how. It adds no surface syntax. The `durable` plugin inspects boundary types via `checkFile` + `queryType`, derives a Schema from the declared types, and lowers calls via `transformEmit` to `@smthrs/canonical`, `@smthrs/keys`, and Effect's `RpcSerialization`. [`schema` declarations](../schema/schema-declarations.md) support `Date`, `URL`, `RegExp`, `Uint8Array`, `Error`, `ReadonlySet`, and `ReadonlyMap`, covering the types `superjson` supports without depending on `superjson`.

## Specification

A durable boundary is any input, output, or error of a `task` or `workflow`, and any payload, result, or error of an Rpc. `task` and `workflow` declarations are specified in [`task` and `workflow` declarations](tasks-and-workflows.md).

```ts
schema Order { id: string; at: Date; cents: bigint; tags: ReadonlySet<string> }
schema Receipt { id: string }
schema error Declined { reason: string }

task Charge {
  effect call(order: Order): Receipt!Declined { ... }
}
```

Every type at a durable boundary must have a schema form under [`schema` declarations](../schema/schema-declarations.md). A type with no schema form reports `EK2109`, the same diagnostic `schema` declarations report. Errors follow the same rule because a journal replays recorded failures. `PlatformError` has no codec, so a task maps it to a `schema error` before returning.

## Schema mapping

Each row maps a TypeScript type to its Effect Schema form, extending the base type mapping in [`schema` declarations](../schema/schema-declarations.md):

| Type | Schema | JSON form | Baseline status |
| --- | --- | --- | --- |
| `bigint` | `Schema.BigInt` | `"12345"` | Base mapping |
| `undefined` | `Schema.Undefined` | `null` | Base mapping |
| `Date` | `Schema.Date` | `"1970-01-01T00:00:00.000Z"` | Previously `EK2109` |
| `URL` | `Schema.URL` | `"https://x.dev/a"` | Previously `EK2109` |
| `RegExp` | `Schema.RegExp` | `{"source":"a.b","flags":"gi"}` | Previously `EK2109` |
| `Uint8Array` | `Schema.Uint8Array` | `"AQI="` | Previously `EK2109` |
| `Error` | `Schema.Defect().pipe(Schema.refine((u): u is Error => u instanceof Error))` | `{"name":"Error","message":"boom"}` | Previously `EK2109` |
| `ReadonlySet<T>` | `Schema.ReadonlySet(S)` | An array | Previously `EK2109` |
| `ReadonlyMap<K, V>` | `Schema.ReadonlyMap(K, V)` | An array of pairs | Previously `EK2109` |

`Set<T>` and `Map<K, V>` remain `EK2109`, with a diagnostic note naming the read-only form. Effect has no mutable `Set` or `Map` schema, and `schema` mappings mirror TypeScript mutability. Supporting mutable forms later is backwards-compatible.

These names refer to the standard TypeScript-library bindings resolved by ordinary type lookup, matching how mapped generics work in [`schema` declarations](../schema/schema-declarations.md). A shadowing local declaration supplies no schema.

```ts
// VibeLang source
schema Order { id: string; at: Date; tags: ReadonlySet<string> }

// Lowered Effect TypeScript
const Order = Schema.Struct({
  id: Schema.mutableKey(Schema.String),
  at: Schema.mutableKey(Schema.Date),
  tags: Schema.mutableKey(Schema.ReadonlySet(Schema.String)),
})
type Order = typeof Order.Type
```

## Identity is fixed

Identity decides what counts as the same input. The durable engine derives execution identity in `flow/src/Flow/ExecutionIds.ts`:

```ts
// fragment
Schema.encodeEffect(Schema.toCodecJson(flow.payloadSchema))(payload).pipe(
  Effect.flatMap((encoded) => Schema.decodeUnknownEffect(DerivedKey)(encoded))
)
```

`DerivedKey` serializes through `Canonical` (RFC 8785) and hashes with SHA-256. The `durable` plugin lowers calls to the same pipeline with one added step:

```ts
import { sortCollections } from "@smthrs/canonical"
import { DerivedKey } from "@smthrs/keys"

const snapshot = <S extends Schema.Top>(schema: S, value: S["Type"]) =>
  Schema.encodeEffect(Schema.toCodecJson(schema))(sortCollections(value))

const identity = (encoded: unknown) =>
  Schema.decodeUnknownEffect(DerivedKey)(encoded)
```

The sorting step is required because `Schema.ReadonlySet` encodes in insertion order, and `Canonical` sorts object keys while preserving array order:

```ts
spawn Release(new Set(["a", "b"]))
spawn Release(new Set(["b", "a"]))   // equal inputs, so this joins the first run
```

- `sortCollections` copies a value with each `Set`'s entries and each `Map`'s entries in sorted order, at every depth.
- Entries are ordered by a stable text rank of their sorted value, compared in UTF-16 code units. A `Map` orders by key.
- Arrays keep their order, because array order is meaningful.
- `Canonical` already sorts object keys, so `sortCollections` does not need to.
- A durable call hands `call` the value decoded from `snapshot`. The hash therefore covers exactly what the body sees.
- An encoding failure at a durable call is a defect, matching how `flow/src/Interpreter.ts` treats a payload. An invalid `Date` has no encoding, so it fails as a defect.
- Identity never goes through `RpcSerialization`.

[`task` and `workflow` declarations](tasks-and-workflows.md) combine this hash with a declaration address to form run ids and cache keys.

## Representation is injected

Stored and sent bytes go through Effect's `RpcSerialization`, the same service Rpc uses. It is Effect's equivalent of tRPC's `transformer`, and it receives the Schema.

```ts
// fragment
export class RpcSerialization extends Context.Service<RpcSerialization, {
  makeUnsafe(): Parser
  readonly contentType: string
  readonly includesFraming: boolean
  readonly codecFor: CodecFor
}>()("effect/rpc/RpcSerialization") {}
```

```ts
provide RpcSerialization.layerNdjson {
  try Release(source)
}
```

```text
value ─ sortCollections ─┬─ toCodecJson ─ Canonical ─ SHA-256 ─► identity        fixed
                         └─ RpcSerialization ───────────────────► journal, wire  injected
```

- The default is `RpcSerialization.layerJson`.
- A project can provide any implementation of the service, including one built on `superjson`.
- Rpc messages are not hashed, so they are not sorted. They stay as Effect Rpc sends them.
- A type-specific codec is an ordinary Schema with its own codec, covering what `superjson`'s `registerCustom` does.

### Stored values

A stored value is an Rpc frame: a result is an `Exit` frame, and an input is a `Request` frame. `Parser` is built over Rpc's message schema, so a bare record fails on four of Effect's six serializers, whereas a frame works on all six.

```ts
// fragment
const encodeExit = (s, schema, exit) =>
  bytes(s.makeUnsafe().encode({
    _tag: "Exit",
    requestId: "0",
    exit: Schema.encodeSync(s.codecFor(schema))(exit)
  }))

const decodeExit = (s, schema, bytes) => {
  const [frame] = s.makeUnsafe().decode(bytes)
  return Schema.decodeUnknownSync(s.codecFor(schema))(frame.exit)
}
```

`requestId` stays fixed, so equal values produce equal bytes. Each journal entry records its `contentType`, and a reader table maps that content type to a serializer:

| `contentType` | Serializer |
| --- | --- |
| `application/json` | `RpcSerialization.json` |
| `application/x-ndjson` | `RpcSerialization.ndjson` |
| `application/vnd.effect.rpc+schema-binary` | `RpcSerialization.layerSchemaBinary()`, default mode |

- A serializer can be used for storage only if its `contentType` is unique in the table. Providing one that collides is refused when the layer is built.
- `jsonRpc` shares `application/json` with `json`, and fingerprinted binary shares a content type with default binary. Neither can be used for storage, though both still work on the wire.
- Fingerprinted binary is also refused for storage because it rejects any schema change, even an added optional field.
- A custom serializer adds a row with its own `contentType`. It must round-trip Rpc frames, and its row must remain registered for as long as any journal entry uses it.
- New writes use the current serializer. Old entries stay as written, so swapping serializers requires no migration.
- Binary output is a view into a shared arena, so a store copies the bytes before keeping them.

## Plugin lowering and type checking

Durable value validation and lowering are implemented as a composable TypeScript language plugin using the `tsgo` `contentMappers` pipeline (`checkFile` + `queryType` to verify boundary types and report `EK2109`, and `transformEmit` to emit derived schemas and serialization calls):

| VibeLang construct | Lowered output |
| --- | --- |
| A `schema` field of a type in the mapping table | That row's Effect Schema |
| A `call`'s parameters | A `Schema.Struct` keyed by parameter name, in the form of Rpc payload fields |
| A `call`'s return type | Its success Schema |
| A `call`'s error type | Its error Schema |
| A durable call | `snapshot`, then `identity` where a run id or cache key hash is needed |
| `provide RpcSerialization.layerX { }` | An ordinary [`provide`](../service/provide.md), unchanged |

## Durable engine integration

| Where | Change | Why | Layer |
| --- | --- | --- | --- |
| `@smthrs/canonical` | Add `sortCollections` | Canonical ordering for `Set` and `Map` values | Values |
| `@smthrs/flows`, `flow/src/Flow/ExecutionIds.ts` | Call `sortCollections` before encoding | Prevents equal `Set`s from deriving different run ids | Values |
| `@smthrs/flows`, each other site that hashes a payload (e.g., `childExecutionId` in `flow/src/Interpreter.ts`) | Route through one shared function | Single hashing rule so no site can skip sorting | Values |
| `@smthrs/keys` | None | Reused as-is | Values |
| `@smthrs/canonical`, `Canonical` | None | Reused as-is | Values |
| `@smthrs/flows`, `flow/src/Action/make.ts` | Move stored results from fixed `Schema.toCodecJson` to `RpcSerialization.codecFor` | Injected storage representation | Stores |
| `@smthrs/flows`, `engine/src/FlowEngine/layerMemory.ts` | Sort inside `snapshot` copies through `makeEffect` | Body must see the exact value that was hashed | Tasks |
| Engine build tooling | Replace `Schema.declare` references in payloads with values that have a JSON codec | `layerMemory.ts` copies through `makeEffect`; durable boundaries require a JSON codec | Tasks |

## Differences from superjson

| Value | `superjson` | Durable values | Why |
| --- | --- | --- | --- |
| `-0` | Kept | Becomes `0` | Effect's JSON codec |
| Cycles, shared references | Kept | Refused or copied | `Canonical` refuses cycles because hashing requires a tree |
| Type tags | Stored in `meta` | Not stored | The Schema already knows each type |

tRPC needs `meta` because its types are erased at runtime. A durable boundary has a Schema on both sides.

## Alternatives considered

- **A new `Codec` service.** Rejected because `RpcSerialization` already is that service and Effect Rpc already uses it.
- **Identity through the injected codec.** Rejected. Swapping codecs would change every run id, causing the same input to start a second run and potentially charge twice.
- **Hash the bytes as they are.** Rejected. Equal sets with different insertion order would start two runs.
- **Refuse `Set` and `Map` at durable boundaries.** Rejected. It adds friction, and converting via `Array.from(set)` reintroduces insertion-order nondeterminism.
- **Sort for the hash only.** Rejected. The body could then observe an iteration order the hash did not cover.
- **Make `superjson` the default.** Rejected. It adds a dependency and stores type tags that a Schema makes unnecessary.

## Verification notes

Verified against `effect` 4.1.1:

- All eight `superjson`-equivalent types round-trip through `Schema.toCodecJson`, with `Error` through `Schema.Defect`.
- Hashing through `Schema.toCodecJson` and `Canonical` produces distinct hashes for equal `Set`s and `Map`s across 10 shapes (including a `Set` inside a struct, an array, a `Map`, and a `Schema.Class`). With `sortCollections`, all 10 produce a single hash.
- Records with different key order already hash identically because `Canonical` sorts object keys.
- Arrays with different element order keep distinct hashes, and a decoded snapshot iterates collections in sorted order.
- Every Schema in the mapping table type-checks as a named constant in a `schema` field; mutable `Set<string>` continues to report `EK2109`.
- All six Effect serializers round-trip Rpc `Exit` frames, while four of them fail on bare records.
- A registry keyed by `contentType` rejects colliding pairs (`json`/`jsonRpc` and default/fingerprinted binary).
- On a SQLite journal, a JSON process can crash, a binary process can replay its entry and write a binary entry, and a JSON process can subsequently read both.

## Open questions

1. Whether `sortCollections` should walk the Schema instead of the runtime value for a class that stores fields outside its own enumerable properties.

## Related specifications

- [`schema` declarations](../schema/schema-declarations.md): base TypeScript-to-Effect-Schema mapping and `EK2109`.
- [`task` and `workflow` declarations](tasks-and-workflows.md): durable boundaries and run identity.
- [`Experimental.Durable`](std-durable.md): durable engine, journal, and step cache.
