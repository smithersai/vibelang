# `match` expressions and exhaustiveness checking

- **Plugin:** `match`
- **Feature:** `match` expressions and exhaustiveness checking
- **Lowered via:** contentMapper + `checkFile`/`queryType`
- **Status:** Active
- **Origin:** migrated from VIP-7

## Specification

The `match` plugin implements TC39 pattern matching (`match`, `async match`, and `is`) with syntax-directed lowering through the `tsgo` `contentMappers` pipeline and compile-time exhaustiveness checking (`EK4701`) through `checkFile`/`queryType`.

```ts
error NotFound { id: string }
error DbError { message: string }
const guest = "guest", fallback = "fallback", retryable = true
const reconnect = () => "reconnecting"
export const label = (e: NotFound | DbError | Option.Option<string>) => match (e) {
  when NotFound: guest;                // NotFound's Symbol.customMatcher decides
  when Option.Some(let v): v;          // retained fixed check for Effect's Option
  when DbError and if (retryable): reconnect();
  default: fallback;
}
```

### Pinned TC39 grammar and semantics

- `match`, `when`, `is`, patterns, guards, `and`/`or`/`not`, and `default` follow the TC39 pattern-matching proposal pinned to `tc39/proposal-pattern-matching` commit `ba73ffe42f30f0cf56ece28bebdc28f955f2a52e` (2025-10-03), vendored with explicit reconciliations in [`tc39-pattern-matching/`](tc39-pattern-matching/README.md). Snapshot updates are deliberate, never automatic.
- Every `match` arm ends with `;`, including the last arm (a newline is not a separator).
- The full proposal is supported, including regular-expression patterns, relational patterns, and `async match`.
- `match` is plain JavaScript, not an Effect: arms are tested in order, and the subject is evaluated once.
- **Syntax-directed lowering:** Lowering translates `match` into ordered `if` tests terminating in `$noMatch()` (which throws `new TypeError()`). There is no type-directed `$assertMatch` codegen—the subject's static type never chooses the runtime test, and exhaustiveness checking never alters what runs.
- Before its first release, VibeLang ships no quick fixes or codemods of its own; TypeScript's built-in code fixes remain available.

### `throw` arms and `async match`

