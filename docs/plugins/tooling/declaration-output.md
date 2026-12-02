# Declaration output (`.d.ts`) and `@throws`

- **Plugin:** `tooling`
- **Feature:** Declaration output (`.d.ts`) and `@throws`
- **Lowered via:** contentMapper + `transformEmit`
- **Status:** Active
- **Origin:** migrated from VIP-27

## Overview

VibeLang translates `.vibe` and `.vibex` sources to TypeScript through the single `tsgo` content-mapper pipeline (`x.vibe -> translator -> x.ts -> tsgo`). Declaration emit reuses `tsgo`'s own declaration emitter, with the `transformEmit` seam adding only the generated `@throws {never}` output contract and placing compatibility sidecars so plain TypeScript tooling (`tsc`, TypeDoc, editors) consumes VibeLang modules directly.

```ts
// load.vibe
export effect function load(id: string) { … }
export function add(a: number, b: number) { return a + b }

// load.d.vibe.ts, written next to load.vibe
export declare function load(id: string): Effect.Effect<User, NotFound, Users>
/** @throws {never} */
export declare function add(a: number, b: number): number
```

## Specification

### API Identity

Emitted declarations are API-identical to `tsc`'s declarations for the idiomatic Effect TypeScript twin:

- The same exported names.
- Each export's type identical to `tsc`'s in both directions (checked at the type level).
- The same doc comment on each export, subject only to the generated `@throws {never}` contract exception below.
- Source declaration forms are preserved (`export effect function load(...)` emits `export declare function load(...): Effect.Effect<...>`, matching idiomatic Effect TypeScript, since `effect` appears wherever TypeScript allows `async`).

Formatting, quote style, import extension spelling where `tsc` does not care, and import or member ordering where `tsc` does not care are outside API identity.

### Generated `@throws {never}` Contract

- **Why it is emitted.** A non-effectful `.vibe` function cannot throw ([`throw` and `@throws`](../effect/throw.md)), whereas a plain TypeScript function with no `@throws` tag is treated as throwing `unknown`. Emitting `/** @throws {never} */` conveys that contract to TypeScript and VibeLang consumers using the same spelling as VibeLang's annotations for JavaScript globals.
- **What `@throws {never}` promises.** It states the statically tracked contract: no `throw` and no call known to throw is reachable from the function. It does not promise against runtime throws that no well-typed argument can reach. For example, `add` above declares `@throws {never}`, yet calling `add(1n, 1)` through an `any`-typed argument throws the `TypeError` that `+` raises when mixing `bigint` and `number` (in effect code that call dies). A TypeScript caller that types its arguments cannot reach that throw.
- **API-identity exception.** Compare the unannotated stock-`tsc` twin with the emitted declaration; do not edit the twin to manufacture the tag. The emitted declaration may add only the generated `@throws {never}` tag where the twin has no authored throw contract, preserving every other part of the doc comment. Changing or removing an authored `@throws`, adding prose to the generated tag, or adding any other JSDoc tag fails API identity.
- **Scope.** This applies to every locally declared non-effectful callable on the emitted export surface:
  - named and default function declarations and each overload signature;
  - arrow functions and function expressions bound to exported constants;
  - class and object methods, including callable properties;
  - namespace members;
  - emitted call/construct signatures and function types;
  - local declarations exported through an alias, including callable parameters and callbacks returned by an exported factory.
- **`async` and generators.** `async` does not change the generated spelling (the call returns a `Promise` and failures reject it). Non-Effect generators retain the local no-synchronous-throw rule.
- **Exclusions.**
  - Effect functions and signatures returning `Effect`, `Stream`, or `Layer` carry no generated throw tag, including type parameters constrained to those types; their failure channel is already encoded in their return type.
  - Re-exported or aliased foreign callables, including bodies inside inline TypeScript `module { }` declarations ([`module` declarations](../syntax/module-declarations.md)), keep their actual contracts.
  - Never replace, duplicate, or add over an authored `@throws` or `@rethrows`.
- **JSDoc placement.** The generated tag joins the declaration's last JSDoc block, because TypeScript reads prose and tags from that block only (a separate trailing block would hide authored documentation). A declaration without JSDoc gets a block of its own.
- **Output-only.** `@throws {never}` is a declaration output contract for consumers; it is not written in `.vibe` source, where authored throw tags remain `EK0406`.

