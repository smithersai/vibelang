# VibeLang in `.ts` files (`// @vibe` directive)

- **Plugin:** `tooling`
- **Feature:** VibeLang in `.ts` files (`// @vibe` directive)
- **Lowered via:** `tsgo` `directive` contentMapper hook
- **Status:** Active
- **Origin:** migrated from VIP-42

## Overview

A `.ts`, `.tsx`, `.mts`, or `.cts` file whose first line is exactly `// @vibe` is compiled as a VibeLang source. `.vibe` and `.vibex` remain the primary file extensions, and bundler/editor plugins remain the primary route; `// @vibe` provides an opt-in fallback for projects that cannot rename their files.

In VibeLang's compiler architecture, the `directive` seam in the minimal `tsgo` `contentMappers` patch intercepts `.ts`/`.tsx`/`.mts`/`.cts` files starting with `// @vibe` and routes them through the exact same pure-TypeScript translator and content-mapper pipeline (`x.ts -> translator -> TypeScript -> tsgo checks & emits x.js`). A file without the directive bypasses the translator and keeps TypeScript's verdict byte for byte. Because the compiler decides from the file name and file bytes alone, no configuration option can make the compiler, language server, and formatter disagree.

## Specification

```ts
// @vibe
error Empty

effect function greet(name: string) {
  if (name === "") throw new Empty()
  return `hello ${name}`
}
```

### Directive Syntax and File Kind

- **Exact first line.** The first line must be `// @vibe`. An optional UTF-8 BOM and an optional `#!` shebang line may precede it, and trailing spaces or tabs may follow it on the same line. `/* @vibe */`, `// @vibes`, a directive below a license header comment, and any other spelling are treated as ordinary comments.
- **File kind mapping.** With the directive, `.ts`, `.mts`, and `.cts` are treated as `.vibe`, and `.tsx` is treated as `.vibex` ([JSX / `.vibex`](../jsx/vibex.md)). All active VibeLang rules apply: external module classification ([configuration](config-files.md)), platform stdlib ([platform stdlib](../effect/platform-stdlib.md)), Effect globals and modules ([Effect globals](../effect/effect-globals.md), [Effect modules](../effect/effect-modules-in-scope.md)), Effect type-aware lint ([Effect lint](effect-lint.md)), and all language plugins.
- **Excluded file kinds.** Declaration files (`.d.ts`, `.d.mts`, `.d.cts`), JavaScript files, and JSON files never honor the directive.
- **No configuration switch.** Nothing in `vibe.config.json`, `tsconfig.json`, or `jsconfig.json` enables or disables the directive.

### TypeScript-Retained Forms

Because external tools may still read the file as `.ts`, three behaviors retain TypeScript's rules (note that these restrictions do not guarantee equivalent semantics when both stock TypeScript and VibeLang accept a file):

| Form | Behavior in a `// @vibe` `.ts` file | Rationale |
| --- | --- | --- |
| `module x { }` ([`module` declarations](../syntax/module-declarations.md)) | Not a VibeLang module declaration; reports `TS1540` as in TypeScript | Stock TypeScript parses `module x { }` as a legacy namespace with different semantics |
| Exported zero-parameter `main` | Treated as an ordinary exported function ([top-level and `main`](../effect/top-level-and-main.md)) | Stock TypeScript does not auto-run `main` |
| Names, imports, and sidecars | `x.ts` emits `x.js`; written `./y.ts` follows TypeScript's own checks (`TS5097`); no `.d.vibe.ts` sidecar is emitted | Every external resolver treats the file as a `.ts` file |

### Diagnostics and Delivery

- **Diagnostics.** `EKxxxx` diagnostics attach directly to the marked `.ts`/`.tsx`/`.mts`/`.cts` file. Diagnostic text continues to say "`.vibe` file".
- **Drop-in delivery (`vibelang-typescript`).** The npm package `vibelang-typescript` ships the patched `tsgo` compiler under the `tsc` binary name with exports `.` and `./package.json`. A project aliases `typescript` to `vibelang-typescript` so existing build scripts and `tsc` invocations compile `// @vibe` files automatically. Its version uses TypeScript's major and minor with its own patch (such as `7.1.11`) so peer ranges like `>=5` accept it.

