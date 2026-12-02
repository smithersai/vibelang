# `service` declarations

- **Plugin:** `service`
- **Feature:** `service` declarations
- **Lowered via:** contentMapper (`ServiceMap.Service`)
- **Status:** Active
- **Origin:** migrated from VIP-9

## Specification

The `service` plugin lowers `service` declarations through the `tsgo` `contentMappers` pipeline (with `.lang` meta-DSL support for declarative forms) into Effect's service key classes and `Context.Reference` defaults.

```ts
// VibeLang
service Users {
  find(id: string): User!NotFound
}

// Lowered Effect TypeScript
class Users extends Context.Service<Users, {
  find(id: string): Effect.Effect<User, NotFound>
}>()("@acme/app/src/users#Users") {}
```

### Declaration forms

- `service Name { members }` declares a service whose shape is the body's member contract. An `abstract class` is not a service.
- `service Name: Type { … }` supplies the exact whole shape from `Type` (including non-object types). Its required body admits only `static readonly key` and `static readonly defaultValue`; any other member reports `EK0902`. `Type` is passed directly to `Context.Service<Name, Type>` (or `Context.Reference<Type>` when a default is present), preserving its name and modifiers, and `Name.Shape` resolves directly to `Type` without an added helper or namespace.
- **Two types:** `Users` is the service identifier (appearing in the Effect requirements channel `R`), while `Users.Shape` is the implementation shape (`Context.Service.Shape<typeof Users>`).
- **Member types:** Bodyless `service` members may declare any return type—Effect or plain—matching `Context.Service`. Because members have no bodies, contracts are written out following TypeScript interface rules: under `noImplicitAny`, `read()` reports `TS7010` and an untyped property reports `TS7008`; with `noImplicitAny` off, they take implicit `any`. An explicit `read(): any` is valid under strict checking.
- Before its first release, VibeLang ships no quick fixes or codemods of its own; TypeScript's built-in code fixes remain available.

### Service keys

- Each service's runtime identity key is derived from its package, file path, and name.
- A service may specify an explicit key instead via `static readonly key = "app/Users"`.
- A duplicate key anywhere in the program is a compile error (`EK3001`).
- **Outside a package or inside a function/block:** No automatic key is derived for a `service` outside any package or declared inside a function or block; omitting `static readonly key` there is a compile error requiring an explicit key.

### Default implementations (`defaultValue`)

Declaring `static readonly defaultValue` with type `() => Shape` lowers the service to a `Context.Reference`. Callers do not have to provide it, and providing a layer overrides the default:

```ts
service Flags {
  static readonly defaultValue = () => ({ newCheckout: false })
  newCheckout: boolean
}
// Context.Reference<{ newCheckout: boolean }>("…#Flags", { defaultValue: () => ({ newCheckout: false }) })
```

- **Initializer context:** The `static readonly defaultValue` initializer evaluates in a source class-field context outside enclosing Effect execution and `fork`/`join` reservation. `try e` inside the initializer reports `EK0501`—compute an Effect-based factory in the enclosing permitted body first and assign it. An ordinary `join(...)` helper call remains ordinary. Eager once-only declaration evaluation, source order, bindings/TDZ, cold enclosing bodies, and eager throw checks are preserved. The emitted options object grants no extra source permission or runtime wrapper, and the factory must still have type `() => Shape`.

### Recursive shapes, local services, and generic capture

- **Recursive member shapes:** The written member shape is declared under a private type alias before constructing the service key. Inside the service's own shape, `S.Shape` denotes that alias directly so recursive members do not project through the not-yet-constructed `typeof S`; outside the shape, `S.Shape` denotes `Context.Service.Shape<typeof S>`. This applies to both class services and defaulted `Context.Reference` services by resolved service identity (not spelling), across all admitted scopes including functions and blocks, and creates no runtime namespace or `Shape` property.
- **Local services:** Outside its own shape, a service declared inside a function or block has no `S.Shape` projection; write `Context.Service.Shape<typeof S>`.
- **Outer generic capture (`EK3005`):** Generic services (`service Repo<T> { … }`) and any resolved written `Shape` contract that depends on a free type parameter from an enclosing scope are rejected so erased type arguments cannot specialize a single runtime key. Checking follows aliases, constraints, defaulted type arguments, and callable thrown contracts. Member-local generic parameters are allowed when their contracts do not depend on outer parameters, and a concrete parameter-independent shape inside a generic function remains allowed.

```vibe es
service NodeKey { static readonly key = "test/NodeKey"; next?: NodeKey.Shape }
function bad<T>() {
  service Store { static readonly key = "test/Store"; value: T } // expect-error: EK3005; the Shape depends on outer T
  return Store
}
service Fixed { static readonly key = "test/Fixed"; identity<T>(value: T): T }
```

```ts effect
import { Context, Effect, Layer } from "effect"
type NodeKeyShape = { next?: NodeKeyShape }
class NodeKey extends Context.Service<NodeKey, NodeKeyShape>()("test/NodeKey") {}
type NodeImplementation = Context.Service.Shape<typeof NodeKey>
const implementation: NodeImplementation = { next: {} }
const recursiveShapeExit = Effect.runSyncExit(Effect.provide(
  Effect.gen(function* () { const node = yield* NodeKey; return node.next !== undefined }),
  Layer.succeed(NodeKey, implementation)
)) // Success(true)
type RefShape = { next?: RefShape }
const Ref = Context.Reference<RefShape>("test/Ref", { defaultValue: () => ({}) })
type RefImplementation = Context.Service.Shape<typeof Ref>
const refImplementation: RefImplementation = { next: {} }
const referenceShapeExit = Effect.runSyncExit(Effect.gen(function* () {
  const value = yield* Ref
  return value.next === undefined
})) // Success(true)
```

### Static checks and diagnostics

Because a service is a runtime key rather than an instantiable class, misuse is rejected at compile time:

| Mistake | Code | Why |
| --- | --- | --- |
| Non-`key`/`defaultValue` member in `service Name: Type { … }` | `EK0902` | The type annotation supplies the complete shape |
| Incomplete `service` declaration missing its required body | `EK0906` | Recovery does not synthesize an empty service |
| `service` in any ambient TypeScript context (`declare service`, ambient namespaces/modules, `declare global`, `.d.ts`) | `EK0907` | Checked before missing-body recovery; `export`, explicit key, or default does not escape ambientness. Import the real service key or write a runtime declaration instead (ordinary ambient classes/consts and generated `.d.ts` output keep native rules) |
| Duplicate service key anywhere in the program | `EK3001` | Service keys must uniquely identify a service at runtime |
| `class X extends Users {}` | `EK3002` | `X` would inherit `Users`'s key and silently become the same service |
| `new Users()` | `EK3003` | Services are keys, not constructible classes |
| `impl instanceof Users` | `EK3004` | Always false because service implementations are plain objects |
| `service Repo<T> { … }` or a member contract capturing an outer type parameter | `EK3005` | Specialized shapes would share one runtime key; member-local generic signatures remain allowed |

**Transitional migration warnings:** `EK4854` warns on abstract-class service declarations eligible for manual migration to `service` (retaining contract and key), and `EK4855` warns on legacy `static readonly default = shape` eligible for preserving migration to a native `Context.Service` class (retaining original key, eager initialization, cached value identity, field/type reads, mutable shape members, and missing-provider failure; adopting `defaultValue` and `Context.Reference` fallback is an explicit semantic change). Ordinary abstract classes retain standard TypeScript semantics until migrated.

## Prior art

Effect's `Context.Service` and `Context.Reference`, ZIO service traits, Angular and NestJS injection tokens.
