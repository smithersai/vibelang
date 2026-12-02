# Top-level `await` and explicit entry points

- **Plugin:** `effect`
- **Feature:** Top-level `await` and explicit entry points
- **Lowered via:** contentMapper
- **Status:** Active
- **Origin:** migrated from VIP-26

## Specification

```ts
import { NodeRuntime } from "@effect/platform-node"
export effect function main() { … }
NodeRuntime.runMain(main())     // exactly as in Effect TS
await runPromise(main())        // or ES top-level await of a Promise; runPromise is an Effect global
```

- A module's top level is ordinary JavaScript/TypeScript. Top-level `await` is standard ES top-level `await` of a `Promise` (see [`try` runs Effects and `catch` handles typed errors](try-runs-effects.md)). `try` is not permitted at top level because a module top level is not an `effect` function.
- There is no implicit or magic entry point. A function named `main` is an ordinary function with no automatic startup; callers invoke a runtime runner explicitly (for example `NodeRuntime.runMain(main())` or `await runPromise(main())`), exactly as in Effect TS.
- Platform runtime packages such as `@effect/platform-node` are imported explicitly (they are not added to scope by [Effect modules in scope](effect-modules-in-scope.md)), while `runPromise` is provided by [Effect globals](effect-globals.md).

### Source file module classification

- Every source `.vibe` compilation unit is classified as an external module before binding and type-checking, independently of written imports and exports, required prelude imports, `vibe.effectGlobals`, and `vibe.effectModules`.
- Emitted JavaScript and declaration sidecars preserve that external-module classification (emitting an effective empty module marker when needed).
- Ordinary TypeScript module emission and host rules, including incompatible-option diagnostics, apply. Top-level `await` therefore requires supported `module` and `target` compiler options.
- See [Config files](../tooling/config-files.md) for the explicit `moduleDetection` exception.

### Retired legacy entry markers (`EK2601`)

- The retired side-effect imports `vibelang/platform/node`, `vibelang/platform/bun`, and `vibelang/platform/browser` report `EK2601`.
- Follow the [manual entry migration](../../design/src/007-tooling.md#legacy-entry-dispatch-migration) to write an explicit runner that preserves types, behavior, and declaration output. Any remaining legacy marker reports `EK2601`. An ordinary `main` binding has no implicit startup.
