# `for concurrent` loops

- **Plugin:** `effect`
- **Feature:** `for concurrent` loops
- **Lowered via:** contentMapper (`Effect.forEach` with concurrency)
- **Status:** Active
- **Origin:** migrated from VIP-19

## Specification

```ts
for concurrent (const id of ids) { try syncOne(id) }    // every item in its own fiber, all at once
for concurrent(4) (const id of ids) { … }               // at most 4 at a time

// lowers to
yield* Effect.forEach(ids, (id) => Effect.gen(function* () { yield* syncOne(id) }),
                      { concurrency: "unbounded", discard: true })   // or concurrency: 4
```

*(Note: `syncOne(id)` above is an ordinary user function; bare `sync` is the `Effect.sync` global from [Effect globals](effect-globals.md).)*

- `for concurrent` is a statement valid inside an `effect` function or block, lowered through the `effect` plugin's `tsgo` `contentMapper`.
- All items join before the loop completes, and one item's failure interrupts the remaining items.
- Results are discarded; to collect results, use `try.all ids.map(…)` (see [Concurrent Effects](concurrent.md)).
- `continue` ends the current item. `break` and `return` (as well as labeled jumps out of the loop) are compile errors, because no loop executes on the body's fiber.
- There is no syntactic ambiguity: JavaScript's `for` can only be followed by `(` or `await`.

### Concurrency limit

- When omitted, concurrency defaults to `"unbounded"`.
- In `for concurrent(n)`, `n` must be assignable to Effect's `Types.Concurrency` (`number | "unbounded"` in Effect 4; Effect 4 has no `"inherit"`).
- `n` is evaluated once before entering the operand's head lexical environment, and its evaluated value is passed unchanged to `Effect.forEach` without positive, integer, or finite validation, clamping, or rounding in VibeLang.
- Under Effect 4, concurrency `1` and numeric limits below `1` visit every item sequentially on the enclosing fiber; positive integers greater than `1` bound concurrent forked items; `"unbounded"` forks per item; a zero limit does not skip the iterable; other numeric values retain Effect's native behavior. See [Running Effects](../../design/src/002-running.md#for-concurrent).

### Bindings, operands, and head scope

- **Bindings:** The loop head accepts every `ForBinding` that `for…of` accepts (`const`, `let`, destructuring), except `var`.
- **Operands:** The operand must be an `Iterable`. Passing a `Stream` is a compile error directing the user to [`for try`](for-try.md).
- **Lexical environment and jumps:** Evaluation follows ECMAScript's `ForIn/OfHeadEvaluation`: evaluate the concurrency limit first, then enter the right-hand operand's separate lexical environment with uninitialized head bindings (TDZ). Closures created in the RHS retain those TDZ cells; each item receives fresh initialized bindings, and the body keeps its own block scope. The loop's outward-jump restrictions apply to both head binding initialization (including defaults and computed keys) and the body, while nested source functions keep their own jump targets. The concurrency limit expression and the RHS expression retain the enclosing activation's permitted outward completions. See [Running Effects](../../design/src/002-running.md#for-concurrent).

### Iterable pulling and closing

Iterable lifecycle follows Effect's native `Effect.forEach` semantics:

- Effective concurrency `1` pulls incrementally without calling iterator `return()` merely on item failure.
- The parallel branch obtains its items through `Array.fromIterable` before starting item Effects: a non-array iterable is materialized upfront, while an existing array is reused by reference without consulting a custom iterator.
- A concurrency limit bounds active work, not pulling; an endless non-array iterable cannot finish parallel materialization.
- The plugin adds no extra closing, prefetch, snapshot, or finiteness checks. See [Running Effects](../../design/src/002-running.md#for-concurrent) and the [finite witness](../../design/src/008-runtime.md#iterable-lifecycle).

## Prior art

JavaScript's `for await (…)`, which places a keyword between `for` and `(`; Rayon's `par_iter().for_each`.
