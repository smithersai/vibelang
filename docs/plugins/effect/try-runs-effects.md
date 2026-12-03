# `try` runs Effects and `catch` handles typed errors

- **Plugin:** `effect`
- **Feature:** `try` runs Effects and `catch` handles typed errors
- **Lowered via:** contentMapper (`try` -> `yield*`, `catch` -> `Effect.catch`)
- **Status:** Active
- **Origin:** migrated from VIP-5

## Specification

```ts
async function get(q) { return await queryDb(q) }          // await: Promises only, exactly as in JavaScript

effect function load(id) {
  const u = try fetchUser(id)                              // runs the Effect; a failure propagates
  const g = fetchUser(id) catch () => guest                // runs it; on a failure, gives guest
  const h = fetchUser(id) catch effect (e) => match (e) {
    when NotFound: guest;
    when DbError: throw e;                                 // fails again, typed: the handler is an effect function
  }
  try sleep("1 second")                                    // an Effect that can't fail is still run with try
  await queryDb(id)                                        // expect-error: EK0102; await belongs to async functions
}
```

Before its first release, VibeLang ships no custom quick fixes or codemods; TypeScript's built-in code fixes remain available. (Examples call `queryDb` imported from a `.ts` module because [the platform standard library](platform-stdlib.md) forbids host globals such as `fetch` in `.vibe` files.)

### Running Effects with `try`

