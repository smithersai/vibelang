# VIP-5: `try` runs an Effect; `await` is only for Promises

**Status:** accepted by Will, 2026-10-28.

Before its first release, VibeLang ships no quick fixes or codemods of its own. TypeScript's built-in code fixes remain available.

## Decision

```ts
async function get(q) { return await queryDb(q) }          // await: Promises only, exactly as in JavaScript

effect function load(id) {
  const u = try fetchUser(id)                     // runs the Effect; a failure propagates
  const g = fetchUser(id) catch () => guest       // runs it; on a failure, gives guest
  const h = fetchUser(id) catch effect (e) => match (e) {
    when NotFound: guest;
    when DbError: throw e;                        // fails again, typed (VIP-4): the handler is an effect function
  }
  try sleep("1 second")                           // an Effect that can't fail is still run with try
  await queryDb(id)                               // expect-error: EK0102; await belongs to async functions
}
```

- `try e` runs the Effect `e` inside an `effect` function or block and gives its success value. A failure propagates to the enclosing Effect, as Zig's `try x` means `x catch |e| return e`.
- **Amended 2026-10-30: completed Effects and scheduling.** `try e` uses the accepted `yield* e` execution under Effect's scheduler; it adds no Promise job, implicit `yieldNow` or mandatory suspension. A synchronously completing operand may continue in the same turn, while suspension or the cooperative scheduling budget can run other fibers. The `await` analogy governs source placement, precedence and evaluation order. Explicit `try yieldNow` requests a cooperative yield without promising a global order for unrelated fibers. See [Running Effects](../src/002-running.md#try-follows-await).

- **Amended 2026-10-30: corresponding execution contexts.** Comparisons with `await` pair an `async` body with an `effect` body; neither operator becomes permitted in the other kind of function, and transparent expressions inherit their source context.
- `e catch y` runs `e`, and on a failure evaluates `y`, as Zig's `catch` takes a value or `|err|`. As in Zig, you write `try x` or `x catch y`, never both. **Amended 2026-10-29:** the handler's syntax decides whether it runs Effects, as VIP-1 decides for any function:

  | Written | Effect TS |
  | --- | --- |
  | `x catch (e) => f(e)` (a plain function; a `throw` inside is `EK0401`, VIP-4, amended 2026-10-31) | `Effect.catch(x, (e) => Effect.succeed(f(e)))` |
  | `x catch effect (e) => …` (an effect function; it runs its Effects, and `throw` fails again, typed) | `Effect.catch(x, (e) => Effect.gen(…))` |

  Recorded under Will's standing approval of recommendations, after the differential fuzz suite found that the earlier example's `throw` was a defect. *Superseded 2026-10-29 15:57: the handler is always a function literal (below).*
- **Amended 2026-10-29: `catch` binds like `??`.** It has the same precedence and is left-associative: `a catch b catch c` means `(a catch b) catch c`, and `x = a catch b` assigns the result. Mixing it with `??`, `||` or `&&` without parentheses is a compile error, as JavaScript requires for `??`. Recorded under Will's standing approval of recommendations.
- `try` is only for Effects. A call that may throw, and a Promise, is first wrapped into an Effect with Effect's own functions (VIP-6: `Effect.try`, `tryPromise`), then run with `try`.
- An `effect` function has no `try`/`catch` statement. It handles failures with `catch` and `match`.
- **Amended 2026-10-29: no `try` statements of any kind**, `try`/`finally` included. Cleanup uses Effect's `ensuring` or `onExit` (VIP-6 globals): `try ensuring(write(x), close())`. Effect code has exactly one `try`, the one that runs an Effect. Recorded under Will's standing approval of recommendations.
- `await` keeps exactly JavaScript's meaning and belongs only to `async` functions:
  - `await` inside an `effect` function is an error;
  - `await` on an Effect inside an `async` function is an error.
- An Effect that can't fail is still run with `try`, and that is fine.
- **Clarified 2026-11-11: "still run with `try`" means run explicitly.** No Effect runs implicitly, whether or not it can fail: building one, as a bare call or `effect { }` does, runs nothing, and an Effect that can't fail needs the same explicit execution form as any other. `try` is the general form. The other execution forms run their operands too: `x catch h` above, `fork` and `join` (VIP-17), `try.all`, `try.race`, `try.any` and `try.allSettled` (VIP-18), `for concurrent` (VIP-19) and `for try` (VIP-20), the execution syntax nodes that VIP-1's inferred-argument amendment lists. VIP-12's "every Effect inside it is still run with `try`" means the same: a `provide` block runs its body, not the Effects its statements build.

