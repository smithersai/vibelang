# `effect` and `async` functions

- **Plugin:** `effect`
- **Feature:** `effect` and `async` functions
- **Lowered via:** contentMapper (`effect` -> `Effect.gen` / `Effect.fn`)
- **Status:** Active
- **Origin:** migrated from VIP-1

## Specification

```ts
effect function load(id) { return try fetchUser(id) }   // an Effect function
effect (id) => try fetchUser(id)                        // arrow

async function get(q) { return await queryDb(q) }       // a Promise function, as in TypeScript

class Users {
  effect find(id) { … }                                 // method
  async load() { … }
}

const c = (id) => fetchUser(id)                         // neither keyword: plain JavaScript; returns the Effect unrun
```

### Explicit function coloring

- Function coloring is explicit: `effect` marks an Effect function (lowered via `contentMapper` to `Effect.gen` / `Effect.fn`), `async` marks a Promise function, and an unmarked function is plain JavaScript. A function's kind is never guessed from its body or expected parameter type.
- `effect` appears in exactly the same syntactic positions where TypeScript allows `async`: `effect function f()`, `effect function (x) {}`, `effect (x) =>`, and `effect find()` in a class or object literal. Outside those positions, `effect` is an ordinary identifier, so `Layer.effect` and `const effect = …` work normally.
- Inside an `effect` function, [`try`](try-runs-effects.md) runs an Effect. Inside an `async` function, `await` waits for a Promise, as in JavaScript. Using either keyword in the other kind of function is a compile error.
- Calling an `effect` function returns its Effect unrun, just as calling an `async` function returns a Promise.
- An `effect` function's return type is an Effect (written with [`A!E!R`](effect-type-shorthand.md) or `Effect.Effect<A, E, R>`), just as an `async` function's is a Promise. It can be written explicitly or omitted to be inferred: an inferred type takes its success from returned values and its errors and requirements from the Effects its body runs, matching `Effect.gen`. Note that bare `Effect<A, E, R>` is not a VibeLang type form—with [Effect modules in scope](effect-modules-in-scope.md), `Effect` names the namespace.

  ```ts
  effect function load(id): User!NotFound!Users { return try fetchUser(id) }   // written
  effect function load(id) { return try fetchUser(id) }                        // inferred: the same type
  async function get(q): Promise<Row[]> { return await queryDb(q) }            // as in TypeScript
  ```

- Interop between Effects and Promises is explicit using [Effect globals](effect-globals.md): wrap a Promise inside an `effect` function with `tryPromise` or `promise`, and run an Effect inside an `async` function with `runPromise`. (Examples call `queryDb` imported from a `.ts` module because [the platform standard library](platform-stdlib.md) forbids host globals such as `fetch` in `.vibe` files.)
- Calling `new f()` on a `.vibe` function receives TypeScript's own diagnostic only.
- Recursive type inference reports only TypeScript's own diagnostics (`TS7022`, `TS7023`, `TS7024`).
- Before its first release, VibeLang ships no custom quick fixes or codemods; TypeScript's built-in code fixes remain available.

### Modifier placement and arrow-head diagnostics

