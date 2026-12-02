# Compiler plugin architecture and tooling

- **Plugin:** `tooling`
- **Feature:** Compiler plugin architecture and tooling
- **Lowered via:** minimal `tsgo` `contentMappers` patch + `.lang` meta-DSL
- **Status:** Active
- **Origin:** migrated from VIP-34

## Overview

VibeLang is built on composable pure-TypeScript language plugin packs and the `.lang` meta-DSL (`lang-kit`), wired into a minimal `tsgo` `contentMappers` patch. Rather than maintaining a monolithic Go `tsc` fork with hardcoded parser and checker hooks, every plugin lowers its surface syntax to TypeScript through a single content-mapper pipeline.

```text
x.vibe ──► translator (pure-TS plugin pack) ──► x.ts ──► tsgo checks & emits x.js
                                                          └── powers CLI, LSP, declarations
```

The minimal `tsgo` patch exposes three seams:

1. **`directive`** — routes `.ts`/`.tsx`/`.mts`/`.cts` files beginning with `// @vibe` through the same content-mapper pipeline ([VibeLang in `.ts` files](vibelang-in-ts-files.md)).
2. **`checkFile` + `queryType`** — runs type-aware checks and Effect lint rules ([Effect type-aware lint](effect-lint.md)) against `tsgo`'s type checker without duplicating checker logic.
3. **`transformEmit`** — attaches generated declaration contracts (`@throws {never}`) and manages compatibility sidecar output ([declaration output](declaration-output.md)).

Language syntax uses explicit `effect` coloring (no unmarked-lambda effect guessing) and standard module calls or `|>` (no receiver-type dot-method dispatch).

## Specification

### Syntax-Directed (Type-Independent) Translation

The translator produces TypeScript solely from the source file as written. Code generation never depends on resolved checker types:

- **`match` exhaustiveness** lowers to generic `if` tests plus `$noMatch` (not a checker-proven `$assertMatch` last arm).
- **No type-directed shortcuts** for `Effect.sync` temporaries or calls on `any`-typed receivers.
- **Prelude shadowing** of Effect globals is determined from the current file only.
- **Direct `effect` imports** alone identify `Option`, `Exit`, and `Result`.
- **Pattern `when Name(x)`** tests `instanceof` unless `Name` defines its own matcher; a plain-function test belongs in a guard, and the legacy plain-function matcher form is a compile error.
- **Schema codecs** are chosen by the name as written (not by chasing type aliases such as `import type { LibraryDate as Native }; export schema S = Native`).

### Diagnostics and Code Numbering

- **Message quality.** Every VibeLang diagnostic has an `EKxxxx` code and a user-facing message that explains what is wrong and how to fix it.
- **`TS` vs. `EK` ownership.** TypeScript's own lexical, syntax, and static errors on ordinary native syntax keep their `TS` codes, including independent errors inside embedded expressions and types. Any rejection that depends on a VibeLang production, placement rule, feature-specific early error, or explicitly adopted reconciliation uses its owning feature's `EK` code—even when a TypeScript parser helper detects it. Reuse an already assigned specific diagnostic for the same rejection while preserving independent native errors.
- **Code block allocation.** Each feature area takes a fresh hundred-block of diagnostic codes (`EKvvxx`), keeping an older code only where its rule is unchanged. The one exception to hundred-code capacity is imported Effect lint ([Effect type-aware lint](effect-lint.md)): imported codes use `EK38` followed by a decimal ordinal padded to at least two digits (`EK3899` is followed by `EK38100`), leaving `EK39xx` available for `.vibex`.
- **Missing runtime is a single error.** When a compilation requires `vibelang-runtime` and cannot resolve it, the compiler reports one `TS2307` error naming the package—just as TypeScript does for any missing dependency—rather than an unresolved identifier error for every compiler-generated helper.
- **Legacy Effect alias warning (`EK4856`).** Uses resolving to the retired prelude `Effect<A, E, R>` alias report migration warning `EK4856` ([Effect type shorthand](../effect/effect-type-shorthand.md)); write the shorthand or qualified `Effect.Effect<A, E, R>` instead. User-defined and explicitly imported `Effect` types are unchanged.
- **Native-resource warning (`EK0801`).** Using TypeScript's `using` inside effect code reports default warning `EK0801`: a failure or interruption can abandon the generator before JavaScript disposal runs. Use `acquireDisposable` inside `scoped` instead. This is a VibeLang teaching warning (not an imported Effect lint rule); it never changes JavaScript disposal semantics or triggers cleanup itself (see [denied `using` resource syntax](../archived/using-resources-denied.md)).