- **`try e`:** Runs the Effect `e` inside an `effect` function or block and produces its success value; failures propagate to the enclosing Effect, lowered via `contentMapper` to `yield* e`.
- **Explicit execution:** No Effect runs implicitly, whether or not it can fail. Building an Effect (via a call or `effect { }`) runs nothing, and an infallible Effect still requires explicit execution. Alongside `try`, the other execution forms that run their operands are `e catch h`, [`fork` and `join`](fork.md), [`try.all`, `try.race`, `try.any`, and `try.allSettled`](concurrent.md), [`for concurrent`](for-concurrent.md), and [`for try`](for-try.md). A [`provide`](../service/provide.md) block runs its body, not unrun Effects built by statements inside it.
- **Completed Effects and scheduling:** `try e` lowers to `yield* e` under Effect's scheduler, adding no Promise job, implicit `yieldNow`, or mandatory suspension. A synchronously completing operand may continue in the same turn, while suspension or the cooperative scheduling budget can run other fibers. Explicit `try yieldNow` requests a cooperative yield without guaranteeing a global order across unrelated fibers. See [Running Effects](../../design/src/002-running.md#try-follows-await).
- **Precedence and placement:** `try` is a unary operator with `await`'s precedence and placement rules. Where `await` cannot appear in an `async` function (formal parameter lists, class field initializers, `static` blocks), `try` cannot appear in an `effect` function. Comparisons with `await` pair an `async` body with an `effect` body; neither operator is permitted in the other kind of function, and transparent expressions inherit their source context.
- **Operands (`EK0502`) and unchecked delegation:**
  - `try` accepts only Effects. Calls that may throw and Promises are first wrapped with [Effect globals](effect-globals.md) (`Effect.try`, `tryPromise`), then run with `try`.
  - A value failing the structural Effect operand test reports `EK0502`. No conversion or unwrapping is guessed or inserted; an `asEffect` member grants no automatic conversion, and `Option.some(1)` and `Result.succeed(2)` fail the test in the pinned Effect version.
  - After the static Effect-assignability check, `try e` lowers directly to `yield* e` with no dynamic Effect guard, Promise conversion, or non-Promise check. An unchecked noniterable produces its native `TypeError` as a defect; an unchecked iterable may complete normally, delegate Effects, or return a value. Ordinary typed arrays and generators fail the static operand check. See [Running Effects](../../design/src/002-running.md#meaning) and the [runtime witness](../../design/src/008-runtime.md#unchecked-delegation).
- **Unflattened return values:** An `effect` function returns its body value as `Effect.gen` success data. A returned inner Effect stays unrun (`return e` keeps it; `return try e` runs it and returns its success). A successful `try` and a plain `catch` handler result likewise keep their immediate value as data without recursive execution or thenable assimilation (unlike `async` returns, which assimilate Promises and thenables).
- **No `try` statements in effect code:** Effect functions have no `try`/`catch` or `try`/`finally` statements. Handle typed errors with `catch` and [`match`](../match/match.md) (or [concise tagged `catch`](tagged-catch.md)), and handle cleanup with Effect's `ensuring` or `onExit` ([Effect globals](effect-globals.md)): `try ensuring(write(x), close())`.

### Handling errors with `catch`

- **Function-literal handlers:** `e catch h` runs `e` and, on a typed failure, invokes `h`. The handler is always a function literal (a plain arrow/function expression, an `effect` arrow/function expression, or a [concise tagged `catch`](tagged-catch.md) block `{ when ... }`). Bare value fallbacks (`x catch guest`), bare `effect { … }` blocks, and named function values (`x catch f`) are not accepted—write `x catch () => guest`, `x catch effect () => { … }`, or `x catch (e) => f(e)` so syntax alone decides the handler's kind:

  | Written | Semantics | Lowered Effect TS |
  | --- | --- | --- |
  | `x catch (e) => f(e)` | Plain function; result is the fallback value (`throw` or throwing calls report `EK0401`) | `Effect.catch(x, (e) => Effect.succeed(f(e)))` |
  | `x catch effect (e) => …` | Effect function; runs Effects with `try` and may fail again with typed `throw` | `Effect.catch(x, (e) => Effect.gen(…))` |

- **Disallowed handler kinds:** `async` arrows, `async` function expressions, generator expressions, and async generator expressions are syntax errors as `catch` handlers (remove `async` or `*`).
- **Annotated handler parameters:** Type annotations on handler parameters (`catch (e: NotFound) => …`) are allowed and checked like TypeScript arrow parameters: the error type must be assignable to the annotation.
- **Throwing in plain handlers (`EK0401`):** An explicit `throw` or a known throwing call in a plain `catch` handler's eager parameter/default/destructuring initialization (including computed binding keys) or body reports `EK0401` (see [`throw`](throw.md)). Write `catch effect (e) => try Effect.try(() => …)` with nonthrowing parameters and bridge throwing initialization inside the body; keeping throwing work in parameters remains an eager-parameter error. Implicit initialization exceptions retain their defect policy, and defining a nested source function adds no initialization calls.
- **Plain handler returning an Effect:** A plain `catch` handler whose result type is an Effect emits an [Effect lint warning](../tooling/effect-lint.md) suggesting `catch effect (e) => try …` (since `fetchUser(id) catch (e) => fetchUser("guest")` returns the unrun Effect).
- **Malformed handler diagnostic priority (`EK0509`):** A parameter list followed directly by a block after `catch` (`try x catch (e) { B }`) reports `EK0509` first without also reporting `EK0505` for that same incomplete handler. Once a function literal is present, the ordinary head check applies; independent context and syntax errors remain. Repair explicitly to `x catch effect (e) => { B }` or `x catch (e) => { B }`. See [the handler rule](../../design/src/002-running.md#catch).
- **Precedence and closed handlers (`EK0512`):**
  - `catch` binds at the same precedence as `??` and is left-associative: `a catch b catch c` means `(a catch b) catch c`, and `x = a catch b` assigns the result.
  - Mixing `catch` with `??`, `||`, or `&&` without parentheses reports `EK0512`.
  - A member access or call directly after any closed handler—a parenthesized handler, a function-expression handler, a block-bodied arrow handler, or a tagged catch block—reports `EK0512` (for example, `a catch () => { }.call(o)`). Parenthesize the entire `catch` expression to attach that access or call to its result.
  - `EK0504` through `EK0510` keep their specific triggers.
- **Unparenthesized execution heads (`EK0505`):**
  - Never combine unparenthesized `try` with `catch`: `try x catch h` reports `EK0505` (write `x catch h`). Parenthesized `(try x) catch h` is allowed and catches the Effect that `x` succeeds with.
  - `EK0505` also covers [`fork`, `fork.in(s)`, `fork.scoped`, `fork.detached`, and `join`](fork.md) reachable from a `catch` head through unary and binary operator nodes only:
    - `join f catch h` is `EK0505` (write `Fiber.join(f) catch h`).
    - `fork e catch h` is `EK0505` (write `fork Effect.catch(e, ($e) => Effect.succeed(h($e)))`, or `fork Effect.catch(e, h)` for an `effect` handler, so `e` stays on the caller and the handler runs on the forked fiber; `fork (e catch h)` runs `e` here and forks its result, which is `EK1703` unless that result is an Effect).
    - `(join f) catch h` and `(fork e) catch h` are not `EK0505` (though `(fork e) catch h` is still `EK0506` because a `Fiber` is not an Effect in Effect 4.1.1).
  - Erased TypeScript wrappers (`as`, admitted angle-bracket assertions, `satisfies`, non-null `!`, and type-only instantiation expressions without a call) are transparent to the `EK0505` head search. Explicit source parentheses remain a boundary (emitter-added grouping does not count). Wrappers retain native type checks and do not alter call, literal, or source-function boundaries. See [the checked examples](../../design/src/002-running.md#catch).

### `await`, Promises, and unrun Effect checks

- `await` keeps JavaScript's exact meaning and belongs only to `async` functions: `await` inside an `effect` function reports `EK0102`, and `await` on an Effect inside an `async` function is a compile error.
- **`await` on `Fiber` or `Deferred`:** In `async` code, `await` on a `Fiber` or `Deferred` keeps TypeScript's native behavior and emits an [Effect lint warning](../tooling/effect-lint.md) (formerly `EK4609` and `EK4610`). To obtain the completion value inside an `async` function, use the explicit bridges `await runPromise(Fiber.join(fiber))` and `await runPromise(Deferred.await(deferred))`; `join fiber` and `try Deferred.await(deferred)` are valid only in effect code.
- **Unrun Effect / Promise predicate:** `EK0103`, `EK0508`, `EK0404`, and `EK0507` share a single test for whether a value may be an unrun Effect (or Promise): a type matches when it is not `never`, `any`, or `unknown` and at least one union member is an Effect (or `PromiseLike`). `try`, `catch`, and `try.all` use assignability.
- **Inferred Effect arguments:** Plain generic calls whose inferred type argument is an Effect are covered by [`EK4802`](effect-and-async-functions.md#inferred-effect-arguments); `try` runs only an Effect, and explicit type arguments keep the Effect as data.

## Prior art

- Zig's `try` and `catch`.
- Rust's `?`.
- Swift's `try`, which marks each call that can fail.
- Effect's `yield*`.


## Carried over from VIP-5 (main, through 2026-12-08)

Text added to or revised in VIP-5 on main after this spec was migrated:

## Amendment: idempotent `try` over `catch` (2026-11-28)


### Empirical benchmark finding

On 2026-11-28, we ran a 342-trial live cached-skill coding benchmark comparing Effect 4.1.6 TypeScript against Human VibeLang (`.vibe`) and four compact VibeLang dialects (`vibe-micro`, `vibe-prime`, `vibe-toon`, `vibe-sexpr`) across three models (`claude-sonnet-5-5`, `claude-haiku-5-5`, and `gpt-6.2-sol`) on 22 language-neutral tasks (18 stratified across all 6 `benchmark-30` categories plus 4 multi-subsystem 60–100 LOC hard tasks), with Turn-1 single-shot grading (`Pass@1`) and 1 compiler-feedback repair turn (`Pass@2`).

**Pinned environment:** VibeLang `0.0.15 (TypeScript 7.1.0-dev)` built from parent commit `3d73663d`, `effect@4.1.6`, `typescript@5.9.3`, Node `v26.10.0`, `js-tiktoken@1.0.21` (`o200k_base`). Each language received a balanced cached skill (1,284–1,675 tokens, 95–100% verified prompt-cache hits after warmup).

**Key finding:** Because JavaScript (`await p.catch(h)`) and Effect TypeScript (`yield* e.pipe(Effect.catch(h))`) return a Promise/Effect from `catch` that callers still `await`/`yield*`, coding models reflexively write `try e catch h` (`EK0505`) or `try (e catch h)` (`EK0502`). Across the benchmark, `EK0502` / `EK0505` on `try` + `catch` was the single largest Turn-1 failure mode across Vibe and Vibe-derived dialects:

| Model | Condition | Turn-1 `Pass@1` | `EK0502`/`EK0505` on `try`+`catch` | Effect after fixing `try`+`catch`, `EK0106`, `EK0301` (`vibe-prime`) |
| --- | --- | --- | --- | --- |
| `claude-sonnet-5-5` (n=22) | `vibe-human` | 20/22 (90.9%) | 1 of 2 Turn-1 failures | — |
| `claude-sonnet-5-5` (n=22) | `vibe-micro` | 18/22 (81.8%) | **4 of 4** Turn-1 failures | **21/22 (95.5%)**, 4/4 Hard, -35% code tokens vs TS |
| `claude-sonnet-5-5` (n=22) | `vibe-toon` | 14/22 (63.6%) | **8 of 8** (`EK0502`: 7, `EK0505`: 1) | — |
| `gpt-6.2-sol` (n=10) | `vibe-micro` | 5/10 (50.0%) | **5 of 5** (`EK0502`: 5) | **9/10 (90.0%)**, 4/4 Hard, -27% total output, -22% E2E latency, -12.9% \$/pass vs TS |
| `gpt-6.2-sol` (n=10) | `vibe-toon` | 1/10 (10.0%) | **6 of 9** (`EK0502`: 6) | — |
| `claude-haiku-5-5` (n=22) | `vibe-micro` | 9/22 (40.9%) | 4 `EK0502` failures | **17/22 (77.3%)** (+36.4 pts), Hard 0/4 → 3/4 |

**How to reproduce:**

1. Build the compiler and runtime from the repository root:
   ```sh
   sh scripts/build-vibelang.sh
   (cd packages/runtime && bun install --frozen-lockfile && bun run build)
   ```
2. Follow the exact offline 30-task verifier (`verify.mjs` / `verify-refs.mjs`, 150 verified references) and live 22-task cached-skill runner (`runner.mjs`) commands documented in `docs/user/benchmarks/agent-syntax/README.md` (with committed summary measurements in `docs/user/benchmarks/agent-syntax/results.json`).
3. Run across `effect-ts,vibe-human,vibe-micro,vibe-prime,vibe-toon,vibe-sexpr` for `claude-sonnet-5-5` (22 tasks), `claude-haiku-5-5` (22 tasks), and `gpt-6.2-sol` (10 tasks: `err-02-selective-match`, `svc-02-composed-layers`, `conc-03-try-all-settled`, `res-01-scoped-acquire-release`, `plat-01-json-parse-bridge`, `ui-02-async-command-transition`, and `hard-01` through `hard-04`).
4. Inspect failure codes (`EK0502`, `EK0505`, `EK0106`, `EK0301`) in the emitted JSON result file (`records[].turns[0].error`).

### Decision: idempotent `try` over `catch` (chosen over cold `catch`)

We considered two fixes:
- **Rejected — making `e catch h` return a cold Effect:** would break every existing `.vibe` file and VIP-75 (`e catch { when ... }`), abandon Zig's `try`/`catch` model, and add an extra `try` token to every recovery site.
- **Accepted — keeping `e catch h` eagerly running AND making `try` idempotent over `catch`:** zero breaking changes to valid `.vibe` programs, keeps concise `e catch h` valid, and eliminates both `EK0505` and `EK0502` when a human or model writes `try` around a `catch` expression:

1. **Unparenthesized `try` head before `catch` (`try e catch h`, `try e catch effect (err) => ...`, `try e catch { when ... }`):**
   - When the left operand of `catch` is directly an unparenthesized `try` expression (including transparent TypeScript wrappers `as`, `satisfies`, angle-bracket assertions, non-null `!`, and type-only instantiations, with no source parentheses around `try e` and not nested inside another binary operator such as `try a + try b catch h`), the compiler accepts it as equivalent to `e catch h`: `e` runs once inside the `catch`, and `EK0505` is no longer reported for that `try` head.
   - Explicitly parenthesized `(try x) catch h` retains its existing 2026-10-29 meaning: run `x` first, then catch failures of the inner Effect that `x` succeeds with.
   - `fork e catch h` and `join f catch h` retain `EK0505`, because `fork` and `join` are distinct fiber operations rather than redundant `try` prefixes.
   - `try` nested inside a compound head such as `(a ? try b : c) catch h` or `try a + b catch h` retains `EK0505`.
   - All other checks remain unchanged: `try nonEffect catch h` is still `EK0506`, `try x catch (e) { B }` is still `EK0509`, and outside effect code is still `EK0501`/`EK0504`.

2. **Parenthesized `try (e catch h)`:**
   - When the operand of `try` (skipping source parentheses) is a `catch` expression (`$catchExpression`) and the resolved result type of that `catch` expression is **not** an Effect (`!isEffectOperandType(c, t)`), `try` is accepted as an idempotent run boundary: it reports no `EK0502`, types as the `catch` expression's own result type `A | B`, and lowers directly to the `catch` expression without an extra `yield*`.
   - When the `catch` expression's resolved result type **is** an Effect (for example, `e` succeeds with an inner `Effect<number>` and `h` returns `Effect<number>`), `try (e catch h)` retains its existing meaning: the `catch` yields that inner Effect and the outer `try` runs it.
   - `try` on any non-`catch` non-Effect value (`try 42`, `try plainCall()`, `try promise`) retains `EK0502`.

```vibe
// All three are now valid and identical when fetchUser(id) returns User!NotFound:
const a = fetchUser(id) catch () => guest
const b = try fetchUser(id) catch () => guest
const c = try (fetchUser(id) catch () => guest)
const d = try fetchUser(id) catch { when NotFound: guest }

// Existing nested-Effect semantics are preserved:
const inner = (try loadEffect()) catch () => fallback   // catches the inner Effect returned by loadEffect()
const ran = try (loadNestedEffect() catch () => fallbackEffect) // outer try runs the inner Effect
```