*Corrected 2026-10-29: the examples call `queryDb`, a Promise-returning function imported from a `.ts` module, because VIP-33 forbids platform calls such as `fetch` anywhere in a `.vibe` file.*
- **Amended 2026-10-29: a non-literal function fallback.** In `x catch f`, where `f` is a non-literal function value, the fallback is the value `f`: syntax decides. A VIP-38 lint warning, with manual forms `catch (e) => …` or `catch effect { … }`, flags a fallback whose type is an Effect or a function. Proposed to Will on 2026-10-29; accepted without objection. *Superseded 2026-10-29 15:57: a value fallback no longer exists (below).*
- **Amended 2026-10-29: `try` works like `await`.** It is a unary operator with `await`'s precedence, and where `await` can't appear in an `async` function (its parameter list, a class field initializer, a `static` block), `try` can't appear in an `effect` function. Will, 2026-10-29: "try works like await."
- **Amended 2026-10-29: annotated handler parameters.** In `catch (e: NotFound) => …`, the parameter's type annotation is allowed and checked as for a TypeScript arrow parameter: the error type must be assignable to it (the old EK2112 no longer fires for it). Proposed to Will on 2026-10-29; accepted without objection.
- **Amended 2026-10-29: `await fiber`.** In async code, `await` on a `Fiber` has TypeScript's behavior, plus a VIP-38 lint warning suggesting `join` (EK4609 becomes that lint). Proposed to Will on 2026-10-29; accepted without objection.
- **Amended 2026-10-29: `await deferred`.** In async code, `await` on a `Deferred` has TypeScript's behavior, plus a VIP-38 lint warning suggesting `try Deferred.await(d)` (EK4610 becomes that lint). Proposed to Will on 2026-10-29; accepted without objection.
- **Amended 2026-10-29: the handler is always a function literal.** Its syntax decides its kind: `x catch (e) => v` (also function expressions) is plain, and its result is the fallback value; `x catch effect (e) => …` runs an Effect and may fail again. `x catch () => guest` replaces the value form `x catch guest`, which is removed. A named function needs a wrapper, `x catch (e) => f(e)`, so syntax alone decides. This replaces the handler table above (including `x catch effect { … }`) and the non-literal function fallback amendment. *Corrected 2026-10-30: this amendment also listed `async` arrows as plain handlers; the amendment below makes them syntax errors (decided detail 85; found by the round-19 review).* Decided by Will, 2026-10-29 15:57: "It asked me to confirm a decision I already made."
- **Amended 2026-10-29: a throwing call in a plain handler.** A known throwing call in a plain `catch` handler's eager parameter/default/destructuring initialization (computed binding keys included) or body is a compile error, with the manual form `catch effect (e) => try Effect.try(() => …)`. The 2026-10-31 amendment below makes an explicit `throw` in a plain handler an `EK0401` error. Use nonthrowing effect-handler parameters and bridge throwing initialization inside its body; keeping the throwing work in its parameters is still an eager-parameter error. Implicit initialization exceptions retain their defect policy, and merely defining a nested source function adds no initialization calls. Decided by the agent on 2026-10-29 under Will's rule "when I state a principle, the agent derives the concrete rule and acts; I can override later" (decided detail 39).
- **Amended 2026-10-29: `(try x) catch h`.** `(try x) catch h` is allowed: it catches the Effect that `x` succeeds with. "Never both" covers only the unparenthesized `try x catch h`. Decided by the agent on 2026-10-29 under Will's rule "when I state a principle, the agent derives the concrete rule and acts; I can override later" (decided detail 61).
- **Amended 2026-10-29: a plain handler returning an Effect.** A plain `catch` handler whose result type is an Effect gets a VIP-38 lint warning, with the manual form `catch effect (e) => try …`: `fetchUser(id) catch (e) => fetchUser("guest")` gives the unrun Effect. Decided by the agent on 2026-10-29 under Will's rule "when I state a principle, the agent derives the concrete rule and acts; I can override later" (decided detail 62).
- **Amended 2026-10-29: no generator or `async` handlers.** `async` arrows, `async` function expressions, generator expressions and async generator expressions are syntax errors as `catch` handlers, requiring removal of `async` or `*`. Decided by the agent on 2026-10-29 under Will's rule "when I state a principle, the agent derives the concrete rule and acts; I can override later" (decided detail 85).
- **Amended 2026-10-29: one test for an unrun Effect or Promise.** `EK0103`, `EK0508`, `EK0404` and `EK0507` ask whether a value may be an unrun Effect (or Promise): a type answers yes when it is not `never`, `any` or `unknown` and at least one union member is an Effect (or `PromiseLike`). `try`, `catch` and `try.all` keep assignability. Decided by the agent on 2026-10-29 under Will's rule "when I state a principle, the agent derives the concrete rule and acts; I can override later" (decided detail 89).
- **Amended 2026-10-29: `fork` and `join` heads before `catch`.** `EK0505` covers a `fork`, `fork.in(s)`, `fork.scoped`, `fork.detached` or `join` reachable from a `catch` head through unary and binary operator nodes only, by the same rule as `try`: `join f catch h` is `EK0505` (write `Fiber.join(f) catch h`), and `fork e catch h` is `EK0505` (write `fork Effect.catch(e, ($e) => Effect.succeed(h($e)))`, or `fork Effect.catch(e, h)` for an `effect` handler, so `e` stays on the caller and the handler runs on the forked fiber; `fork (e catch h)` runs `e` here and forks its result, `EK1703` unless that result is an Effect). `(join f) catch h` and `(fork e) catch h` are not `EK0505`; `(fork e) catch h` is still `EK0506`, as a `Fiber` is not an Effect in Effect 4.1.1. Decided by the agent on 2026-10-29 under Will's rule "when I state a principle, the agent derives the concrete rule and acts; I can override later" (decided detail 99).
- **Amended 2026-10-30: the value and effect-block rows are removed.** The table rows `x catch guest` and `x catch effect { … }`, removed from the table above, are superseded by the function-literal rule (decided detail 31a): write `x catch () => guest` and `x catch effect () => { … }`; `x catch effect { return 7 }` is a syntax error. Recorded by the agent from Will's decision 31a (decided detail 31b).