### Documented Schemas and Written Schema Types

- **Documented schemas.** A JSDoc comment on a `schema` declaration ([`schema` declarations](../schema/schema-declarations.md)) is emitted on its `declare const` only; its synthesized `typeof Name.Type` type alias carries no comment. This includes `@internal`, `@public`, and `@deprecated`, matching the ordinary Effect TypeScript pair. Native `removeComments` and `stripInternal` behavior is unchanged.
- **Written schema types.** For either ordinary `schema X` form, one written, non-generic `type X = typeof X.Type` in the same scope replaces the synthesized alias, in either source order. Its type query resolves to that schema value. Each declaration's own JSDoc, order, and export status are preserved as on the native `const`/`type` pair, and native comment/visibility emit options still apply. Other type-name collisions remain errors.

### Published Matcher Boundary

Published declarations add neither a `/// <reference types="vibelang-runtime" />` directive nor generated `Symbol.customMatcher` members absent from the Effect TypeScript twin. Generated matchers remain in emitted JavaScript.

- Every `.vibe` and `.vibex` consumer gets `SymbolConstructor.customMatcher` and the typed `$is` helper from its own compiler-loaded runtime prelude, independently of Effect prelude switches.
- A bare `when PublishedError:` pattern uses the existing constructor overload for typing, while `$is` dispatches to the JavaScript class's own matcher at runtime, including across package copies.
- User-written matcher members retain the TypeScript twin's declarations and explicit dependencies.
- **Scope and initialization.** The ambient `SymbolConstructor` augmentation is program-wide under TypeScript, so `.ts` files in a program containing the provider see the same unique symbol type as the runtime's `customMatcher` export. Seeing the ambient type does not execute initialization: emitted VibeLang modules using the key place the synchronous initialization dependency first ([runtime guarantees](runtime-guarantees.md)), while TypeScript modules (including inline `module { }` bodies) keep ordinary dependency order and arrange initialization themselves (normally with `import "vibelang-runtime"` first).

### Sidecar Location and `vibe.sidecarDir`

- **Default location.** `x.d.vibe.ts` is written beside each `x.vibe` (and `x.d.vibex.ts` beside `x.vibex`). TypeScript's `allowArbitraryExtensions` resolves these files so plain `tsc` and TypeDoc understand `.vibe` imports. Package builds also write ordinary `.d.ts` files to `outDir` or `declarationDir`.
- **Opt-in sidecar directory (`vibe.sidecarDir`).** Setting `vibe.sidecarDir` ([configuration](config-files.md)) moves every compatibility sidecar in the project into one directory (conventionally `.vibe/declarations`), mirrored at the source's path relative to TypeScript's declaration source root (explicit `rootDir`, the config directory for a composite project, or the common source directory otherwise). With `rootDir: "."`, `src/x.vibe` emits `.vibe/declarations/src/x.d.vibe.ts`. Add the directory to `rootDirs` beside `.` so stock `tsc`, TypeDoc, and editors still resolve `import "./x.vibe"`:

```jsonc
{
  "compilerOptions": {
    "allowArbitraryExtensions": true,
    "rootDir": ".",
    "rootDirs": [".", ".vibe/declarations"]
  },
  "vibe": { "sidecarDir": ".vibe/declarations" }
}
```

- **Ownership and roots.** An imported source outside the compiling config's directory follows the compiling project's root and `sidecarDir`; its nearest config does not change ownership. An explicit `rootDir` that excludes it reports `TS6059`. Through a project reference, only the owning project emits that source's sidecar.
- **Inheritance and validation.** An empty `vibe.sidecarDir` string (`""`) names the directory of its declaring config. A present child value overrides an inherited path; an absent child value inherits. Non-string values report `EK3007`.
- **Overlapping trees and switching.** `sidecarDir` paths may overlap the source tree; emit still mirrors paths relative to TypeScript's declaration source root, and stale cleanup preserves every module's selected output. Stock TypeScript keeps its native `rootDirs` longest-prefix resolution, so a separate sidecar directory avoids virtual-path collisions with sources inside that directory. Switching `sidecarDir` on or off removes each module's superseded sidecar from the other location.
- **Source enumeration.** Placing sidecars in a hidden directory keeps them out of code that enumerates `*.ts` files in source folders (such as tests importing every `*.ts` except `*.d.ts`, ast-grep rules, or quoted/unquoted script globs). Migration tooling enables `vibe.sidecarDir` when tracked code enumerates `*.ts` in a folder that will hold `.vibe` files, preserves any effective existing directory, adds the matching virtual root, removes superseded adjacent sidecars while preserving orphan declarations and selected outputs, and keeps replay idempotent. Because a hidden directory is not guaranteed to be excluded by every recursive walker, implementation/test identities must still be verified.