- **`throw` arms:** Follow the [`throw` rules](../effect/throw.md): a `throw` arm fails the Effect in `effect` code, rejects the Promise in an `async match`, and reports `EK0401` in other synchronous VibeLang code.
- **Explicit `async match` body contexts:** `async match` uses `[~Yield, +Await, ~Return, ~Effect]` across its subject, patterns, guards, and arm expressions (see the [pinned snapshot reconciliations](tc39-pattern-matching/README.md#reconciliations-with-the-drafts-text)). `await` is allowed and thrown exceptions reject the Promise. Nested source callables retain their own contexts.
- **`async match` in `effect` code:** Runs as a plain async boundary inside its own `async` arrow through an explicit bridge: `try promise(() => async match (b) { … })`.
- **Leaving an `async match` (`EK0706`):** A `return` belonging to an `async match`, or a `break`/`continue` whose target lies outside it, reports `EK0706` across the subject, patterns, guards, and arm expressions (including inside a `do` expression). Nested functions keep their own `return`, and jumps to targets inside the `async match` follow ordinary rules. Ownership and targets are determined from source semantics, not from the lowered async function.
- **Result type:** For arm-type union `U`, `async match` has type `Promise<Awaited<U>>`, with native async-return adoption and TypeScript's Promise-like/thenable checks (a returned Promise is adopted rather than nested).

### Custom matchers, classes, built-ins, and Effect fixed checks

- **The matcher key (`Symbol.customMatcher`):** Runtime initialization ([runtime guarantees](../tooling/runtime-guarantees.md), [Runtime guarantees](../../design/src/008-runtime.md)) defines global `Symbol.customMatcher` when absent as `Symbol.for("Symbol.customMatcher")`. An existing host symbol retains its identity; own matchers and runtime helpers use that actual key. Native counterparts select the host key when present and the registry key otherwise. Neither Effect nor built-in constructors are patched at runtime.
- **VibeLang `error` and `schema error` classes:** Receive an own `Symbol.customMatcher` that tests `_tag`, so `when NotFound:` matches across copies of a package.
- **Own matchers only:** A class pattern reads `Symbol.customMatcher` only when it is the class's own property. Inherited static matchers stay unused (otherwise a `.ts` `class Sub extends NotFound {}` would match every `NotFound` because the base matcher tests `_tag`).
- **Retained Effect fixed checks (40 total):** Without patching Effect at runtime, the compiler recognizes 40 Effect patterns by resolved binding (aliases included, shadowing excluded) and tests them with their module's own guard (`isX`). The subject's static type never selects the test:
  - **6 ADT patterns:** `Option.Some`, `Option.None`, `Exit.Success`, `Exit.Failure`, `Result.Success`, and `Result.Failure`. For example, `Option.Some` tests `Option.isOption(s) && Option.isSome(s)` and extracts `[s.value]`; `Option.None` tests `Option.isOption(s) && Option.isNone(s)` and extracts `[]`. A plain `{ _tag: "Some", value: 1 }` matches neither. See [Retained fixed patterns](../../design/src/004-match.md#retained-fixed-patterns) for all six definitions.
  - **34 Effect tagged-error patterns (effect 4.1.1):** 12 root constructors with a literal `_tag` and companion `isX` guard (`Cause.TimeoutError` → `Cause.isTimeoutError(s)`, `Schema.SchemaError` → `Schema.isSchemaError(s)`, and the remaining root constructors listed in the Pattern Matching chapter), 21 subpath constructors across public `effect/…` modules (`AiError`, `McpClientError`, `CryptoError`, `CsvError`, `EncodingError`, `JsonArrayError`, `NdjsonError`, `TarError`, `XmlError`, `ZipError`, `GraphQLClientError`, `CookiesError`, `HeaderParseError`, `HttpBodyError`, `HttpClientError`, `HttpServerError`, `MultipartError`, `DatagramSocketError`, `SocketError`, `SqlError`, `WorkerError`), plus `effect/jose`'s `JoseError` (`isJoseError`). A bare pattern runs the guard; an extractor matches `[s]`; an arity mismatch fails to match. Bumping the pinned [Effect version](../effect/effect-version.md) regenerates this inventory.
- **Ordinary classes (`instanceof`):** Any class without an own `Symbol.customMatcher` (and not a retained fixed pattern, built-in, or VibeLang declaration) matches via `subject instanceof C`, then destructures per the proposal. Because compiled JavaScript cannot portably read TC39's `[[ConstructedBy]]` internal slot without patching `Function.prototype`, an object whose prototype changed after construction does not match, while `Object.create(C.prototype)` does.
- **Built-in class patterns:** `Array` tests `Array.isArray(subject)`. Every other built-in (`Error` and subclasses, `AggregateError`, `Date`, `RegExp`, `Map`, `Set`, `WeakMap`, `WeakSet`, `Promise`, typed arrays, `ArrayBuffer`) tests `subject instanceof C`. Cross-realm built-ins other than `Array` fail `instanceof`.
- **Primitive class patterns:** `String`, `Number`, `Boolean`, `BigInt`, and `Symbol` test the primitive or its boxed object (e.g., `typeof s === "string" || s instanceof String`) and extract `[s]` for a primitive or `[s.valueOf()]` for a boxed object.
- **Non-class callables:** For a callee with no own `Symbol.customMatcher` that is not a retained fixed pattern, built-in, or VibeLang declaration:
  - A construct signature uses `subject instanceof C` (bare patterns only; extractors report `EK0704`).
  - Call signatures only invoke `C(subject, { matchType })` preserving receiver, requiring return type `boolean` for a bare pattern and `Iterable<unknown> | false` for an extractor. Any other return type, or a callee with neither signature (`any`, `unknown`, `Function`), reports `EK0702`. A type predicate narrows the subject as `if (p(s))` does.
- **Extractors on ordinary classes (`EK0704`):** When a class pattern takes the construct-signature path without an own `Symbol.customMatcher`, `when C(…)` with any argument count (including `()`) can only fail or throw `TypeError` and reports `EK0704`. Write `when C:` or `when C and { p1: let a, p2: let b }:`.
- **Non-class VibeLang values (`EK0702` / `EK3004`):** A class pattern naming a `data` declaration or variant constructor, a `schema` declaration, a `service`, or a `Context.Reference` is a compile error (`EK0702`; a `service` keeps `EK3004`).
- **Extractor arity lint (`EK0703`):** When a class or fixed pattern's extracted list has a statically known length and an extractor without a rest pattern has a different argument count, [Effect lint](../tooling/effect-lint.md) reports warning `EK0703` (manual forms `when X:` and `when X(let e):`). Matching behavior is unchanged.

### Exhaustiveness checking (`EK4701`)

A `match` with no `default` arm over a finite checked union that misses at least one case reports `EK4701` via the plugin's `checkFile`/`queryType` hook. Exhaustiveness checking only reports diagnostics; it never changes runtime tests, result inference, or narrowing. (The earlier `EK0708` code is retired.)

- **Subject normalization and generic/refined domains:** Coverage normalization begins with the TypeScript type of the subject expression at its evaluation point (including represented flow refinements), using its effective base constraint when one exists. Finite constrained type parameters are checked conservatively over that constraint; unconstrained or broad parameters stay open. A represented intersection refinement may reduce the domain; a bare type parameter keeps its whole constraint even after a guard. Literal, boolean, enum, and tag-case identities are preserved without apparent-type boxing.
- **Checked subject domains:** Union members are normalized (`boolean` to `true | false`, enums to members, `data` types to variants, `Option` to `None | Some`, `Exit` and `Result` to `Success | Failure`). `EK4701` applies when every normalized member is one of:
  - a literal, `null`, `undefined`, or an enum member;
  - a `data` variant, `error`, or `schema error` instance;
  - one of the six `Option`/`Exit`/`Result` cases or a retained Effect error;
  - an object, interface, or class instance discriminated by any literal-typed field (string, number, bigint, boolean, enum, `null`, `undefined`, `unique symbol`, or a union of those, including nested unions and mixtures of `_tag` and other discriminant fields; see [Exhaustiveness](../../design/src/004-match.md#exhaustiveness)). An optional discriminant property includes `undefined` as a case, so `{ _tag?: "A" } | { _tag: "B" }` leaves the absent tag uncovered.
  - Any member outside these kinds disables the exhaustiveness check for that `match`.
- **Coverage rules:**
  - Only unguarded arms contribute coverage; a guarded arm (`and if (…)`) covers nothing.
  - A bare binding covers all members.
  - Bare fixed patterns (`when Option.Some:`, `Option.None`, `Exit.Success`, `Exit.Failure`, `Result.Success`, `Result.Failure`) cover their case just as extractor forms (`when Option.Some(let v):`) do; the extracted-length rule applies only when an argument list is written.
  - A generated error's bare or single-binding pattern covers each member's matching tag case, including a plain object with that tag; any other tag cases on that member remain.
  - Object patterns cover a member when testing its literal discriminant and every other tested property is required on that member (matching `"x" in s` narrowing). Members sharing a tag are covered one at a time.
  - `or` covers the union of its branches.
  - **Irrefutable conjunction captures:** An irrefutable capture on either side of `and` preserves the other pattern's coverage, including nested conjunctions and captures inside property or extractor arguments. A conjunction of only irrefutable captures covers every member. Two refutable conjuncts provide no coverage proof; property presence tests and guards keep their existing rules.
  - `not`, regex, relational, array, built-in, and user-matcher patterns cover nothing.

### Static typing, negation, and control-flow narrowing

- **Arm types and bindings:** Patterns type as their TypeScript counterpart: a `match` has the union of its arm types (a `throw` arm contributes `never`), the subject narrows in each arm according to TypeScript's narrowing of the arm's test, and each `let` binding receives the type TypeScript assigns in the counterpart.
- **`error` pattern narrowing:** `when NotFound(let e):` and `when NotFound:` narrow to the subject's own members whose `_tag` is `"NotFound"` when present (as `Effect.catchTag` does); only otherwise (`unknown`, `any`, or a non-union object type) does the binding take the declared class type.
- **Negation (`not P`):** Uses only the TypeScript false-branch narrowing of `P`'s actual recognition test: literals use equality, ordinary classes use `!(s instanceof C)` (only when the positive dispatch path is `s instanceof C`), primitive/built-in adapters use their specified tests, retained Effect patterns use their module guards, generated tagged errors use their tag tests, and own matchers or predicates negate their invocation. An arbitrary `boolean`-returning matcher establishes no narrowing on either branch, and `not` adds no exhaustiveness coverage.

```vibe es
class OnlyNumbers {
  readonly kind = "instance"
  static [Symbol.customMatcher](s: unknown, _hint: { matchType: "boolean" }): boolean {
    return typeof s === "number"
  }
}
function matcherComplement(s: OnlyNumbers | number) {
  return match (s) { when not OnlyNumbers: s; default: "number"; }
}
// Replacing the negated arm result with s + 1 is TS2365: the matcher does not narrow s.
class Plain { readonly kind = "plain" }
function ordinaryComplement(s: Plain | number) {
  return match (s) { when not Plain: s + 1; default: 0; }
}
```

```ts effect
import { Effect, Exit } from "effect"

const complementMatcher: unique symbol =
  ((Symbol as typeof Symbol & { readonly customMatcher?: symbol }).customMatcher ?? Symbol.for("Symbol.customMatcher")) as any
class OnlyNumbers {
  readonly kind = "instance"
  static [complementMatcher](s: unknown, _hint: { matchType: "boolean" }): boolean {
    return typeof s === "number"
  }
}
function matcherComplement(s: OnlyNumbers | number) {
  if (!OnlyNumbers[complementMatcher](s, { matchType: "boolean" })) return s
  return "number"
}
function rejectedComplement(s: OnlyNumbers | number) {
  if (!OnlyNumbers[complementMatcher](s, { matchType: "boolean" })) {
    // @ts-expect-error TS2365: a boolean-returning matcher establishes no narrowing
    return s + 1
  }
  return 0
}
class Plain { readonly kind = "plain" }
function ordinaryComplement(s: Plain | number) {
  if (!(s instanceof Plain)) return s + 1
  return 0
}
const instance = new OnlyNumbers()
const matcherExit = Effect.runSyncExit(Effect.sync(() => [
  matcherComplement(instance) === instance,
  matcherComplement(7),
  ordinaryComplement(new Plain()),
  ordinaryComplement(7)
]))
console.log(matcherExit) // Success([true, "number", 0, 8])
```

- **Default arm control flow:** A `default` arm follows TypeScript control flow after preceding ordered pattern and guard tests fail, including cached reads and source mutations. This is independent of exhaustiveness coverage: a predicate can narrow its false branch without covering a case, and a failed guard does not establish that its positive predicate failed (never subtract a coverage set in place of control-flow analysis).

```vibe es
function isText(s: string | number): s is string { return typeof s === "string" }
function classifyDefault(s: string | number) {
  return match (s) { when isText: s.length; default: String(s); }
}
function guardedDefault(s: string | number) {
  return match (s) {
    when isText and if (false): 0;
    default: typeof s === "string" ? s.length : s;
  }
}
const adoptedResult: Promise<number> = async match (true) { default: Promise.resolve(7); }
```

```ts effect
import { Effect, Exit } from "effect"

function isText(s: string | number): s is string { return typeof s === "string" }
function classifyDefault(s: string | number) {
  if (isText(s)) return s.length
  return String(s)
}
function guardedDefault(s: string | number) {
  if (isText(s) && false) return 0
  // @ts-expect-error the failed guard leaves both string and number possible
  const numberOnly: number = s
  return typeof s === "string" ? s.length : s
}
const adoptedResult: Promise<number> = (async () => Promise.resolve(7))()
const resultFlowExit = await Effect.runPromiseExit(Effect.gen(function* () {
  return [
    classifyDefault("text"),
    classifyDefault(7),
    guardedDefault("text"),
    guardedDefault(7),
    yield* Effect.promise(() => adoptedResult)
  ]
}))
console.log(resultFlowExit) // Success([4, "7", 4, 7, 7])
```

- **Project compiler options and extraction presence:** Pattern bindings have their TypeScript counterpart's types under the project's options (`exactOptionalPropertyTypes`, `strictNullChecks`, etc.). Proven element or key presence prevents `noUncheckedIndexedAccess` from adding artificial `undefined` without removing actual payload `undefined`. Pattern keys are not dotted reads under `noPropertyAccessFromIndexSignature`; written indexed and dotted reads keep those options. Emitted counterparts carry extraction presence in their types (for example, via a checked iterator result; a raw array-length guard alone is not that proof).

### Lexical cells, binding homes, and redeclarations

- **Lexical cell identity (`or`):** Alternatives of a single `or` share the cell of a name bound with the same keyword. A later alternative may replace a cell initialized by a failed earlier alternative; saved closures observe the replacement. Source `const` assignments remain forbidden, and ordinary TDZ and duplicate-initialization rules outside that replacement remain.
- **Loop-head binding lifetimes:** Lexical `is` bindings in `while` and `do…while` shadow outer names in a loop-head scope and never leak outside the loop. Every complete condition evaluation (including after `continue`) starts with fresh uninitialized cells. A successful condition and its following body share those cells, including later `let` writes observed by closures; short-circuiting can leave a binding in TDZ even when the condition is true. The initial `do` body uses uninitialized head cells; closures captured there retain those cells permanently in TDZ, and later conditions never rebind the initial cells. Nested source scopes and ordinary `if` block scopes retain their existing rules.

```vibe es
function loopReaders() {
  const x = 99; let n = 0; const readers: (() => number)[] = []
  while (n < 2 && (++n is let x)) { readers.push(() => x); x += 10 }
  return [x, ...readers.map(f => f())] // [99, 11, 12]
}
function alternativeReader() {
  let saved: () => number = () => 0
  const matched = [5] is ([let x and if ((saved = () => x, false))] or { length: let x })
  return [matched, saved()] // [true, 1]
}
```

Native lexical-cell witnesses for these fixed inputs preserve each closure's cell identity:

```ts effect
import { Effect } from "effect"

function loopCells() {
  const x = 99
  const readers: (() => number)[] = []
  for (const input of [1, 2]) { let x = input; readers.push(() => x); x += 10 }
  return [x, ...readers.map(f => f())]
}
const loopCellsExit = Effect.runSyncExit(Effect.sync(loopCells)) // Success([99, 11, 12])
let initialReader: () => number = () => 0
initialHead: {
  initialReader = (): number => x
  break initialHead
  const x = 0
}
const initialHeadExit = Effect.runSyncExit(Effect.sync(initialReader)) // Die(ReferenceError); later cells cannot initialize this closed-over binding

function alternativeCellWitness() {
  let shared = 5
  const saved = () => shared
  shared = 1
  return [true, saved()]
}
const alternativeCellExit = Effect.runSyncExit(Effect.sync(alternativeCellWitness)) // Success([true, 1])
```

- **Other binding homes and definite assignment:**
  - In `for (init; test; update)`, an `init` binding belongs to the loop head as a `let` or `const` declared in `init` would (copied into each iteration when `let`); a `test` or `update` binding is a fresh cell in each iteration environment.
  - A `for…in`, `for…of`, `for await`, `for concurrent`, or `for try` head expression's binding is copied into each iteration.
  - A binding in a `for concurrent` limit belongs to the nearest home enclosing the loop (one cell, not copied into items, because the limit evaluates before the head environment exists).
  - A concise arrow body's binding belongs to the arrow body, and a field initializer's binding belongs to that initializer.
  - `is` and `match` bindings participate in TypeScript's definite-assignment and use-before-declaration checks (`TS2454`, `TS2448`); reads unseen by static checks throw `ReferenceError` while uninitialized.
- **One name per home (redeclarations):** Duplicate-initialization rules and the `or` exception apply within one top-level pattern. Two top-level patterns that bind the same name in the same lexical home are a redeclaration, reporting `TS2451` beside another lexical declaration or `TS2300` beside a parameter. Separate blocks, match arms, and other homes are distinct.
- **Disallowed binding homes (`EK0705`):**
  - Unbraced statement body of `if`, `else`, `for`, `for…in`, `for…of`, `for await`, `for concurrent`, `for try`, `while`, `do…while`, or a labeled statement (matching TypeScript's `TS1156` for `let`). Wrap the statement body in braces. An `if` head belongs to the home containing the `if` statement; an `else if` head therefore needs braces around the `else` body when it binds. Bindings inside an explicit `do` block, match arm, callable body, or loop head keep their own home.
  - `enum` member initializers.
  - Formal-parameter initialization (direct defaults, defaults nested in destructuring, and evaluated computed binding keys) and catch-clause parameter initialization (whose environment is distinct from the catch Block). Binding-free tests, explicit source blocks, and match arms inside an initializer remain allowed, nested source callables keep their boundaries, and ordinary call arguments in a lexical block use that block.

### Leaving a `match` and iterator closing

- However a `match` or `is` test completes, its cached iterators close before control proceeds (as at the end of `for…of`): a value, `return`, `break`, or `continue` closes iterators and proceeds, and an error from closing replaces it.
- A pending throw combined with a closing error produces `AggregateError` (VibeLang interprets `FinishMatch` as collecting abrupt *throw* completions so `return` / `break` / `continue` are never turned into throws).
- In `effect` code, a failed `try` or a `throw` abandons the generator, so cached iterators are not closed.
- A `match` where no arm matches throws `new TypeError()` via `$noMatch()`.

### Diagnostics

| Code | Rule |
| --- | --- |
| `EK0702` | Class pattern naming a non-class VibeLang declaration (`data`, variant constructor, `schema`, `Context.Reference`), or a non-class callable whose signature is neither constructible nor a valid matcher (`boolean` / `Iterable<unknown> \| false`). |
| `EK0703` | Lint warning ([Effect lint](../tooling/effect-lint.md)): extractor without rest pattern whose argument count differs from a statically known extracted length. |
| `EK0704` | Extractor pattern `when C(…)` on an ordinary class taking the construct-signature path without an own `Symbol.customMatcher`. |
| `EK0705` | `is` pattern binding in a position without a lexical home (unbraced statement body, `enum` initializer, formal-parameter initializer, or catch-clause parameter). |
| `EK0706` | `return` belonging to an `async match`, or `break`/`continue` targeting outside an `async match`. |
| `EK0707` | Remaining invalid `match`/`is` syntax or proposal-specific early errors without a more specific code, including interpolated primitive template patterns (write dynamic interpolation in a guard instead). Independent native lexical/type/name errors keep TypeScript's own codes. |
| `EK3004` | `service` used in a class pattern. |
| `EK4701` | Non-exhaustive `match` with no `default` arm over a checked finite union. |

## Prior art

The TC39 pattern-matching proposal, Effect's `Match.exhaustive`, and Rust's and Swift's exhaustive `match` and `switch`.
