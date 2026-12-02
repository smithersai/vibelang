# `effect { }` blocks and TC39 `do { }` expressions

- **Plugin:** `effect`
- **Feature:** `effect { }` blocks and TC39 `do { }` expressions
- **Lowered via:** contentMapper (`effect { }` -> `Effect.gen`, `do { }` -> IIFE/expression)
- **Status:** Active
- **Origin:** migrated from VIP-2

## Specification

```ts
const p = effect { try log("hi"); return 1 }       // an Effect, not yet run
effect function twice() {                          // try runs in effect code
  try p                                            // logs "hi", gives 1
  try p                                            // logs "hi" again: each run reruns the block
  try retry(effect { try save(try fetchUser(id)) }, policy)
}
Layer.effect(Users, effect { … })

const x = do { const a = 1; a + 1 }                // TC39 do expression: runs now, x = 2
```

In the example above, `effect { }` and `do { }` appear at module top level because neither executes an Effect; running `p` with `try` belongs inside effect code (see [top-level code and `main`](top-level-and-main.md)). Logging uses Effect's [`log`](effect-globals.md) rather than host `console.log` (see [the platform standard library](platform-stdlib.md)).

### `effect { }` blocks

- `effect { … }` is an expression that builds a cold Effect from the block without running it. Each time the Effect runs, the block runs again.
  - It lowers via `contentMapper` to `Effect.gen(function* () { … })`, equivalent to `(effect () => { … })()`.
  - Inside `effect { … }`, [`try`](try-runs-effects.md) runs Effects, as in an [`effect` function](effect-and-async-functions.md).
- `effect` before a function produces a function that returns an Effect; `effect` before a block produces the Effect itself.
- No other syntax implicitly builds an Effect: a plain function literal never converts into a program because an expected parameter type is `Effect` (explicit function coloring).
- **Jumps out of an `effect` block (`EK0202`):** A `break` or `continue` whose target lies outside its `effect { }` block reports `EK0202`. Jumps targeting loops/labels inside the block and the block's `return` remain allowed.
- **Mixed block modifier recovery (`EK0105`):** The mixed heads `effect async { B }` and `async effect { B }` parse for recovery and report `EK0105` (see [`effect` and `async` functions](effect-and-async-functions.md)). Removing `async` recovers the ordinary cold `effect { B }` block. Bare `async { B }` is not a language form, and recovery adds no accepted syntax or runtime counterpart.

### TC39 `do { }` expressions