## Interaction with Stock Tools

To stock readers, `// @vibe` is an ordinary comment. VibeLang-only syntax usually causes parse errors, but successful parsing or type checking under a stock tool does not guarantee equivalent runtime meaning:

| Reader | Possible outcome |
| --- | --- |
| Stock `tsc` | VibeLang syntax may report `TS1434` or other errors; TypeScript-compatible syntax may compile with different bindings |
| Vite (without plugin), esbuild, `tsx` | VibeLang syntax may fail to parse; accepted syntax uses the reader's own bindings and transforms |
| Node.js type stripping | VibeLang syntax may raise `SyntaxError`; accepted syntax runs with Node's bindings |

An initial corpus comparison across 3,510 `.vibe` files found 627 that parsed as stock TypeScript (372 outside failing cases), surfacing behavioral differences in `module` declarations, `$entry` execution, implicit prelude imports, and script vs. module detection.

### Prelude Shadowing Caveat

When a marked `.ts` file references a name that exists both in VibeLang's Effect prelude ([Effect modules in scope](../effect/effect-modules-in-scope.md)) and in TypeScript's global libraries (such as DOM `Request`), VibeLang and stock TypeScript resolve different bindings without error:

```ts
// @vibe
export const request = Request
```

Under `target: "ES2022"`, `module: "NodeNext"`, `moduleResolution: "NodeNext"`, `lib: ["ES2022", "DOM"]`, `strict: true`, `types: []`, `skipLibCheck: true`, `declaration: true`, and `noEmitOnError: true`, VibeLang imports `effect/Request` (`typeof request === "object"`), whereas stock TypeScript exports the global `Request` constructor (`typeof request === "function"`), and their emitted `.d.ts` files differ accordingly. Because Effect prelude precedence over platform globals is currently preserved in marked `.ts` files, avoid running stock TypeScript compilers on `// @vibe` files without the VibeLang plugin or `vibelang-typescript`.

## Design Rationale and Alternatives

| Alternative | Why rejected |
| --- | --- |
| Unpatched stock `tsgo` `contentMappers` | Stock TypeScript refuses built-in extensions with `TS18066` ("is a built-in extension and cannot be registered by a content mapper"). The minimal `directive` patch seam is specifically what allows `.ts`/`.tsx`/`.mts`/`.cts` files with `// @vibe` to enter the same content-mapper pipeline cleanly. |
| A glob in `"vibe"` (e.g. `"tsFiles": ["src/**/*.ts"]`) | Every tool would need TypeScript's glob matching, a file would no longer self-identify, and one file included by two projects could have two meanings. |
| A config switch beside the directive | Creates a second configuration step that standalone projectless tools (such as the formatter) cannot read. |
| Parse as TypeScript and fall back to VibeLang on syntax error | A syntax typo would silently switch languages. |
| `"use vibe"` string prologue | A directive prologue is a statement that survives into output and requires a parse, whereas a line-1 comment costs only a prefix check. |
| Patching `node_modules` in place | Package installs undo patches, and read-only package stores refuse them. |

## Prior Art

Flow's `// @flow` per-file opt-in inside `.js`; TypeScript's `// @ts-check` and `/** @jsx h */`; Deno's `/** @jsxImportSource */`; Effect's `@effect/tsgo` and `@effect/language-service`; npm package aliasing (`npm:`).


## Carried over from VIP-42 (main, through 2026-12-08)

Status in VIP-42 as last updated on main:

> **Status:** accepted by Will, 2026-11-23. Will: "42 I accept". The compiler implements `// @vibe` behind the directive; `vibelang-typescript` delivers the `tsc` replacement package. *(Previously open, 2026-11-05.)* Verified 2026-11-30: every Decision rule is implemented and has a passing test, in the `ts-directive-*` and `vip42-*` cases, `TestHasVibeLangDirective` and the `vibelang-typescript` package tests. Three things differ from the text below: the package also exports `./bin/tsc` and `./lib/tsc`; "no option" is tested for the options that exist, not proved for every option; and the prelude question below is still open, while the Recommendation still says the proposal remains open. The formatter and bundler-plugin tests of the directive failed on missing build artifacts in the verification checkout, so those tools are not verified.