*Corrected 2026-11-02: the Decision example's handler is `catch () => guest`; the value form `catch guest` it showed was removed by the 2026-10-29 amendment above (found by the round-7 review).*

*Corrected 2026-10-29: the example ends every `match` arm with `;`, the last one included, as the pinned TC39 grammar requires; a newline is not a separator (found by the round-3 review).*

- **Amended 2026-10-30: unchecked operands retain native delegation.** After the static Effect-assignability check, `try e` is still `yield* e`, with no dynamic Effect guard, Promise conversion or non-Promise identity. An unchecked noniterable produces its native `TypeError` as a defect. An unchecked iterable can instead complete normally, delegate Effects or return a value; no blanket rejection of all runtime non-Effects is added. Ordinary typed arrays and generators still fail the static operand check. See [Running Effects](../src/002-running.md#meaning) and the [runtime witness](../src/008-runtime.md#unchecked-delegation).

- **Amended 2026-10-30: diagnose the missing handler function first.** A parameter list followed directly by a block after `catch`, as in `try x catch (e) { B }`, is the existing `EK0509` malformed-handler error. Do not also report `EK0505` for that same incomplete handler. Once a function literal is present, the ordinary head check applies; independent context and separate syntax errors remain. Repair explicitly to `x catch effect (e) => { B }` or a plain fallback `x catch (e) => { B }` under their distinct existing throw/result rules. When adding the arrow by hand, keep valid parameters, bindings and source jump targets. A plain handler’s returned Effect stays unrun. See [the handler rule](../src/002-running.md#catch).

- **Clarified 2026-10-30: warning repairs keep the source callable's context.** The `await fiber` and `await deferred` amendments above preserve native `await` behavior. In an ordinary `async` function, the explicit-bridge rule of VIP-1 and this VIP gives `await runPromise(Fiber.join(fiber))` and `await runPromise(Deferred.await(deferred))` when the author wants the completion value. Their Effect-body forms, `join fiber` and `try Deferred.await(deferred)`, are outside-effect errors in that `async` body. This corrects the repair wording, not warning severity or execution: reporting a warning does not start either value, and a repair does not silently change the enclosing function's kind.

- **Amended 2026-10-30: return values stay unflattened.** An `effect` function returns its body value as `Effect.gen` success data. A returned inner Effect stays unrun: `return e` keeps it, while `return try e` runs it and returns its success. A successful `try` and a plain `catch` handler result likewise keep their immediate value as data, without recursive execution or thenable assimilation. An `async` return instead assimilates its returned Promise or thenable. This records the existing VIP-1 counterpart rather than adding implicit execution.

- **Amended 2026-10-30: erased TypeScript wrappers in a `catch` head.** The `EK0505` unary/binary head search treats `as`, admitted angle-bracket assertions, `satisfies`, non-null `!` and type-only instantiation expressions without a call as transparent. Explicit source parentheses remain a boundary; emitter-added grouping does not count. The wrappers keep native type checks and do not change the existing call, literal or source-function boundaries. See [the checked examples](../src/002-running.md#catch).
- **Amended 2026-10-31: a `throw` in a plain handler is `EK0401`** (VIP-4). A call known to throw in its parameters or body is too. Write `catch effect` to make the throw a typed failure. The old lint warning `EK0511` retires.

- **Amended 2026-10-31: the remaining `catch` grammar code.** `catch` mixed with `??`, `||` or `&&` without parentheses, and a member access or call after any closed handler (a parenthesized handler, a function-expression handler or a block-bodied arrow handler), are `EK0512`; parenthesize the whole catch expression to attach that access or call to its result. `EK0504` to `EK0510` keep their specific triggers; the old `EK0511` is retired (above). Decided by the agent under Will's rule "when I state a principle, the agent derives the concrete rule and acts; I can override later" (decided detail 247).

- **Clarified 2026-11-03: every closed handler.** The member access or call in the `EK0512` trigger is the one after any closed handler: a parenthesized handler, a function expression or a block-bodied arrow, as the [Running Effects](../src/002-running.md#catch) prose and Appendix A's `ClosedCatchExpression` say since the 2026-11-03 block-bodied arrow correction. `a catch () => { }.call(o)` is `EK0512`, not an unassigned syntax error.

## Prior art

- Zig's `try` and `catch`.
- Rust's `?`.
- Swift's `try`, which marks each call that can fail.
- Effect's `yield*`.

## Will's words

> "using try and catch like zig seem like they really make a lot of sense to me. Then await can stay a promise thing … So then rather than overloading anything. We don't overload await it just means promise await. We instead [have] try be how you unwrap an effect. And then we have a concise way to wrap an sync or a promise in an effect. Sync that does not throw you can just callIt() normally otherwise it yells at you for not try if it has error type or error is unknown. promise you must wrap in an effect and then you can try it too."

> "I don't think effect functions should allow try catch statements nor do they need try catch statements nor would it be idiomatic to use them if we did support them. I think the cost for can't fail is fine."

> "Ok I accept that VIP"

> "for 2 yea it works pretty much like zig" (on `catch` taking a value or a function of the error)

## Footnote: old VibeLang

Old VibeLang is a reference only; nothing in it is part of the language unless a VIP adds it. For implementers, this VIP replaces:


- VIP-1's "await unwraps both". VIP-1 has been updated to match this VIP.
- D540's `await`, which ran Effects.
- The `try`/`catch` statement in Effect code.



## Later VIPs

- `for await` over a Stream, and `await.all` / `await.race`, need new spellings. They are decided in their own VIPs.


- **Amended 2026-11-01: no guessed operand conversion.** A value that fails the structural Effect operand test keeps `EK0502`; migration inserts no conversion and unwraps nothing. An `asEffect` member does not grant permission to insert a call. `Option.some(1)` and `Result.succeed(2)` fail the test in the pinned Effect version. Remove an old wrapper's run manually only when the resulting program preserves its behavior.

## Amendment: inferred Effect arguments

**Amended 2026-11-03:** [VIP-1's dated inferred-argument amendment](0001-effect-and-async-functions.md#amendment-inferred-effect-arguments-2026-11-03) defines the `EK4802` trigger, argument positions, opt-outs, boundaries and repairs. `try` still runs only an Effect; an editor action checks the enclosing written failure and requirement channels. Explicit type arguments keep program data by the author's choice.

## Amendment: idempotent `try` over `catch` (2026-11-28)

**Status:** accepted by Will, 2026-11-28 (driven by the cached-skill LLM coding benchmark below).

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
2. Verify all 30 paired static references and token footprints offline (`benchmark-30` + compact dialects):
   ```sh
   node .smithers/evals/agent-evals/benchmark-30/verify.mjs
   node .smithers/evals/agent-evals/benchmark-30/clanker-study/verify-refs.mjs
   ```
3. Run the live cached-skill 22-task benchmark (18 language-neutral `benchmark-30` tasks + 4 hard composite tasks, Turn-1 + Turn-2 compiler repair; uses local `claude-rr` / `codex-rr` CLIs pinned per language for warm prompt caching):
   ```sh
   node .smithers/evals/agent-evals/benchmark-30/clanker-study/runner.mjs \
     --provider=claude --model=sonnet \
     --langs=effect-ts,vibe-human,vibe-micro,vibe-prime,vibe-toon,vibe-sexpr

   node .smithers/evals/agent-evals/benchmark-30/clanker-study/runner.mjs \
     --provider=claude --model=haiku \
     --langs=effect-ts,vibe-human,vibe-micro,vibe-prime,vibe-toon,vibe-sexpr

   node .smithers/evals/agent-evals/benchmark-30/clanker-study/runner.mjs \
     --provider=codex --model=gpt-6.2-sol \
     --langs=effect-ts,vibe-human,vibe-micro,vibe-prime,vibe-toon,vibe-sexpr \
     --tasks=err-02-selective-match,svc-02-composed-layers,conc-03-try-all-settled,res-01-scoped-acquire-release,plat-01-json-parse-bridge,ui-02-async-command-transition,hard-01-order-pipeline,hard-02-tx-resource-saga,hard-03-stream-config-fsm,hard-04-hedged-cache-deferred
   ```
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