### Sidecar Emit Schedule, Overwrite Protection, and Resolution

- **Emit output semantics.** Compatibility sidecars (`.d.vibe.ts`, `.d.vibex.ts`, and relocated sidecars under `vibe.sidecarDir`) are emit outputs just like `.d.ts`. Discovery via `include` or default globs selects the `.vibe`/`.vibex` source and omits its compatibility sidecar, allowing silent regeneration.
- **Explicit input overwrite protection.** A compatibility declaration explicitly listed in `files` remains an input: an attempted compatibility write over it reports `TS5055`, exits `1`, and leaves its bytes unchanged. There is no generated marker, backup directory, or warning.
- **Independent write schedule.** Compatibility sidecar writes still run under `noEmit: true` and `declaration: false`; those options retain their ordinary control over JavaScript and public `.d.ts` output. The `TS5055` overwrite check follows that required write.
- **Non-relative resolution to sidecars.** When a workspace package export, `paths` alias, or package `#imports` entry resolves (after native `realpath`/`preserveSymlinks` handling) to a known `.d.vibe.ts`/`.d.vibex.ts` sidecar, VibeLang reads the `.vibe` source only when the final resolved path is outside `node_modules` and, for relocated sidecars, the owning config proves the mapping via its recorded source map (never a guessed basename). Config discovery follows [configuration](config-files.md), preserving inheritance and `${configDir}`. A retained logical path inside `node_modules` under `preserveSymlinks` and published packages keep their declarations. This source preference changes which file is read without altering native discovery or explicit-input overwrite protection.

### Declaration Import Spelling

- **Ordinary package declarations (`.d.ts`).** Package declarations follow TypeScript's spelling for the native twin: `./user.vibe` is declared as `./user.ts` and `./App.vibex` as `./App.tsx`; written `./user.js`, `./App.jsx`, `./user`, and native `./plain.ts` keep their spelling. Synthesized import types use TypeScript's spelling for the twin under the same imports and tsconfig. Neither `allowImportingTsExtensions` nor `rewriteRelativeImportExtensions` rewrites declaration specifiers (JavaScript output rewriting is separate).
- **Compatibility sidecars (`.d.vibe.ts` / `.d.vibex.ts`).** Compatibility sidecars keep VibeLang source references such as `./user.vibe` and `./App.vibex`, preserving source identity (including explicit `.vibe` imports that have a same-basename native `.ts` sibling). Written imports, re-exports, and inferred import types retain that identity before relocation.
- **Relocated relative specifiers.** Relative module references are written from the sidecar's final location: references to VibeLang modules target their selected compatibility declaration, and references to native TypeScript modules target their native location. A consuming project does not inherit a producer's `rootDirs`, so producer-only virtual roots do not substitute for correct relative specifiers. Public declarations follow native `declarationDir` and `outDir` independently.
- **Retired `declarationImportStyle`.** Both legacy paths (`vibelang.declarationImportStyle` and `compilerOptions.vibelang.declarationImportStyle`) are ignored with nonfatal deprecation warning `EK3011` for every value ([configuration](config-files.md)).

### Cyclic Inferred Declaration Types

Declaration serialization retains TypeScript 5.9 and 7.0 behavior at anonymous-type cycle sites changed by [TypeScript #64461](https://github.com/microsoft/TypeScript/pull/64461): emit `/*elided*/ any` at the repeated type rather than reporting the new `TS5088`. This applies to `.vibe` and unchanged `.ts` files alike. Other `TS5088` checks and ordinary recursive-inference errors (`TS7022`, `TS7023`, `TS7024`) remain unchanged.

### Bun Project Scripts

`bun check` runs the project's `check` script; a script that invokes a TypeScript checker uses that checker's sidecar resolution.

## Prior Art

Svelte's and Vue's TypeScript tooling; CSS modules' `.d.css.ts`; TypeScript's `allowArbitraryExtensions`.
