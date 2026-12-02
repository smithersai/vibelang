# `module` declarations (TypeScript inside `.vibe`)

- **Plugin:** `syntax`
- **Feature:** `module` declarations (TypeScript inside `.vibe`)
- **Lowered via:** contentMapper
- **Status:** Active
- **Origin:** migrated from VIP-40

## Overview

`module name { … }` at the top level of a `.vibe` or `.vibex` file is a TC39 module declaration whose body is a standard TypeScript module—checked, emitted, declared, linted, and formatted identically to a sibling `.ts` (or `.tsx`) file, and imported only via `import … from name`.

Because synchronous VibeLang functions forbid `throw` ([`throw` and thrown-type tracking](../effect/throw.md)), code that throws, catches native exceptions, or wraps throwing JavaScript APIs belongs either in an imported `.ts` file or inline inside a `module name { … }` block. Only the named, top-level, unexported form is admitted; module expressions, exported/nested declarations, using the module name as a runtime `Module` value, and sibling-declaration imports inside a body are compile errors.

Before its first release, VibeLang ships no quick fixes or codemods of its own; TypeScript's built-in code fixes remain available.

## Specification

```ts
// config.vibe
module parse {
  import { readFileSync } from "node:fs"

  /** @throws {RangeError} */
  export function port(raw: string): number {
    const n = Number(raw)
    if (!Number.isInteger(n) || n < 1 || n > 65535) throw new RangeError(`bad port: ${raw}`)
    return n
  }

  export function readText(path: string): string {   // no @throws: throws unknown
    try {
      return readFileSync(path, "utf8")
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return ""
      throw e
    }
  }
}

import { port, readText } from parse

error BadPort { raw: string }

export effect function loadPort(raw: string) {
  return try Effect.try({ try: () => port(raw), catch: () => new BadPort({ raw }) })
}

export function label(raw: string): string {
  return `port ${port(raw)}`      // error: plain code calls port, which @throws RangeError
}
```

```ts
// Equivalent Effect TypeScript: the body is a file of its own, unchanged
// parse.ts
import { readFileSync } from "node:fs"
/** @throws {RangeError} */
export function port(raw: string): number { /* as above */ }
export function readText(path: string): string { /* as above */ }

// config.ts
import { Data, Effect } from "effect"
import { port, readText } from "./parse.ts"
class BadPort extends Data.TaggedError("BadPort")<{ readonly raw: string }> {}
export function loadPort(raw: string) {
  return Effect.gen(function* () { return yield* Effect.try({ try: () => port(raw), catch: () => new BadPort({ raw }) }) })
}
export function label(raw: string): string { return `port ${port(raw)}` }  // compiles; may throw
```

### Extraction equivalence and module classification

> **A body is a TypeScript file stored inside a `.vibe` file.** Moving the body to a sibling `.ts` file (`.tsx` for a body in `.vibex`), preserving its external-module classification as specified below, and replacing `from name` with that file's string specifier changes no diagnostic, type, emitted statement, declaration, or runtime observation. Apart from an empty `export {}` marker when needed to preserve external-module classification, the move is a verbatim copy: no VibeLang syntax, no identifier specifier, and no `import.meta`.

**External-module classification:** A body is always classified as an external module before binding and checking, even with no written `import` or `export` and regardless of `moduleDetection`. Its virtual TypeScript source, JavaScript output, and declaration output preserve that classification, adding an effective empty module marker (`export {}`) when needed so an extracted `.ts`/`.tsx` twin cannot degrade into a global script. A side-effect import in the containing `.vibe` file does not classify the body as a module.

For example, `module privateState { const privateBodyValue = 7 }` imported via `import privateState;` keeps `privateBodyValue` private even under `moduleDetection: "legacy"`. Its extracted twin is:

```ts
// module-extraction-twin
const privateBodyValue = 7
export {}
```

A consumer writing `import "./privateState.js"; export const leaked = privateBodyValue` reports `TS2304` in both forms.

## Syntax