- **Combining `effect` and `async` (`EK0105`):** Placing both `effect` and `async` on the same function is a compile error (`EK0105`); remove one modifier, since no function is both an `Effect.gen` and a Promise-returning `async` function.
- **Mixed block modifier recovery (`EK0105`):** `effect async { B }` and `async effect { B }` are parsed for recovery and report `EK0105`. Removing `async` recovers [`effect { B }`](effect-blocks-and-do.md). Bare `async { B }` is not a language form, and there is no runtime hybrid.
- **Invalid modifier positions (`EK0108`, `EK0104`):** A recognized `effect` modifier follows the valid and diagnostic recovery positions of TypeScript's `async`:
  - On an `abstract` declaration, in an ambient `declare` context, or on an `interface` or type literal member before a member name or `[` (mirroring TypeScript's `TS1070`/`TS1071`), `effect` reports `EK0108`.
  - Recognition is syntactic: an identifier-named method such as `interface Ordinary { effect(): number }` has no `effect` modifier.
  - Valid function and class overload signatures follow ordinary TypeScript admission and compatibility; generator overloads are not admitted, and a starred bodyless signature keeps `TS1222`. A bodyless signature without a return annotation exposes `any` (with `TS7010` under `noImplicitAny`), matching bodyless `async` signatures; a written Effect type gives it a checked contract.
  - Ordinary TypeScript syntax retains its native diagnostics.
  - Putting `effect` on a getter, setter, or constructor reports `EK0104`. Combining `async` and `effect` reports `EK0105`; both may apply to one accessor. An [`error`](error-declarations.md) or [`schema error`](../schema/schema-errors.md) member retains these applicable diagnostics without an extra member-category error.
- **Malformed `effect` arrow head (`EK0109`):** A recognized `effect` arrow head that breaks its required form—such as a typed or generic bare parameter—reports `EK0109`.

### Formal-parameter diagnostics

- A forbidden `await` expression in directly evaluated formal-parameter initialization of an Effect callable or [producer](producers.md) reports `EK0102`.
- A forbidden `yield` expression there reports the [producer diagnostic](../../design/src/002-running.md#producers), and `try` keeps its [outside-Effect diagnostic](../../design/src/002-running.md#static-rules).
- Parameter defaults, destructuring defaults, and computed binding keys use the same source boundary. Nested source callable or context boundaries keep their own native rules; this permits no parameter suspension.

### `this`, `super`, and `new.target` bindings

An `effect` body reads `this`, `super`, and `new.target` identically to an `async` function of the same form: the same bindings, at the same step of evaluation, with the same errors. Building the Effect reads none of them. Lowering preserves these bindings transparently.

### Recursion depth

Plain functions have JavaScript's call-stack limit; stack-safe recursion is written as an `effect` function. Running a recursive Effect with `try` uses Effect's stack-safe execution, as `yield*` does inside `Effect.gen`. A plain function's stack overflow is an implicit `RangeError` (defect), whose exact failing depth depends on the runtime.

### Legacy JavaScript restrictions

- Direct and indirect `eval`, `new Function` (and `Function(...)`), `arguments` (use rest parameters), `var` (use `let`/`const`), and `with` are each a compile error anywhere in a `.vibe` file, plain functions included. Code that requires legacy JavaScript lives in `.ts`/`.js` files or [`module` declarations](../syntax/module-declarations.md).
- The `Function` ban (`EK0107`) covers every `IdentifierReference` resolving to the global `Function`, except:
  - the right operand of `instanceof` (`x instanceof Function`), and
  - a member access for the statically named `prototype` property (`Function.prototype`, `Function?.prototype`, `Function["prototype"]`, and the same through `globalThis.Function`).
- Every other reference to or member of the global `Function` (such as `const F = Function`, `Function.call(null, "return 7")`, or `Function.name`) reports `EK0107`. The TypeScript type `Function` remains available.
- Reading a property named `constructor` from a value whose static type is a function type or `Function` reports `EK0107` (preventing `(async () => {}).constructor` from reaching `AsyncFunction`). Values typed `any` are not tracked.

### Inferred Effect arguments

`EK4802` is a configurable advisory warning (warning by default; see [compiler and tooling](../tooling/compiler-and-tooling.md)) checked via `checkFile`/`queryType`. It changes neither TypeScript inference nor runtime execution and can be ignored or configured to `"off"`, matching TypeScript's treatment of unawaited Promises in generic calls such as `expect(asyncFn()).toBeTruthy()`.

- **Trigger:** In effect code, a plain call whose own inferred type argument is an Effect reports `EK4802` at each argument that uses that type parameter outside a declared Effect position.
- **Parameter inspection:** Inspect the resolved signature's unsubstituted parameter types, following unions, intersections, container type arguments (such as `T[]` and `Promise<T>`), object properties, and callback parameter and result types; stop at a declared Effect position such as `Effect.Effect<T>`. A parameter whose declared type is or contains an Effect, Stream, or another Effect data type never reports this warning, including through an alias, union, intersection, or generic constraint.
- **Inference source:** Effect-ness must come only from inference into a bare type parameter or its plain generic container; an explicit Effect annotation on the argument itself does not exempt a plain `expect<T>(x: T)` call. The inferred type must be Effect's own `Effect<A, E, R>` interface (including aliases and unions of that interface). A subtype with its own data structure, such as `effect/cli`'s `Command`, keeps its data identity even though it implements `Effect`.
- **Receivers and overloads:** This applies to type arguments inferred from a `Pipeable` receiver as well, with no name-based callee exemptions, and includes overloads, methods, and `T extends unknown`.
- **Exclusions:** Signatures with a declared Effect result are excluded, as are arguments already run with `try`, calls with explicit type arguments, and explicitly instantiated callees.
- **Inspected nodes and scopes:** Only ordinary call expressions are inspected—not the execution syntax nodes `try e`, `try.all`, `try.race`, `try.any`, `try.allSettled`, `fork` and its scoped forms, `join`, `catch`, `for try`, `for concurrent`, `provide`, `uninterruptible`, `interruptible`, or `restore`. Ordinary calls inside their operands, heads, and bodies are still inspected when in effect code. A [`module name { … }`](../syntax/module-declarations.md) declaration body is TypeScript code and is excluded. Nested plain or `async` functions keep TypeScript's inference; a nested `effect` body is inspected independently outside a module declaration body.
- **Composition calls:** Calls such as `pipe(e, Effect.map(f))` and `e.pipe(Effect.map(f))` follow the same argument-position test, including callback contracts; `pipe` has no name-based exemption. A call is exempt only by consumption—when it is the direct operand of `try` (parenthesized or not), as in `try x.pipe(Stream.runCollect)` or `try take(job)`—because `try` runs the inferred Effect immediately; assigning, passing, returning, or pushing the same call without `try` still reports `EK4802`.
- **Opt-outs and fixes:**
  - Pass explicit type arguments (`expect<Effect.Effect<number>>(e)`) or use an explicitly instantiated callee (`const checkProgram = expect<Effect.Effect<number>>`) to pass the Effect as data.
  - A declared `Effect.Effect<T>` parameter accepts a program without explicit type arguments.
  - To pass the result instead, write `expect(try e)`. When the enclosing failure and requirement contract permits it, run an Effect inside a container or callback where it is constructed, or write explicit type arguments to pass the Effect as data.

## Rationale

Keeping `function` visible (`effect function`) preserves familiarity with TypeScript while making function coloring unambiguous. Making plain functions the default avoids requiring a `sync` modifier on ordinary callbacks (`xs.map((x) => x + 1)`) and avoids context-dependent coloring rules where declarations and arrow arguments behave differently.

## Prior art

- JavaScript and TypeScript `async function`, C# `async`, Rust `async fn`, Kotlin `suspend fun`. In each, a keyword on the function—never its body—decides its kind.
- Effect's `Effect.fn` and `Effect.gen`.


## Carried over from VIP-1 (main, through 2026-12-08)

Text added to or revised in VIP-1 on main after this spec was migrated:

## Amendment: bare return type annotations on `effect` functions (2026-11-28)


### Benchmark motivation

In the 2026-11-28 cached-skill LLM coding benchmark (342 live trials across `claude-sonnet-5-5`, `claude-haiku-5-5`, and `gpt-6.2-sol` over 22 language-neutral Effect tasks; full reproduction steps in [VIP-5's 2026-11-28 benchmark finding](../effect/try-runs-effects.md#amendment-idempotent-try-over-catch-2026-11-28) and `docs/user/benchmarks/agent-syntax/`), requiring `: T!!` instead of bare `: T` on infallible `effect` functions (`EK0106`) was the second most frequent compiler footgun (3 of 8 Turn-1 failures in `vibe-toon` on `claude-sonnet-5-5`, 3 of 9 on `gpt-6.2-sol`, plus recurring failures whenever models annotated infallible helpers like `effect function work(n: number): number`). Together with idempotent `try` over `catch` (VIP-5), allowing bare `: T` as `T!!` on `effect` functions drove a Pass@1 jump of **+40 pts** on `gpt-6.2-sol` (50% → 90%, 4/4 Hard, beating Effect 4 TS on total tokens -27%, E2E latency -22%, and cost/pass -12.9%), **+13.7 pts** on `claude-sonnet-5-5` (81.8% → 95.5%), and **+36.4 pts** on `claude-haiku-5-5` (40.9% → 77.3%).

### Decision

On any `effect`-marked function declaration, function expression, arrow function, method, or bodyless overload signature (excluding `effect function*` producers, which return a `Stream` under VIP-21):

```vibe
effect function double(n: number): number { return n * 2 }       // means number!!, i.e. Effect.Effect<number, never, never>
effect function log(msg: string): void { try Console.log(msg) }  // means void!!
effect function load(id: string): User!NotFound { ... }          // explicit Effect type: unchanged
effect function load(id: string) { ... }                         // omitted annotation: still inferred
```

- **Bare non-Effect return type `T` → `Effect.Effect<T, never, never>` (`T!!`):** When the written return type `T` of an `effect` function does not resolve to an `Effect.Effect` (and is not a union containing an `Effect.Effect`), the compiler treats `: T` as shorthand for `: T!!` (`Effect.Effect<T, never, never>`). Both the function's exposed signature (including emitted `.d.ts` and `.d.vibe.ts` declarations) and its body check (success channel `T`, error channel `never`, requirement channel `never`) behave identically to writing `: T!!`.
- **Written Effect types stay unchanged:** If the written return type already resolves to one `Effect.Effect<A, E, R>` (whether spelled `A!E!R`, `A!!`, `Effect.Effect<A, E, R>`, or a type alias for an Effect), it is used verbatim as the function's Effect return type (it is **not** double-wrapped). To return an unrun nested Effect as success data, continue writing `(A!E)!!` or `Effect.Effect<Effect.Effect<A, E>>`.
- **Unions containing an Effect remain `EK0106`:** A written return annotation that is a union containing at least one `Effect.Effect` member (such as `number!A | string!B` or `number!A | string`) continues to report `EK0106`, matching TypeScript's `TS1064` rejection of `Promise<number> | Promise<string>`.
- **Ordinary non-Effect unions, primitives, `void`, `unknown`, `any`, `never`:** All wrap cleanly to `Effect.Effect<T, never, never>` (for example `: string | number` becomes `(string | number)!!`, `: unknown` becomes `unknown!!`, `: void` becomes `void!!`).
- **Omitted annotations & `service` members unchanged:** Leaving out the return annotation on an `effect` function still infers `A`, `E`, and `R` from the body. Bodyless `service` members (VIP-9) without an `effect` modifier keep their exact written return type so synchronous non-Effect service methods (such as `Clock.currentTimeMillisUnsafe(): number`) remain valid.
