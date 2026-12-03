# Effect modules in scope

- **Plugin:** `effect`
- **Feature:** Effect modules in scope
- **Lowered via:** contentMapper prelude
- **Status:** Active
- **Origin:** migrated from VIP-14

## Specification

```ts
const Port = Schema.Number                                   // Effect's Schema, no import
effect function pause() { try sleep(Duration.seconds(1)) }   // try runs in effect code
const first = Effect.Array.head([1, 2])                      // Effect's Array module: JavaScript's Array wins the bare name
const o = Option.some(1)                                     // Effect's Option: the DOM's Option is platform-specific
```

### Scope and configuration

- **Root exports:** Every root export of the core `effect` package (149 in Effect 4.1.1, such as `Schema`, `Layer`, `Stream`, `Option`, `Data`, `Context`, `Schedule`, `Duration`) is in scope in `.vibe` files without an import via the `contentMapper` prelude. Emitted code imports each used module from `effect/<Module>`.
- **Subpath namespaces:** The namespaces of Effect 4.1.1's 23 lowercase subpaths (such as `effect/ai`, `effect/http`, and `effect/testing`) are also in scope under the same precedence rules (see [the platform standard library](platform-stdlib.md) and [The platform standard library](../../design/src/005-services.md#the-platform-standard-library)). For example, bare `LanguageModel` resolves to `effect/ai` and emits `import * as LanguageModel from "effect/ai/LanguageModel"`, and bare `TestClock` resolves to `effect/testing`.
- **Configuration:** Module auto-imports are configurable via `vibe.effectModules` in `tsconfig.json`, alongside [Effect globals](effect-globals.md) and [config files](../tooling/config-files.md). Turning `vibe.effectModules` off removes both bare module bindings and implicit `Effect.<M>` collision qualifiers without affecting explicit imports.
- **Operations style:** Module operations use standard module calls (`Effect.Array.head([1, 2])`) or the [`|>` pipe operator](../syntax/pipe.md); there is no receiver-type dot-method dispatch.

### Precedence by default

Platform-independent JavaScript globals and TypeScript's own global types keep their bare names; colliding Effect modules are accessed as `Effect.<M>` or via explicit import. Platform-specific host and DOM globals yield their bare names to Effect's modules.

| Name | Bare name means | Effect's module |
| --- | --- | --- |
| `Array`, `String`, `Number`, `Boolean`, `BigInt`, `Symbol`, `Function`, `RegExp` | JavaScript's | `Effect.Array`, `Effect.String`, … |
| `Record`, `Iterable` | TypeScript's types | `Effect.Record`, `Effect.Iterable` |
| `Request`, `Option`, `Cache`, `FileSystem`, `Scheduler`, `Console` (platform-specific) | Effect's module | the bare name |

Effect 4.1.1 has no root `Crypto` module, so bare `Crypto` remains the DOM's `Crypto`.

### Implicit `Effect.<M>` collision qualifiers

- Through the compiler's implicit `Effect` binding, `Effect.M` names a module only when `M` is in the first two rows of the precedence table above (`Array`, `String`, `Number`, `Boolean`, `BigInt`, `Symbol`, `Function`, `RegExp`, `Record`, `Iterable`). Emitted code imports `effect/<M>` under a fresh binding, so `Effect.Array.head` lowers to `effect/Array`'s `head`.
- Every other `Effect.x` refers to export `x` of `effect/Effect`: `Effect.Option`, `Effect.Schema`, and `Effect.Nothing` report TypeScript's `TS2339` (`TS2551` when TypeScript suggests a near name), because `Option` and `Schema` are in scope as bare names. See [Effect's modules are in scope](../../design/src/005-services.md#effects-modules-are-in-scope).
- Collision qualifiers belong strictly to the implicit `Effect` binding and are not exports of `effect/Effect`. Any written binding named `Effect` (imported under any name or declared locally) shadows the implicit binding and keeps standard TypeScript semantics: an explicit `Effect` namespace has no `Array` member (`TS2339`); write `import { Array as Arr } from "effect"` instead.

### Ambiguous subpath names (`EK1401`)

A namespace name exported by two subpaths, or by a subpath and the root, is not placed in bare scope. Referencing it bare reports `EK1401`, listing every exporter and suggesting an explicit import for each. In Effect 4.1.1, these names are `Model`, `Prompt`, and `Utils`.

## Prior art

Rust's prelude, Elixir's `Kernel`, [Effect globals](effect-globals.md).