```text
ModuleDeclaration :                                    TC39 module declarations (restricted)
  "module" [no LineTerminator here] BindingIdentifier "{" ModuleBody? "}"
        top-level statement of a .vibe or .vibex file only; ModuleBody is TypeScript

ModuleSpecifier :                                      in VibeLang code of the same file only
  StringLiteral
  IdentifierReference                                  names a ModuleDeclaration of the same file

ImportDeclaration :
  ...
  "import" ModuleSpecifier ";"                         import name;  evaluates the body for its effects
```

- Follows TC39 [proposal-module-declarations](https://github.com/tc39/proposal-module-declarations) (`bca890b39bb7`, stage 2), restricted to top-level unexported named declarations. The parser commits on `module`, an identifier on the same line, and `{` (a line break before `{` is allowed).
- **`module` stays an identifier everywhere else:** `const module = …`, `module.x`, `module(…)`, and `module`⏎`{ }` retain their ordinary TypeScript parsing.
- **`.vibex`:** A module body inside a [`.vibex`](../jsx/vibex.md) file is TSX; inside `.vibe` it is TS.

## The body is TypeScript

Each body is projected via the `syntax` plugin's `tsgo` `contentMappers` pipeline as its own virtual `.ts` (or `.tsx`) source file and checked under the containing project's `compilerOptions`.

| Form | Meaning in a body |
| --- | --- |
| `throw e` | JavaScript's `throw`. Never `Effect.fail`. |
| `try { } catch (e) { } finally { }` | JavaScript's statement; `e` is `unknown` under `useUnknownInCatchVariables`. |
| `async`, `await`, top-level `await` | JavaScript's. Top-level `await` makes the body and importing modules async per ECMAScript. Awaiting an Effect object behaves as in `.ts`. |
| `function*`, `yield`, `Promise`, `var`, `arguments`, `eval` | Standard JavaScript, as in `.ts`. VibeLang's legacy-JavaScript restrictions do not apply to bodies (`with` remains a strict-mode error). |
| `enum`, `namespace`, `declare`, decorators, parameter properties | Standard TypeScript under `erasableSyntaxOnly` and `isolatedModules`. |
| `node:*`, `process`, `fetch`, `console`, timers | Allowed and typed by the project's `lib` and `types`, as in `.ts` ([platform stdlib](../effect/platform-stdlib.md) restrictions apply only to VibeLang code). |
| Effect | Not implicitly in scope. Import explicitly (`import { Effect } from "effect"`); [Effect globals](../effect/effect-globals.md), [Effect modules in scope](../effect/effect-modules-in-scope.md), `vibe.effectGlobals`, and the prelude do not apply. |

- **VibeLang syntax is unavailable inside a body:** All VibeLang forms (`effect`, `try` expressions, `try.all`, `catch` expressions, `match`, `is`, `do { }`, `|>`, `fork`, `join`, `for concurrent`, `for try`, interruption blocks, `provide`, `error`, `schema`, `data`, `service`, `A!E!R`) produce native TypeScript syntax or name errors ([compiler and tooling](../tooling/compiler-and-tooling.md)). Words such as `effect`, `fork`, `module`, `is` type predicates, and `!` non-null assertions retain their standard TypeScript meanings.
- **VibeLang rules do not run on a body**, except `EK4007`, `EK4008`, and `EK4009`. [Effect lint](../tooling/effect-lint.md) applies to a body wherever it applies to `.ts` files in the project.

### Scope

- **No shared lexical scope:** A body sees only global scope and its own imports—never bindings, functions, `error` classes, imports, types, or services from the containing `.vibe` file (`TS2304`).
- **Importing the containing file:** A body may import its containing `.vibe` file using a string specifier (`import { BadPort } from "./config.vibe"`), forming an ordinary ECMAScript module cycle with standard TDZ rules.
- **No sibling module identifiers (`EK4007`):** A body cannot import a sibling `module` declaration by identifier (`import { x } from parse` inside `module env { }`), because that is not valid standalone TypeScript. Share code through a `.ts` file or merge the bodies.
- **Relative specifiers:** Resolve from the containing `.vibe` file's directory.
- **Case sensitivity:** Module names are case-sensitive (`module Text` and `module text` are distinct modules).

### Evaluation semantics

A module declaration is an ECMAScript module record:

1. **Once at most** per realm, regardless of how many times it is imported.
2. **Only when imported for a value:** An unimported body, or one imported only for types (`import type` or elided imports), is type-checked but never evaluates and emits no JavaScript. `import name;` evaluates it for side effects.
3. **In import order:** Dependencies (including module declarations) evaluate in import and re-export order before the containing module's body. Required matcher initialization precedes source dependencies ([runtime guarantees](../tooling/runtime-guarantees.md)); a TypeScript body arranges its own `Symbol.customMatcher` initialization as a sibling `.ts` file would. Declarations are hoisted, so `import { port } from parse` may appear above `module parse { }`.
4. **Live bindings:** Reassigning an `export let` in the body is observed by importers.
5. **Failure:** An uncaught top-level `throw` or rejected top-level `await` aborts module evaluation before effect code runs (never an Effect error). Wrap retryable initialization in an exported function invoked with `Effect.try`.

### Exports and imports

```ts
// VibeLang                                     // Equivalent TypeScript with ./text.ts
import Counter, { clean, Mode } from text       import Counter, { clean, Mode } from "./text.ts"
import * as tools from text                     import * as tools from "./text.ts"
import type { Shape } from text                 import type { Shape } from "./text.ts"
import text                                     import "./text.ts"
export { clean as tidy } from text              export { clean as tidy } from "./text.ts"
export type { Shape } from text                 export type { Shape } from "./text.ts"
export * from text                              export * from "./text.ts"
export * as textTools from text                 export * as textTools from "./text.ts"
```

- **Never exported (`EK4002`):** `export module text { }` and `export default module { }` are errors; re-export members instead.
- **Not a runtime value (`EK4004`):** `import(text)`, `text.clean`, `typeof text`, and `f(text)` are errors.
- **Lexical binding (`EK4005`):** Declaring `module text {}` beside a `const text`, function, class, import, or another `module text` in the same file is a redeclaration error.
- **Specifiers (`EK4006`):** An identifier specifier naming no declaration in the file, or carrying import attributes, is `EK4006`. String specifiers always resolve files or packages (`from "text"` imports package `text`).

## Thrown-type boundary

Callables exported by a `module` body behave identically to callables imported from a `.ts` file under [`throw` and thrown-type tracking](../effect/throw.md):

1. **Foreign callables:** Every exported function, function-typed `const`, method, and overload signature has thrown type `unknown` unless annotated with JSDoc `@throws {T}`, and rethrows a callback only with `@rethrows p`.
2. **No body inference:** `throw` statements inside the body are not inspected; `readText` above throws `unknown`, and written `@throws` annotations are trusted rather than verified.
3. **Effect code wraps throwing calls:** Calling `port(raw)` unwrapped in `effect` code is an error. `try Effect.try(() => port(raw))` fails with `Cause.UnknownError`; `{ try, catch }` maps the error. Promise-returning functions use `Effect.tryPromise` (`@throws` describes synchronous call failure, not Promise rejection).
4. **Plain VibeLang code rejects known throwing calls:** Calling `port` (with `@throws {RangeError}`) or any function with explicit `@throws {unknown}` in plain code is an error unless enclosed in a `try { … } catch` statement in the same function (e.g., `function safePort(raw: string) { try { return port(raw) } catch { return 0 } }`). Calling an unannotated function (`readText`) remains allowed in plain code while still requiring `Effect.try` in effect code.
5. **`@throws {never}`:** Permits direct calls from any VibeLang code.
6. **Re-exports preserve contracts:** `export { port } from parse` preserves `@throws` in emitted declarations so neither `.vibe` nor `.ts` consumers lose the contract.
7. **`async` VibeLang functions** may throw natively without affecting body semantics.

## Emit, declarations, source maps, and tooling

- **Separate JS module per body:** `main.vibe` with `module parse` emits `main.js` and `main.vibe.parse.js`, with `main.js` importing `"./main.vibe.parse.js"`, guaranteeing ECMAScript evaluation order, live bindings, TDZ, cycle, and top-level `await` semantics. A body in `main.vibex` emits `main.vibex.parse.jsx` under `"jsx": "preserve"` or `main.vibex.parse.js` otherwise.
- **Canonical injective filenames:** The encoded module name preserves `a`–`z`, `0`–`9`, and `_`, and encodes every other Unicode code point as `-<lowercase hex>-` with no case folding or Unicode normalization (`Text` → `-54-ext`, `Über` → `-dc-ber`, `$x` → `-24-x`). Identifier escapes decode before encoding. Output stems use `<source basename>.<encoded>` (e.g., `main.vibe.-dc-ber` or `main.vibex.-dc-ber`) consistently across JS, `.d.ts`, source maps, and emitted imports, preventing case-insensitive filesystem collisions.
- **CommonJS:** Under CommonJS emit, each body emits as a CommonJS module required by `main.js`. `export =` and `import x = require()` inside a body are `EK4008` under any emit target.
- **Declarations:** Emits TypeScript's own declaration file (`main.vibe.parse.d.ts`, `main.vibex.parse.d.ts`, `main.vibe.-dc-ber.d.ts`) beside `main.d.ts`, preserving JSDoc including `@throws`. When a compatibility sidecar `main.d.vibe.ts` references the body, `main.vibe.parse.d.ts` is also written beside that sidecar (adjacent to `main.vibe` or under `vibe.sidecarDir`; see [declaration output](../tooling/declaration-output.md)) as a regenerated emit output (ignored by `include`/glob discovery; explicitly listing it in `files` reports `TS5055`). Inline relative module declarations (`declare module "./x"`) are disallowed (`TS2436`). Re-exporting body symbols from `main.d.ts` preserves exported names, types, JSDoc, and type identity ([API identity](../../design/src/001-functions.md#api-identity)).
- **Source maps:** Each body's virtual source blanks everything outside the body so offsets, lines, and columns match the `.vibe` file. `main.vibe.parse.js.map` and `.d.ts.map` reference `main.vibe`. Under `inlineSources`, only the JavaScript map includes `sourcesContent`; `.d.ts.map` carries none, matching TypeScript.
- **`import.meta` (`EK4009`):** Disallowed anywhere inside a body because a separate emitted module would report its own URL rather than the outer module's. Pass metadata as an argument or use a standalone `.ts` file.
- **Loaders and bundlers:** `vibelang/register`, the Bun plugin, Vite, and unplugin serve each body's canonical filename from the compiled parent, cached by parent version; edits invalidate the body and its importers.
- **Checker, LSP, formatter, and linters:**
  - `tsgo` `contentMappers` maps each body as a virtual `.ts` (or `.tsx` in `.vibex`) file into the `.vibe` file, providing native diagnostics (reported once), hover, completion, signature help, go-to-definition, references, rename across the import boundary, and code actions (e.g., "add import" edits inside the body).
  - The formatter formats the body as `.ts`/`.tsx` indented one level without sorting imports.
  - ESLint exposes a `VibeModuleDeclaration { id, body }` node with TypeScript-ESTree statements in its own scope; Oxlint and Knip analyze bodies as TypeScript.
  - The standalone TypeScript projector projects each body as its own virtual `.ts` or `.tsx` file, preserving the `.tsx` variant for `.vibex` even when a body contains no JSX.
  - **Refactor *Move module to a TypeScript file*:** Extracts a body from `.vibe` to `<name>.ts` (or from `.vibex` to `<name>.tsx`, avoiding case-insensitive collisions), adds `export {}` if required for external-module classification, and rewrites identifier imports (including side-effect imports) to string specifiers. For example, extracting `module view { export const element = <div /> }` from `main.vibex` produces `view.tsx`:

```tsx
// fragment: JSX types come from the project's framework
// module-extraction-twin
export const element = <div />
```

Writing those tokens to `view.ts` instead would fail with `TS1005`, since `jsx` compiler options do not turn `.ts` into `.tsx`.

## Diagnostics

Allocated from the `EK40xx` block (retiring legacy `EK4407` and `EK4408`):

| Code | Rule | Resolution |
| --- | --- | --- |
| `EK4001` | A module declaration below the file's top level (in a block, function, class, or `provide`) | Move it to the top level |
| `EK4002` | `export module name { }` or `export default module { }` | Re-export members: `export { … } from name` |
| `EK4003` | An anonymous module expression `module { … }` | Name it (`module name { … }`) and import from it |
| `EK4004` | The module's name used as a value (`import(name)`, `name.x`, `typeof name`, argument) | Use a static import from `name`, or move to a `.ts` file for dynamic `import()` |
| `EK4005` | The module name redeclares a binding in the file (`const`, function, class, import, or another module) | Rename one binding |
| `EK4006` | An identifier specifier naming no declaration in the file, or carrying import attributes | Fix the name, declare the module, or quote a package name |
| `EK4007` | An identifier specifier inside a body referencing a sibling module | Move shared code to a `.ts` file or merge the bodies |
| `EK4008` | `export =` or `import x = require()` inside a body | Use `export default` or standard `import` |
| `EK4009` | `import.meta` inside a body | Pass metadata as an argument or use a `.ts` file |

Native TypeScript diagnostics remain intact: `module A.B { }`, `declare module C { }`, and other legacy identifier-named namespace forms report `TS1540` alone; `declare module "x" { }` is unchanged; errors inside a body report their native `TS` codes at their `.vibe` source positions.

## Grammar disambiguation

Comparison across the three readings of `module X { … }`:

| Aspect | TC39 module declaration | TypeScript namespace `module X {}` | VibeLang `module X {}` |
| --- | --- | --- | --- |
| `X` is | `const` holding a `Module` object | namespace object (IIFE) | not a value (`EK4004`) |
| Body sees outer scope | no | yes (closure) | no |
| `import` in body | ES imports, sibling declarations by name | `import a = N.b` aliases only | ES imports by string (`EK4007` for names) |
| `export` in body | live module exports | object properties | live module exports |
| Used as | `import { a } from X`, `import(X)` | `X.a` | `import { a } from X` |
| Runs | when first imported; never otherwise | in place as a statement | when first imported; never otherwise |
| Placement | any declaration position, nested, exportable | any statement position, nested | top level, unexported |
| Status | stage 2 | `TS1540` in TypeScript 7 | Active |

Specific token disambiguation rules:

| Text | In a `.vibe` file | Rule |
| --- | --- | --- |
| `module X { }` in a `.ts` file | `TS1540` | Renaming `.ts` to `.vibe` never silently turns a valid TypeScript 7 namespace into a module (TypeScript 5.x files migrate to `namespace`) |
| `module X { }` inside a body | `TS1540` | Body is plain TypeScript |
| `module A.B { }`, `declare module C { }` | `TS1540` alone | Treated as legacy TypeScript namespace syntax |
| `declare module "x" { }`, `declare global { }` | Unchanged | Quoted name never triggers this production |
| `module.exports`, `module.id`, `const module`, `module(…)` | Ordinary identifiers | `module.exports` in VibeLang code remains [platform stdlib](../effect/platform-stdlib.md)'s `EK4402`; inside a body it follows `.ts` |
| `module`⏎`X { }`, `module`⏎`{ }` | Identifier statement, then block | `[no LineTerminator here]` per TC39 and TypeScript |
| `namespace X { }` | VibeLang namespace | Unchanged; not a TypeScript escape |
| `const text = 1` beside `module text { }` | `EK4005` error | Redeclaration error per TC39 |
| `service X {`, `error X {`, `schema X {`, `data X {` | Unchanged | Distinct keywords; no overlap |

## Sources

- TC39 [proposal-module-declarations](https://github.com/tc39/proposal-module-declarations) (`bca890b39bb7`, stage 2)
- TC39 [proposal-module-expressions](https://github.com/tc39/proposal-module-expressions) (`c58d50918de7`, stage 2)