### Severities and Exit Policy

- **Configurable severities.** Warning severities can be configured in `"vibe".severities` ([configuration](config-files.md)). VibeLang errors cannot be turned off.
- **VibeLang warnings.** VibeLang's own warnings never change compiler exit status unless configured as `"error"` in `vibe.severities`.
- **Imported Effect lint diagnostics.** Compiler diagnostics imported from `@effect/tsgo` ([Effect type-aware lint](effect-lint.md)) retain the pinned native Effect TypeScript compiler's exit status and `noEmitOnError` policy under the same effective rule, category, inclusion, and ignore options—so imported warnings affect both by default.
- **Standalone lint command.** `vibelang lint` fails (exits non-zero) only on errors; warnings or suggestions alone exit `0`.

### Emit Names and Declaration Spelling

- **JavaScript and declarations.** `x.vibe` compiles to `x.js` beside `x.d.ts` in `outDir`. Bundler plugins follow the same output names.
- **Relative import extension rewriting.** With `rewriteRelativeImportExtensions`, relative `./x.vibe` specifiers in emitted JavaScript are rewritten to `./x.js` just as `.ts` specifiers are; source-extension admission follows the same tsconfig checks as the native TypeScript twin.
- **Declaration import spelling.** Ordinary package `.d.ts` files use the native twin's relative specifiers (`./user.vibe` becomes `./user.ts`, `./App.vibex` becomes `./App.tsx`; written `./user.js`, `./App.jsx`, `./user`, and native `./plain.ts` keep their spelling, and synthesized import types follow TypeScript's spelling for the twin). Compatibility sidecars (`.d.vibe.ts`/`.d.vibex.ts`) keep VibeLang source references such as `./user.vibe` and `./App.vibex`, relocated when necessary to preserve source identity. Neither `allowImportingTsExtensions` nor `rewriteRelativeImportExtensions` rewrites declaration specifiers. The retired `declarationImportStyle` paths are ignored with nonfatal deprecation warning `EK3011` ([declaration output](declaration-output.md), [configuration](config-files.md)).

### Formatter

VibeLang ships one canonical formatter (`vibe-format` / `vibelang-format`):

- **Ecosystem integration.** Prettier (`vibelang/prettier`) and dprint reach it through plugins so a repository's existing format command covers `.vibe` files. Oxfmt has no Prettier-plugin or external-formatter interface, so Oxfmt repositories run `vibelang-format --write` or `--check` after Oxfmt in their format scripts (`oxfmt file.vibe` is unsupported).
- **Idempotence and unparsable files.** Formatting is idempotent. An unparsable file is reported and left unchanged. Semantic changes require explicit source edits; the formatter never applies diagnostic repairs.
- **Semantic preservation.** Under the same compiler and options, formatting preserves parsed program meaning:
  - bindings and scopes, operator and control-flow targets, evaluation order, receivers and call syntax;
  - ordinary runtime values and effects, coldness, failures, interruption, and finalizers;
  - inferred and declared public types, declarations, and `@throws` contracts;
  - diagnostic codes, categories, and occurrences (locations and quoted source follow the formatted file);
  - comments and their code associations, including JSDoc, compiler/linter/tool directives, and directive-prologue meaning.
- **Source-text boundary.** Ordinary layout and lexical-spelling normalization may change emitted JavaScript bytes, `Function.prototype.toString`, generated source text, offsets, line/column numbers, and stack presentation. It must never alter ordinary strings/data, tagged-template raw or cooked values, regular-expression meaning, function names or lengths, property names, or directive semantics (for example, turning an escaped string into a `"use strict"` directive). Compiler-generated source maps and declaration maps—including `sourcesContent`—must be regenerated for the formatted file; never retain stale maps. Preservation tests compare parsed source/emit structure, runtime behavior, types/declarations, diagnostics, comments/directives, and maps (arbitrary regex stripping is unsound, and a finite structural oracle is not a proof of full equivalence).

### Codemods and Existing Ecosystem Tooling

- **No built-in codemods pre-1.0.** Before its first release, VibeLang ships no quick fixes or codemods of its own; TypeScript's built-in code fixes remain available.
- **Ecosystem compatibility.** Type checkers consume VibeLang through `.d.vibe.ts` sidecars ([declaration output](declaration-output.md)), while linters, Knip, bundlers, and test runners read `.vibe` directly. Tooling integration is verified against dogfood repositories.