- `do { … }` adopts TC39's do-expressions proposal verbatim, everywhere, with no VibeLang-specific exceptions on `break` or `continue`. It evaluates immediately and yields its last statement's completion value.
- **Pinned specification:** `do` is pinned to `tc39/proposal-do-expressions` commit `3ef6d463b8163cbf222846b40d17178cca36e9e1` (2026-10-28 UTC), vendored in [`tc39-do-expressions/`](tc39-do-expressions/README.md) (matching how [`match`](../match/match.md) pins TC39 pattern matching).
- As TC39 specifies, `await` inside `do` belongs to the enclosing function, and `try` likewise belongs to the enclosing effect context.
- **Static predicate reconciliations:**
  - For `EndsInIterationOrBareIfOrDeclaration`, `CaseBlock : { }` returns `false` for either value of `isLast` and any `labelSet`, including when the `switch` is nonfinal.
  - Every [`for try`](for-try.md) and [`for concurrent`](for-concurrent.md) production (with or without a concurrency limit) uses the native iteration rule: `isLast` equal to `true` gives `true`; otherwise a body passing `IsBreak` with that label set gives `true`; otherwise apply the predicate to the body with the same `labelSet` and `isLast`. The loop statement itself has `IsEmpty` and `IsBreak` equal to `false`. Thus nonfinal loop bodies are visited, and a final VibeLang loop is rejected like a final native loop. Ordinary `switch` completion and loop jump restrictions remain unchanged. See the [snapshot receipt](tc39-do-expressions/README.md#static-predicate-reconciliations) and [Running Effects](../../design/src/002-running.md#do-expressions).
- **Source completion types:** `do` uses the source block's normal completion values and `UpdateEmpty` flow, including locally consumed jumps. Only a final empty completion becomes `undefined`; paths leaving outward contribute no result, and no normal path yields `never`. Fresh literals and contextual typing follow ordinary expressions: `const x = do { 1 }` keeps `1`, `let x = do { 1 }` widens to `number`, and annotations/`as const` follow TypeScript. Context reaches result alternatives, while discarded expressions and outward returns retain their own contexts. Lowered helper functions and temporaries never influence source overloads or declaration types.
- **Overlapping `var` diagnostics:** Under the [compiler and tooling](../tooling/compiler-and-tooling.md) specific-diagnostic rule ("use an already assigned specific diagnostic for the same rejection; preserve independent native errors"), `do` early errors use their assigned codes instead of the general legacy-JavaScript `EK0107` for the same `var`:
  - `EK0201` for a final declaration;
  - `EK0203` for a declaration in a parameter list;
  - both when both independent early errors apply.
  A nonfinal `var` outside a parameter list remains `EK0107` under the [legacy JavaScript ban](effect-and-async-functions.md#legacy-javascript-restrictions). `var` is never admitted in `.vibe` code. See [Running Effects](../../design/src/002-running.md#do-expressions) for witnesses.

### Evaluation order, destructuring, and parameter defaults

- **Call references:** Expressions retain ECMAScript's native call-reference and argument evaluation behavior, including receiver binding and non-callable errors. Lowering introduces no observable helper lookup; see [Evaluation order](../../design/src/002-running.md#evaluation-order).
- **Destructuring patterns and defaults:** In effect code, a destructuring pattern behaves identically to ECMAScript destructuring (ECMA-262 `BindingInitialization`, `GetIterator`, `IteratorClose`): evaluation order, getters, the iterator protocol, `IteratorClose` only when the native algorithm requires it (with a pending throw winning over a close error), and native error kinds and messages.
  - A default's `try` and `yield` run in the enclosing effect function; a `do` default's `return`, `break`, and `continue` act on the enclosing function or loop, leaving the pattern as the same jump leaves a `for…of` body (an array pattern closes its iterator unless it is done, and an error from closing replaces the jump).
  - Normative witnesses (see [Destructuring and parameter defaults](../../design/src/002-running.md#destructuring-and-parameter-defaults)):
    - `effect function f() { const { x = do { return 9 } } = {}; return 0 }` succeeds with `9`.
    - `effect function g() { const { x = do { try succeed(7) } } = {}; return x }` succeeds with `7`.
    - `const [x = do { try succeed(7); bad.value }] = xs` dies with `"body"` when `bad.value` throws `"body"` and `return` throws, and dies with a `TypeError` when `bad.value` completes normally and `return` returns `1`.
    - Replaced global `Symbol` succeeds; malformed iterator methods, results, `next`, and `return` each produce the native `TypeError`.
- **Parameter defaults:** A `return` in a `do` inside a parameter default is legal (per the pinned proposal) and acts as `return` at the top of the body: a plain function returns the value, an `async` function fulfills with it, an `effect` function's call returns an Effect that succeeds with it, and a generator's call returns a generator that finishes with it without starting the body. Function `length` is unchanged, and there is no artificial TDZ divergence from JavaScript. A throw in a parameter default follows the kind of function, so calling an `effect` function produces an Effect that dies and never throws synchronously.
- **Expression position:** A `do` or `match` inside a larger expression evaluates at the exact step JavaScript evaluates that expression.

## Prior art

- Rust: `async fn` is a function, and `async { }` is the value.
- F#'s `async { }`, Kotlin's `suspend { }`, TC39's `async do { }` proposal.
- Effect's `Effect.gen`.
- TC39 do expressions (stage 1).
