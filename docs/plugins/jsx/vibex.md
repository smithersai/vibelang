# `.vibex` (VibeLang with JSX)

- **Plugin:** `jsx`
- **Feature:** `.vibex` (VibeLang with JSX)
- **Lowered via:** contentMapper (`.vibex` -> `.tsx`)
- **Status:** Active
- **Origin:** migrated from VIP-39

## Specification

`.vibex` is to `.vibe` what `.tsx` is to `.ts`:

> **A `.vibex` file is a `.vibe` file lowered to a virtual `.tsx` file via the `jsx` plugin's `tsgo` `contentMappers` pipeline and checked/emitted with TypeScript's JSX language variant (`ScriptKindTSX` / `LanguageVariantJSX`). Every JSX production, and its scanning, checking, and emit, is identical to `.tsx`. Every VibeLang production is identical to `.vibe`. Where they compete for the same tokens, `<` in expression position takes its `.tsx` reading. JSX adds no other rule.**

Before its first release, VibeLang ships no quick fixes or codemods of its own; TypeScript's built-in code fixes remain available.

```vibex
// Profile.vibex   tsconfig: "jsx": "preserve", "jsxImportSource": "solid-js"
error ProfileMissing { id: string }

export const loadProfile = effect (id: string) => {
  const users = try Users
  return try users.find(id)
}

export function ProfileCard(props: { name: string; role: "admin" | "member" }) {
  return (
    <section class="card">
      <h2>{props.name |> titleCase(%)}</h2>
      {match (props.role) { when "admin": <Badge/>; default: null; }}
    </section>
  )
}
```

```tsx
// Profile.tsx, the same module in Effect TypeScript
import { Data, Effect } from "effect"

class ProfileMissing extends Data.TaggedError("ProfileMissing")<{ readonly id: string }> {}

export const loadProfile = (id: string) =>
  Effect.gen(function* () {
    const users = yield* Users
    return yield* users.find(id)
  })

export function ProfileCard(props: { name: string; role: "admin" | "member" }) {
  return (
    <section class="card">
      <h2>{titleCase(props.name)}</h2>
      {props.role === "admin" ? <Badge/> : null}
    </section>
  )
}
```

### The file kind

