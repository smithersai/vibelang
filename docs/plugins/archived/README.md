# Archived Specifications and Retired Design Directions

This directory preserves denied proposals, superseded proposals, historical review notes, and retired architectural directions so contributors and agents can understand why these designs are not part of VibeLang.

## Retired Architectural & Language Directions

Three major design directions from early VibeLang prototypes are permanently retired:

1. **Monolithic Go `tsc` fork with hardcoded parser/checker hooks.** Early prototypes forked `typescript-go` deeply to parse `.vibe` directly into custom compiler ASTs with checker hooks and type-directed lowering, diverging from a stale TypeScript projection. VibeLang now uses composable pure-TypeScript language plugin packs and the `.lang` meta-DSL (`lang-kit`) wired into a minimal `tsgo` `contentMappers` patch (`directive`, `checkFile` + `queryType`, `transformEmit`). Every plugin lowers syntax to TypeScript through one content-mapper pipeline (`x.vibe -> translator -> x.ts -> tsgo checks & emits x.js`); see [compiler and tooling](../tooling/compiler-and-tooling.md).
2. **Receiver-type dot-method dispatch (`datamethods`).** Type-directed dot-method dispatch on receiver types is retired because it depended on resolved checker types to choose emitted code and clashed with JavaScript/TypeScript property lookup. Use standard module calls and the pipe operator (`|>`; see [pipe](../syntax/pipe.md)) instead.
3. **Unmarked-lambda effect inference.** Implicitly lifting unmarked callbacks or trailing blocks into Effect programs based on expected contextual types is retired because it caused ambiguity and type-directed code generation. Effectful functions and blocks always use explicit `effect` coloring (`effect () => …`, `effect { … }`, `effect function …`; see [`effect` functions](../effect/effect-and-async-functions.md), [`effect` blocks](../effect/effect-blocks-and-do.md)).

## Denied and Superseded Proposals

| Document | Status | Summary |
| --- | --- | --- |
| [using-resources-denied.md](using-resources-denied.md) | Denied | Special `using` / `scoped` resource syntax; `using` stays TypeScript (with `EK0801` in effect code) and Effect resources use `scoped` |
| [service-call-shorthand-denied.md](service-call-shorthand-denied.md) | Denied | `try Users.find(id)` shorthand; collided with class statics (`name`, `key`, `length`, `prototype`, `defaultValue`, `Shape`) |
| [trailing-blocks-denied.md](trailing-blocks-denied.md) | Denied | Kotlin/Swift-style trailing blocks (`f(x) { … }`); rejected with `EK1101` |
| [wire-denied.md](wire-denied.md) | Denied | Type-directed `wire(...)` layer-wiring intrinsic; use Effect's `Layer` combinators instead |
| [inline-modules-superseded.md](inline-modules-superseded.md) | Superseded | Early denial of inline `module { }` blocks; superseded by [inline `module` declarations](../syntax/module-declarations.md) |
| [handlers-denied.md](handlers-denied.md) | Denied | Delimited-continuation effect handlers (`control`/`handle`/`resume`/`abandon`); covered by services, fibers, and streams without a continuation runtime |
| [manifest-denied.md](manifest-denied.md) | Denied | `vibelang.manifest.json` trust manifest; replaced by `@throws {never}` in `.d.ts` declarations ([declaration output](../tooling/declaration-output.md)) |

## Historical Review Notes

| Document | Summary |
| --- | --- |
| [2026-11-09-built-in-set-index.md](2026-11-09-built-in-set-index.md) | Historical VIP-era index of the built-in durable/agent/tooling standard-library set |
| [2026-11-09-built-in-set.md](2026-11-09-built-in-set.md) | Historical VIP-era comparative design review of the two draft built-in sets |
| [2026-11-30-stdlib-coverage.md](2026-11-30-stdlib-coverage.md) | Historical VIP-era review of standard-library coverage (2026-11-30) |