- **`.vibex` = `.tsx` language variant plus VibeLang plugins:** The `jsx` plugin maps `.vibex` files to `.tsx` virtual outputs through `tsgo` `contentMappers` (receiving TypeScript's `ScriptKindTSX` and `LanguageVariantJSX`), applying all VibeLang plugins identically to `.vibe`. No custom `ScriptKind`, `LanguageVariant`, or forked JSX parser is introduced. `.vibe` stays non-JSX; `.ts` and `.tsx` are unchanged. A `.vibex` file containing no JSX is valid.
- **Renaming between `.vibe`, `.tsx`, and `.vibex`:** Renaming `x.vibe` to `x.vibex` changes parsing only where `<` appears in expression position or `</` appears (clashes #1–5 and #39 below). The project still requires `.tsx` settings: without `jsx`, importing `x.vibex` reports `TS6142`, and under `"jsx": "preserve"` the output is `x.jsx`. Renaming `x.tsx` to `x.vibex` changes nothing in its JSX; the rest of the file follows `.vibe` rules.
- **Every `.vibe` rule applies:** [Config and module rules](../tooling/config-files.md), [platform stdlib](../effect/platform-stdlib.md), [Effect modules in scope](../effect/effect-modules-in-scope.md), [Effect globals](../effect/effect-globals.md), [Effect lint](../tooling/effect-lint.md), and all other active VibeLang plugins apply to `.vibex` identically to `.vibe`.
- **No stricter mode:** `.vibex` implies no compiler option, check, or lint rule beyond `.tsx` and `.vibe`.
- **File admission:** Explicit CLI roots, `tsconfig` `files`/`include`, and imported sources select `ScriptKindTSX` for `.vibex`. Unsupported source extensions continue to report `TS6054`.

### `<` in expression position reads as in `.tsx`

- `<T>x` is JSX, never a type assertion; write `x as T`.
- A generic arrow writes `<T,>`, `<T extends U>`, or `<T = D>`. `<T>(x: T) => x` is parsed as JSX. This applies to `effect <T,>(x: T) => x`, `async <T,>(…)`, and generic `catch` handlers (`catch <E,>(e: E) => …`).
- An operand starting with `<` is JSX: `try <A/>`, `fork <A/>`, `join <A/>`, `throw <A/>` (and throw expressions `x ?? throw <E/>`), matching `await <A/>` in `.tsx`.

```vibex
const id = <T,>(x: T) => x
const lift = effect <T,>(x: T) => x
const n = input as number
```

```tsx
const id = <T,>(x: T) => x
const lift = <T,>(x: T) => Effect.gen(function* () { return x })
const n = input as number
```

`effect <T>(x: T) => x` (valid in `.vibe`) is a syntax error in `.vibex` with TypeScript's own diagnostics (`TS1005`), matching `async <T>(x: T) => x` in `.tsx`.

### Inside JSX: names and text are JSX's, `{…}` is VibeLang's

- **Tag names, attribute names, attribute strings, and JSX text are JSX's alone:** `match`, `try`, `effect`, `service`, `data`, `fork`, `join`, `provide`, `is`, and `when` are ordinary names in those positions; `!`, `%`, and `|>` are ordinary characters. `%` in JSX text or attribute strings is never the pipe topic. `<try.all/>` is a member tag on an identifier `try`, never [concurrent `try.all`](../effect/concurrent.md).
- **`{…}` holds a VibeLang expression:** Child containers, attribute containers, and `{...spread}` accept any VibeLang expression (`try`, `match`, `|>` and `%`, `do {}`, `effect {}`, `effect` functions and arrows, `catch`, `is`). Declarations and statements (`provide`, `service`, `data`, `schema`, `error`) are not expressions and belong inside a block (`do {}`, `effect {}`, or a function body).
- **Containers are transparent:** A JSX `{…}` container creates no function, scope, or Effect context. `{try load()}` is valid wherever `try load()` is valid. `return`, `break`, and `continue` inside a `do {}` in a container target the enclosing function or loop ([`do` expressions](../effect/effect-blocks-and-do.md)). An `is` binding binds in the enclosing lexical home ([`match`](../match/match.md)). A written arrow or function retains its ordinary boundary.
- **The pipe topic crosses JSX:** [Pipe operator](../syntax/pipe.md) `ContainsOuterTopic` recurses through JSX containers and arrows per the pinned TC39 spec; only a nested pipe body hides its own topic. JSX text, attribute strings, and names never contain a topic.
- **Attribute values:** Must be a string, a `{…}` container, or an element, as in `.tsx`. `task=effect { … }` is a syntax error (`TS1145`); write `task={effect { … }}`.

```vibex
export effect function Row(id: string) {
  const item = try loadItem(id)
  return (
    <li title="50% off!" onClick={() => select(id)}>
      {item.price |> formatCents(%)}
      {match (item.stock) { when 0: <SoldOut/>; default: <Buy id={id}/>; }}
      <Timer task={effect { return try countdown(item) }} />
    </li>
  )
}
```

```tsx
export function Row(id: string) {
  return Effect.gen(function* () {
    const item = yield* loadItem(id)
    return (
      <li title="50% off!" onClick={() => select(id)}>
        {formatCents(item.price)}
        {item.stock === 0 ? <SoldOut/> : <Buy id={id}/>}
        <Timer task={Effect.gen(function* () { return yield* countdown(item) })} />
      </li>
    )
  })
}
```

### Types and patterns stay VibeLang's

- **VibeLang types everywhere:** Every type position—including JSX type arguments—accepts VibeLang types. `<Task<User!NotFound> run={load} />` passes `Effect.Effect<User, NotFound>`. The [Effect type shorthand](../effect/effect-type-shorthand.md) optional-slot rule terminates a type before `>`, `}`, `/`, and line breaks.
- **Pattern position is not expression position:** After `when`, `is`, `and`, `or`, and `not`, `<` starts TC39's relational pattern (as in `.vibe`), except that `</` scans as `LessThanSlashToken` in every `.vibex` context (clash #39). A relational pattern's operand is a literal, no-substitution template, name path, or signed operand—never a regular expression—so `when < /re/:` is `TS1003` in both `.vibe` and `.vibex`; write a regular-expression pattern as `when /re/:`. A JSX element value goes after the arm's `:`.

```vibex
const view = <Task<User!NotFound> run={load} />
const size = match (n) { when < 5: <Small/>; default: <Big/>; }
```

```tsx
const view = <Task<Effect.Effect<User, NotFound>> run={load} />
const size = n < 5 ? <Small/> : <Big/>
```

### Effects and throws

- **JSX never runs an Effect:** An element does not execute its props. A component is a plain function ([`effect` and `async` functions](../effect/effect-and-async-functions.md))—never implicitly lowered to an Effect or rejected with `TS2786` because of JSX. An Effect-returning event handler returns an unrun Effect unless explicitly executed (e.g., via `runFork`).
- **Elements are not throw-tracked calls:** Under [`throw` rules](../effect/throw.md), JSX elements are not throw-tracked calls (like getters), while expressions inside containers are tracked normally. A `.vibex` component's declaration carries `@throws {never}` ([declaration output](../tooling/declaration-output.md)); runtime component exceptions are left to the JSX framework's error boundary, as in `.tsx`.
- **`try` inside JSX lowers in place:** Under `react`, `react-jsx`, and `react-jsxdev`, TypeScript transforms the element and `try` runs in source order. Under `preserve` and `react-native`, JSX remains in output and the downstream framework compiler decides (for example, Solid wraps intrinsic elements in closures, causing `<div>{try x}</div>` to fail Solid's build with an invalid `yield` inside a closure, identical to `<div>{yield* x}</div>` and `<div>{await x}</div>` in `.tsx`). Bind the value with `const` before the element for framework-independent code.
- **Attributes are object members under throw tracking:** TypeScript checks attributes member by member against the props type, so function attributes must match the prop's call signature ([Assignability](../../design/src/003-failures.md#assignability)). A handler imported from `.ts` with `/** @throws {Error} */` reports `EK0402` against an untagged `onClick`, both in `onClick={handler}` and in `{...{ onClick: handler }}`. Checking a tag against `JSX.ElementType` or `JSX.ElementClass` is not a throw-tracked call site, so imported components are never rejected for what they may throw.

```vibex
export effect function Greeting() {
  const name = try currentUser()
  return <p>Hello, {name}</p>
}
export function SaveButton() {
  return <button onClick={() => runFork(save())}>Save</button>
}
```

```tsx
export function Greeting() {
  return Effect.gen(function* () {
    const name = yield* currentUser()
    return <p>Hello, {name}</p>
  })
}
export function SaveButton() {
  return <button onClick={() => Effect.runFork(save())}>Save</button>
}
```

`SaveButton`'s declaration carries `/** @throws {never} */`; the `<button>` element contributes nothing to its thrown contract.

### Options, output, and declarations

- **Options:** `jsx`, `jsxFactory`, `jsxFragmentFactory`, `jsxImportSource`, `reactNamespace`, and `@jsx` / `@jsxFrag` / `@jsxImportSource` / `@jsxRuntime` pragmas keep their exact `.tsx` semantics, discovered through [config files](../tooling/config-files.md) (`vibe.config.json` → `tsconfig.json` → `jsconfig.json`). A project without `jsx` receives `TS17004` at elements and `TS6142` at imports. No VibeLang-specific option alters JSX behavior.
- **Output filenames:** `x.vibex` emits `x.jsx` under `"jsx": "preserve"` and `x.js` otherwise (`react-native` keeps JSX in `x.js`), matching `x.tsx` and extending [compiler and tooling](../tooling/compiler-and-tooling.md)'s `.vibe` → `.js` rule. With `rewriteRelativeImportExtensions`, a relative `./x.vibex` specifier in emitted JavaScript rewrites to `./x.jsx` under `preserve` and `./x.js` otherwise, decided by the target file's actual output.
- **Declarations and specifiers:** `x.vibex` writes public `x.d.ts` to `outDir` and compatibility sidecar `x.d.vibex.ts` beside the source (or under `vibe.sidecarDir`; see [declaration output](../tooling/declaration-output.md)), which stock `tsc` resolves under `allowArbitraryExtensions`. Neither contains JSX or VibeLang syntax. The public `x.d.ts` is API-identical to the `.tsx` twin's `.d.ts`, aside from generated `@throws {never}` tags where the twin had no authored throw contract.
  - Ordinary package declarations use the native twin's relative specifiers: `./user.vibe` is declared as `./user.ts` and `./App.vibex` as `./App.tsx`; written `./user.js`, `./App.jsx`, `./user`, and native `./plain.ts` retain their spelling. Synthesized import types follow TypeScript's spelling for the twin under the same imports and tsconfig.
  - Compatibility sidecars keep VibeLang source references (`./user.vibe`, `./App.vibex`), relocated to the selected compatibility declaration when necessary to preserve source identity. Neither `allowImportingTsExtensions` nor `rewriteRelativeImportExtensions` rewrites declaration specifiers.
- **Source maps:** `x.js.map` / `x.jsx.map` and `x.d.ts.map` reference `x.vibex`. Under `inlineSources`, only the JavaScript map carries `sourcesContent`; `.d.ts.map` carries no `sourcesContent`, matching TypeScript. JSX nodes keep TypeScript's positions and lowered VibeLang nodes map back to their source keywords.
- **Diagnostics:** JSX errors keep their TypeScript codes; VibeLang errors keep their `EK` codes. The `jsx` plugin adds no new diagnostics (`EK39xx` remains reserved).

```jsonc
// tsconfig.json, identical for the .tsx project
{ "compilerOptions": { "jsx": "preserve", "jsxImportSource": "solid-js", "declaration": true, "outDir": "dist" } }
```

```text
src/Profile.vibex  ->  dist/Profile.jsx, dist/Profile.d.ts, src/Profile.d.vibex.ts
src/Profile.tsx    ->  dist/Profile.jsx, dist/Profile.d.ts
```

### Imports and module resolution

`.vibe`, `.vibex`, `.ts`, and `.tsx` import and re-export each other freely. Resolution treats `.vibex` as `.vibe`'s `.tsx`:

| Specifier | Tries, in order |
| --- | --- |
| `./App`, `./App.js` | `App.ts`, `App.tsx`, `App.vibe`, `App.vibex`, `App.d.ts`, then JavaScript |
| `./App.jsx` | `App.tsx`, `App.ts`, `App.vibex`, `App.vibe`, `App.d.ts`, `App.jsx`, `App.js` |
| `./App.vibe` | `App.vibe`, `App.vibex`, `App.d.ts` |
| `./App.vibex` | `App.vibex`, `App.vibe`, `App.d.ts` |

- These lookup orders apply after TypeScript's `exports`, `imports`, `paths`, `moduleSuffixes`, and resolution-mode rules select a lookup; `NodeNext` still requires extensions where `.tsx` does. A live source beats its sidecar.
- Written source extensions mirror TypeScript's `.ts`/`.tsx` cross-substitution (`./App.vibe` falls back to `App.vibex`, and `./App.vibex` falls back to `App.vibe`, when only the other exists).
- Output collisions follow the selected native output paths, matching `App.ts` beside `App.tsx` (`TS5055`/`TS5056`): under `"jsx": "preserve"` with declarations off, `App.vibe` and `App.vibex` emit `App.js` and `App.jsx` and coexist; with declarations enabled both write `App.d.ts`, and under `"jsx": "react"` both write `App.js`, so those collide. Their compatibility sidecars remain distinct (`App.d.vibe.ts` and `App.d.vibex.ts`).

```vibex
// main.vibex
import { ProfileCard } from "./Profile"      // Profile.vibex
import { format } from "./format.js"         // format.vibe
```

```tsx
// main.tsx
import { ProfileCard } from "./Profile"      // Profile.tsx
import { format } from "./format.js"         // format.ts
```

## Token and grammar disambiguation (39 cases)

Every boundary where JSX and VibeLang syntax interact. Only rows #1–5 and #39 change meaning when renaming `.vibe` to `.vibex`.

### `<`: angle brackets

| # | `.vibex` snippet | VibeLang reading | JSX reading | `.tsx` / TypeScript behavior | Rule |
| --- | --- | --- | --- | --- | --- |
| 1 | `const id = <T>(x: T) => x` | generic arrow | element `<T>` | `<` Identifier is an arrow only before `,`, `=`, or `extends` (`TS17008`, `TS1382`) | `.tsx`'s: write `<T,>`, `<T extends U>`, or `<T = D>` (same for `async <T,>`) |
| 2 | `const id = effect <T>(x: T) => x` | effect arrow (valid in `.vibe`) | `effect<T>(x: T)` generic call | `TS1005` | `.tsx`'s: write `effect <T,>(x: T) => x`; no new diagnostic |
| 3 | `const s = <string>y` | type assertion | element `<string>` | `<` in unary expression parses JSX (`TS17008`) | `.tsx`'s: write `y as string` (same inside containers and after `try`: `try <Eff>y` is JSX) |
| 4 | `fork <A/>`, `join <A/>`, `try <A/>`, `throw <A/>` | operand is a type assertion | operand is JSX, like `await <A/>` | `await <b/>` and `throw <b/>` accept JSX operands | `.tsx`'s: operands of `try`, `fork`, `join`, and [throw expressions](../effect/throw-expressions.md) (`x ?? throw <E/>`) are `UnaryExpression`s, and `throw` statements take an `Expression`, so `<` starts JSX in all of them. Synchronous VibeLang `throw` remains `EK0401` |
| 5 | `x catch <E,>(e: E) => 1` | generic arrow handler | generic arrow needs `<E,>` | no `catch` expression in TS | `.tsx`'s: generic arrow handler requires `<E,>` |
| 6 | `<const const={1}/>` | element `const` | generic-arrow `const T` lookahead | arrow lookahead runs first (`TS1359`, `TS1139`) | `.tsx`'s: keyword tag names parse only once outer lookahead selects JSX |
| 7 | `<Box v={id<T>(x)} less={a < b} />` | type arguments or comparison | type arguments or tag opener | speculative type-argument parse with rollback | Agrees: unchanged |
| 8 | `<Box<Array<T>> v={n >> 1} />` | type closers, shift | tag `>` | type arguments vs expression rescan | Agrees: unchanged; no global `>>` splitting |
| 9 | `<>{x}</>` | (none in `.vibe`) | fragment | JSX fragment | Fragment |
| 10 | `<a:b c:d="1"/>`, `<Foo.Bar/>`, `<a:b.c/>` | member access, type colon | namespaced and member tags | `<a:b.c/>` is `TS1003` | `.tsx`'s; downstream transforms (e.g., Babel `throwIfNamespace`) decide framework support |
| 11 | `match (n) { when <b/>: 1; default: 2; }`, `x is <b/>` | relational pattern `< b` | element `<b/>` | no patterns in TS | `.vibe`'s: pattern position never starts JSX (`< b` followed by syntax error at `/`; `when < 5` works) |
| 12 | `error Timeout`⏎`<App />` | `<` continues `error` only on the name's line, so a bodyless `error` then a JSX statement | JSX statement | n/a | Bodyless `error` ends at the line break; `<App />` starts a JSX statement (and `<T,>(x: T) => x` is not consumed as error type parameters `EK1303`) |
| 39 | `a </b/.source.length`, `match (s) { when </b/: 1; default: 2; }` | `<`, then a regular expression | `</`, a closing-tag token | `LessThanSlashToken` under `LanguageVariantJSX` in all contexts unless `/*` starts a comment (`TS1005`) | `.tsx`'s everywhere, including patterns: write `a < /b/`. A relational pattern never takes a regex (`when < /b/:` is `TS1003` in both file kinds); a regex pattern is `when /b/:` |

### `!`: Effect types and bangs

| # | `.vibex` snippet | VibeLang reading | JSX/TS reading | `.tsx` / TypeScript behavior | Rule |
| --- | --- | --- | --- | --- | --- |
| 13 | `<Comp<User!NotFound> v={1} />` | `Effect.Effect<User, NotFound>` | JSDoc non-null `User!` (`TS17019`) | JSX type arguments parse as types | `.vibe`'s: every type position uses VibeLang types |
| 14 | `{u!.name}`, `{!x}`, `{x != y}`, `{x !== y}` | non-null, not, inequality | same | container parses expression | Agrees: `!` rescanning applies only inside types |
| 15 | `const p: User!!=src` inside `{do { … }}` | omitted slots, then `=` | `!=` | scanner tokenizes `!=` | [Effect type shorthand](../effect/effect-type-shorthand.md) type-only rescan, unchanged |
| 16 | `{x as A!!}`, `<Comp<A!!>>text</Comp>`, `(): JSX.Element!! => <div/>` | optional `R` omitted | — | — | `}`, `>`, `/`, `=>`, `{`, and line breaks never start a type, so `R` ends there |
| 17 | `{x as A!! < 3}` | `R` omitted, then `< 3` comparison | — | `<` is binary here; JSX cannot start | [Effect type shorthand](../effect/effect-type-shorthand.md): `R` ends before binary `<` |
| 18 | `<T extends User!NotFound>(v: T) => v` | constrained generic arrow with Effect constraint | arrow (`extends` disambiguates) | JSX override selects arrow, then parses type | Agrees |

### Names

| # | `.vibex` snippet | VibeLang reading | JSX reading | `.tsx` / TypeScript behavior | Rule |
| --- | --- | --- | --- | --- | --- |
| 19 | `<try/> <match/> <effect/> <service/> <data/> <fork/> <join/> <provide/> <catch/> <when/> <is/>` | keywords | intrinsic tag names | JSX tag identifier scanning | Names (including `fork`/`join` inside `effect` code and legacy words) |
| 20 | `<Show when={x} is="a" match={1} try={2} effect={3} fork provide="y" />` | keywords | attribute names | JSX attribute identifier scanning | Names (Solid's `<Show when>`, `<Match when>`, and Web Components `is` work) |
| 21 | `<try.all/>`, `<fork.in/>`, `<fork.scoped/>` vs `{try.all [a, b]}` | concurrent `try` / `fork` forms | member tags | JSX member element name | Tags: member of identifier `try` (`TS2304`). Inside `{…}`: [concurrent `try`](../effect/concurrent.md) / [`fork`](../effect/fork.md) |
| 22 | `<Match />`, `<Option />` with no import | Effect module in scope | component name | identifier resolution | Ordinary resolution: finds Effect's module (`TS2604` not a component); an explicit import (e.g., `import { Match } from "solid-js"`) shadows it |
| 23 | `<map>`, `<select>` | Effect globals | intrinsic string tags | lowercase tags are never value identifiers | Agrees |
| 24 | `{ effect m<T>(x: T) {} }`, `class C { effect render() { return <b/> } }`, `data Box<T> {…}` | type parameters after declared name | — | — | `<` after a name in a declaration is type parameters, never JSX |

### Text, strings, and comments

| # | `.vibex` snippet | VibeLang reading | JSX reading | `.tsx` / TypeScript behavior | Rule |
| --- | --- | --- | --- | --- | --- |
| 25 | `<p>a \|> b</p>` | pipe | text with bare `>` | `TS1382` | `.tsx`'s: write `{"\|>"}` or `\|&gt;` |
| 26 | `<p>Hi! 50% off</p>`, `x \|> <b title="%">%</b>` | non-null, topic | text, attribute string | JSX text / attribute value | Text: `%` is literal text, not a pipe topic (missing topic reports `EK2301`) |
| 27 | `<Box title="{try p}" />` | interpolated `try` | quoted string | JSX attribute string (no interpolation) | String |
| 28 | ``{`! % \|> ${x}`}``, `{/[!%>]/.test(s)}`, `{/* try p */}`, `<p>// text</p>` | templates, regex, comments | same, and text | unchanged lexical states | Agrees |

### Containers: VibeLang forms inside JSX

| # | `.vibex` snippet | VibeLang reading | JSX reading | `.tsx` / TypeScript behavior | Rule |
| --- | --- | --- | --- | --- | --- |
| 29 | `<div>{match (x) { when 0: <Zero/>; default: <Other/>; }}</div>` | `match`; inner `{ ; }` are its arms | first `}` closes container | container expression owns nested braces up to matching `}` | VibeLang's: inner braces and `;` belong to `match` |
| 30 | `x \|> <Box f={() => %}>{%}</Box>`, `{n % 2}` | topic captured through JSX and arrow; remainder | no `\|>` in TS | container expressions | `ContainsOuterTopic` recurses through containers and arrows; only a nested pipe body hides a topic. `n % 2` is remainder |
| 31 | `<Box task={effect { return 1 }} value={{ effect: 1 }} />` | Effect block vs object literal | container holding object | container consumes outer braces only | VibeLang's: `{effect {…}}` is an Effect block, `{{…}}` is an object |
| 32 | `<Box task=effect { return 1 } />`, `<Box v=do { 1 } />` | bare VibeLang value | attribute expects string, `{…}`, or element | `TS1145` | `.tsx`'s: rejected; wrap in `{…}` |
| 33 | `function f() { return <Box v={do { return 7 }} /> }` | `return` leaves `f` | no `do` in TS | container creates no function | [`do` expression](../effect/effect-blocks-and-do.md): `return` leaves `f` without an IIFE wrapper. If `do` lowers to statements, everything preceding it in the element (tag, earlier attributes, spreads, children) evaluates first, once, in source order ([Evaluation order](../../design/src/002-running.md#evaluation-order)). Under `preserve` and `react-native`, earlier attribute expressions (e.g., `a={props.a}`) are evaluated once as values rather than re-read by the framework |
| 34 | `<Box ok={x is { let name }} label={name} />` | binding in enclosing lexical home | prop | no `is` in TS | [`match`/`is`](../match/match.md): binds in enclosing home with its TDZ rules; JSX adds no scope |
| 35 | `{provide Live { … }}`, `{service S {…}}`, `{error E}` | statements / declarations | container expects expression | syntax error | Not expressions; place inside `do {}`, `effect {}`, or a function body |
| 36 | `{render { return 1 }}` | denied trailing block | container, then stray block | syntax error | [Trailing blocks are denied](../archived/trailing-blocks-denied.md): syntax error |
| 37 | `return`⏎`<div/>`; `effect`⏎`(x) => x` | ASI and modifier lookahead | same | line-terminator rules | Agrees: existing no-line-terminator rules |

### Semantics

| # | `.vibex` snippet | Two readings | `.tsx` behavior | Rule |
| --- | --- | --- | --- | --- |
| 38 | `effect function f() { return <div>{try load()}</div> }` under `"jsx": "preserve"` with Solid | `try` runs in place, or framework moves it | Solid wraps intrinsic elements in closures (`(() => {…})()`), so `yield*` and `await` inside `<div>{yield* x}</div>` or `<div title={yield* x}/>` fail Solid's build, while `<Comp v={yield* x}/>` and a hoisted `const` succeed | No language rule: fails loudly identically to `.tsx`; bind with `const` before the element |

## Design rationale and rejected alternatives

### Rejected surface designs

| Design | Precedent | Why not chosen |
| --- | --- | --- |
| JSX in every `.vibe` file | Flow, Babel, ReScript, CoffeeScript 2 | Breaks `<T>x`, `try <T>x`, and `effect <T>(x) => x` in existing `.vibe` code; TypeScript solves this with a second extension (`.tsx`). |
| Per-file pragma only | Deno / Babel `@jsx…` pragmas | LSPs, editors, and bundlers select language mode from the file extension before reading contents. Pragmas still work inside `.vibex`. |
| Builder DSL without markup | Kotlin Compose, Swift result builders, Flutter | Prevents direct migration of `.tsx` modules; trailing blocks are not part of VibeLang. |
| UI macros | Rust `view!`, `html!`, `rsx!` | Separate dialect outside TypeScript's JSX typing and formatting ecosystem. |
| Single-file components | Svelte, Vue | Requires a separate template language and virtual-file layer; `.vibex` lowers directly to `.tsx`. |
| Custom Effect-aware JSX semantics | — | Breaks downstream JSX compilers (React, Solid, opentui) that own JSX runtime semantics. |

### Rejected `.vibex` rule proposals

| Idea | Why rejected |
| --- | --- |
| `EK3901`/`EK3902`: ban `try`/`fork`/`join`/`try.all` directly in JSX | Solid's failure is already a loud build error on intrinsic elements only (component props and `react-jsx` work); a blanket ban rejects valid React code, and a `preserve`-only ban makes syntax validity depend on emit config. |
| Dedicated error for `effect <T>(x) =>` | `async <T>(x) =>` already reports `TS1005` in `.tsx`; TypeScript authors already use `<T,>`. |
| Suppress generated `@throws` in `.d.ts` for `.tsx` byte identity | Not JSX-specific; `.ts` → `.vibe` shares the exact same `@throws {never}` declaration contract. |
| Treat JSX elements as throw-tracked calls | React's `jsx()` does not invoke components; Solid's does. Tracking would force `unknown` throws on every imported component. |
| Hide pipe topics across arrows inside JSX | Pinned TC39 `ContainsOuterTopic` hides topics only at nested pipe bodies. |
| Keep `fork <A/>` as a comparison | `fork`'s operand is a `UnaryExpression`, matching `try` and `await`. |
| Exclude `.vibe` when resolving `.jsx` specifiers | TypeScript resolves `./x.jsx` to `x.ts`; `.vibe` mirrors `.ts`. |
| Require users to configure `.vibex` in Vite framework plugins | Bundler plugins hand off virtual `.jsx` IDs that framework filters match automatically (manual config stays documented fallback only). |
| Editor language ID `vibelangreact` | Language ID is `vibex`, matching `vibe` and the file extension. |
| Custom `ScriptKindVibeX` | Unnecessary; file extension carries dialect selection via `contentMappers`. |
| Auto-hoisting quick fix for `try` in JSX | Hoisting one child ahead of earlier props silently reorders evaluation. |

### Lessons from prior ecosystems

- **TypeScript `.tsx`:** Removing `<T>x` and requiring `<T,>` for generic arrows establishes the exact disambiguation `.vibex` inherits.
- **Babel / Flow:** Backtracking between JSX and generic arrows makes external tooling fragile; a dedicated `.vibex` extension avoids it.
- **ReScript JSX v4:** Converging back to host JSX semantics avoids framework mismatch.
- **Swift result builders / Rust UI macros / Svelte / Vue / MDX 2 / E4X:** Preserving standard `.tsx` grammar without custom JSX inference or runtime keeps type checking, formatting, and framework compilers compatible.
