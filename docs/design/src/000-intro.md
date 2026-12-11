# The VibeLang specification

This specification documents the 0.0.x native compiler. The modular development compiler starts with TypeScript and loads syntax from optional packages. The [development guide](https://vibelang.sh/setup/language-plugins) describes that model.


This specification defines VibeLang as the accepted VibeLang Improvement Proposals (VIPs) and their public amendments define it, and nothing more. Each VIP lives in [`docs/design/vips/`](../vips/README.md), with the reasons for the decision and its history. Where this text and an accepted VIP or its public amendment disagree, the VIP wins and this text is the bug. Authorized clarifications are recorded in public amendments to the relevant VIP and its affected chapter, with the applicable pinned references and explicit reconciliation notes. Where a VIP is silent, its TypeScript or pinned TC39 counterpart applies.

Declaration serialization has one explicit exception for [cyclic inferred types](001-functions.md#declaration-output); ordinary TypeScript recursion checking still applies.

The previous specification and its decision log are in `docs/design/history/`. They are historical and not normative: nothing in them is part of the language unless a VIP adds it. The archived decision numbers and diagnostic registry describe the pre-VIP design. Decision notes record reversals within that archive. For current behavior, use the accepted or denied VIP and [Appendix B](900-appendices.md#appendix-b-diagnostics), where some diagnostic numbers have different meanings. Every pre-VIP form no VIP adds is retired: the compiler rejects it with a clear error, and the release notes list it. Data-type methods such as `x.map` on `Option` and `Stream` are among them. The migration sections of [Tooling](007-tooling.md), whose titles name a migration or a legacy form, and [Appendix B's transitional diagnostics](900-appendices.md#transitional-compiler-diagnostics) describe manual source changes and specify the interim diagnostics the toolchain reports during the upgrade.

## Principles

VibeLang is TypeScript with a small set of constructs for writing Effect programs. Four principles decide every rule.

1. **Syntax decides.** A keyword on a function, a block or an expression decides what it means. A function literal never becomes an Effect because a parameter expects one, and a type never decides whether a loop consumes a Stream (VIP-1, VIP-2, VIP-20). Class patterns follow their separate [dispatch rules](004-match.md#class-patterns), including static call and construct signatures (VIP-7, amended).
2. **Exact sugar for Effect.** Every construct means one specific piece of Effect TypeScript, shown beside it in this specification. Compiled code gives the same `Exit` as that Effect TypeScript, with finalizers in the same order (VIP-31). Failures, defects, interruption and `Cause` combination follow Effect. VIP-7 adds exhaustiveness checking and generated error matchers to TC39 matching, and retains compiler fixed checks for Effect's `Option`, `Exit`, `Result` and tagged errors until Effect ships custom matchers; none patches Effect at runtime. The retained tagged-error checks use resolved constructor bindings (aliases included, shadowing excluded) and each module's own guard (including subpath errors: `HttpClientError.HttpClientError` uses `HttpClientError.isHttpClientError`; VIP-7, amended), not `instanceof` or a bare `_tag` test, as listed in [Retained fixed patterns](004-match.md#retained-fixed-patterns).
3. **No ambiguity.** Every new keyword has exactly one reading. The new keywords are contextual, except `fork` and `join`, which are reserved words in effect code exactly as `await` is in an `async` function ([the grammar's Effect parameter](900-appendices.md#the-effect-parameter); VIP-17, amended). The expression forms of `try` and `catch` reuse words already reserved by JavaScript. "A little bit of ambiguity is unacceptable" (VIP-8). A proposal that can't meet that bar is denied (VIP-8, VIP-10, VIP-11, VIP-24).
4. **TypeScript's meaning outside Effect code.** Plain functions, `async` functions, `await`, `throw`, `using`, classes, `do` expressions and the pipe operator keep their TypeScript or pinned TC39 meaning. The [contextual-keyword rules](900-appendices.md#contextual-keywords) apply throughout `.vibe`, including plain code; a TypeScript statement beginning with one of those identifiers can therefore parse differently. `throw` is the exception: in an `effect` body it means typed failure through `Effect.fail`, and in other synchronous VibeLang code it is a compile error, because plain functions never throw ([Failures](003-failures.md#plain-code-never-throws)). Thrown types exist only for callables imported from TypeScript, JavaScript or a `module` body. [Legacy JavaScript restrictions](001-functions.md#direct-eval) also apply throughout `.vibe`, including plain functions (VIP-1, VIP-4, amended). [Platform restrictions](005-services.md#the-platform-standard-library) apply throughout `.vibe`, including plain functions and wrapper arrows (VIP-33).

## The language at a glance

| Construct | Means exactly | VIP | Chapter |
| --- | --- | --- | --- |
| `effect function f() { }`, `effect function (x) { }` (an expression), `effect () => …`, `effect m() { }` (a method) | a function returning `Effect.gen(function* () { … })` | 1 | [Functions](001-functions.md) |
| `A!E!R` | `Effect.Effect<A, E, R>` | 3 | [Functions](001-functions.md) |
| `try e` (unary, with the precedence of `await`) | `yield* e` | 5 | [Running Effects](002-running.md) |
| `e catch (err) => y`, `e catch effect (err) => …` | `yield* Effect.catch(e, …)` | 5 | [Running Effects](002-running.md) |
| `effect { … }` | `Effect.gen(function* () { … })` | 2 | [Running Effects](002-running.md) |
| `fork e`, `fork.in(s) e`, `fork.scoped e`, `fork.detached e`, `join f` | `Effect.forkChild`, `forkIn`, `forkScoped`, `forkDetach`, `Fiber.join` | 17 | [Running Effects](002-running.md) |
| `try.all [ … ]`, `try.race`, `try.any`, `try.allSettled` | `Effect.all(…, { concurrency: "unbounded" })`, `raceAllFirst`, `raceAll`, … | 18 | [Running Effects](002-running.md) |
| `for concurrent (const x of xs) { }` | `Effect.forEach(xs, …, { concurrency, discard: true })` | 19 | [Running Effects](002-running.md) |
| `for try (const x of stream) { }` | `Stream.runForEachWhile` | 20 | [Running Effects](002-running.md) |
| `effect function* p() { yield x }` | `Stream.callback` | 21 | [Running Effects](002-running.md) |
| `uninterruptible { restore { } }`, `interruptible { }` | `Effect.uninterruptibleMask`, `Effect.interruptible` | 22 | [Running Effects](002-running.md) |
| `throw e` in an `effect` function | `return yield* Effect.fail(e)` | 4 | [Failures](003-failures.md) |
| `error E { fields }` | `class E extends Data.TaggedError("E")<…> {}` | 13 | [Failures](003-failures.md) |
| `schema error E { fields }` | `class E extends Schema.TaggedError<E>()("E", { … }) {}` | 29 | [Failures](003-failures.md) |
| `match (x) { when P: …; }` | TC39 pattern matching, plus an exhaustiveness check, generated error matchers and fixed Effect pattern checks | 7 | [Pattern matching](004-match.md) |
| `service S { members }` | `class S extends Context.Service<S, { … }>()("key") {}` | 9 | [Services](005-services.md) |
| `provide L, K = v { … }` | `yield* Effect.provide(Effect.gen(…), [L, Layer.succeed(K, v)])` | 12 | [Services](005-services.md) |
| `retry`, `sleep`, `Schema`, `Layer`, … | Effect's exports and modules, in scope without an import | 6, 14, 33 | [Services](005-services.md) |
| `task T { effect call(…) … }`, `workflow W { effect call(…) … }` | durable step and derived workflow plan, with the experimental opt-in | 55, 58 | [Services](005-services.md#task-and-workflow-declarations) |
| `schema S { fields }` | `const S = Schema.Struct({ … }); type S = typeof S.Type` | 15 | [Data](006-data.md) |
| `data D { V; W { f: T } }` | `Data.TaggedEnum` and `Data.taggedEnum` | 16, 28 | [Data](006-data.md) |
| `x.vibex` | a `.vibe` file read with `.tsx`'s JSX language variant | 39 | [Configuration and tooling](007-tooling.md#vibex) |
| `module name { … }`, `import { a } from name` | a sibling `.ts` file and `import { a } from "./name.ts"` | 40 | [Modules and the top level](001-functions.md#modules-and-the-top-level) |

The table abbreviates the full translations: preserve [source function bindings](001-functions.md#meaning), dispatch [outward jumps](002-running.md#region-bodies) after `provide` and interruption blocks, and add the [custom matcher](004-match.md#class-patterns) to error classes. All Effect TypeScript meanings use the [pinned `effect` 4.1.1](007-tooling.md#the-effect-version).

Classes without an own `Symbol.customMatcher` use `instanceof`, built-ins use `Array.isArray` or `instanceof`, and primitives test `typeof` too, because compiled JavaScript can't read the pinned draft's engine slots. [Class patterns](004-match.md#class-patterns) gives the full rule.

What VibeLang leaves out is just as deliberate. The [appendix](900-appendices.md#denied-vips) lists the denied VIPs: no Effect meaning for `using`, no `Users.find(id)` shorthand, no trailing blocks, no `wire`. The [VIP index](../vips/README.md) records the current status of denied and open proposals, including the denial of handlers and the declaration manifest.

## How to read this specification

Each form has its syntax, the exact Effect TypeScript it means, and its diagnostics. Anything TypeScript or the pinned TC39 proposal already defines (evaluation order, binding, types, modules, resolution, declaration emit) is as in TypeScript and is not restated. Constructs generally have four parts; the type shorthand keeps its static rule under **Meaning**:

- **Syntax**, as links to the productions of [Appendix A](900-appendices.md#appendix-a-grammar), with prose and examples. Accepted forms still awaiting compiler support use their linked VIP as the grammar reference.
- **Static rules**, with the diagnostic each rule reports and its code in [Appendix B](900-appendices.md#appendix-b-diagnostics). VIP-34 requires every diagnostic to have a code; each imported Effect language-service rule prints a stable `EK38xx` code (VIP-38, amended).
- **Meaning**, as the exact Effect TypeScript the construct equals, beside the VibeLang.
- **Examples.**

A detail that no accepted VIP, public amendment, or TypeScript or pinned TC39 counterpart decides is marked **Undecided (pending VIP)**. Such details are not part of the language until decided.

### Examples are pending

The compiler is being changed to match the VIPs. Until it does, a VibeLang example it does not yet pass starts with a `// compiler-gap: pending VIP-N` line, which the snippet checker (`docs/tools/check-snippets.ts`) reports as a known gap rather than a failure. An Effect TypeScript comparison that needs undeclared helpers is marked `// fragment`, for example when it calls `fetchUser` without declaring it. Complete comparisons omit that marker and can be checked as self-contained programs. [Appendix D](900-appendices.md#appendix-d-flipping-pending-examples) says how to flip an example once its VIP is implemented.

## Chapters

1. [Functions and Effect types](001-functions.md): VIP-1, VIP-3, VIP-4 (legacy JavaScript), VIP-26, VIP-27, VIP-40.
2. [Running Effects](002-running.md): VIP-5, VIP-2, VIP-17 to VIP-23.
3. [Failures](003-failures.md): VIP-4, VIP-13, VIP-29, VIP-41.
4. [Pattern matching](004-match.md): VIP-7.
5. [Services and the environment](005-services.md): VIP-9, VIP-12, VIP-6, VIP-14, VIP-33, VIP-55 to VIP-58.
6. [Data](006-data.md): VIP-15, VIP-16, VIP-28, VIP-44 (schema mapping).
7. [Configuration and tooling](007-tooling.md): VIP-30, VIP-32, VIP-34, VIP-38, VIP-39, VIP-59.
8. [Runtime guarantees](008-runtime.md): VIP-31.
9. [Appendices](900-appendices.md): the grammar, the diagnostics, the denied and open VIPs, flipping pending examples, and theorems and proofs.

## Acceptance and release support

A VIP joins the specification when the maintainer accepts it under the [acceptance rules](../vips/README.md#acceptance). The supported core of alpha 0.0.16 covers the 33 accepted VIPs numbered 1 to 41. Of VIP-44, the alpha supports its schema mappings as an amendment to VIP-15. VIP-43's theorems and proofs and VIP-44's broader durable-value rules sit outside the supported core.

VIPs 55 through 73 were accepted on 2026-11-23. [Chapter 5](005-services.md#task-and-workflow-declarations) describes the experimental `task` and `workflow` syntax (VIP-55), its capability metadata (VIP-58), and the status of durable waits and worker imports (VIPs 56 and 57). [Chapter 7](007-tooling.md#eval-files-vip-59) records the accepted eval tooling (VIP-59). Implemented compiler features in this set can require the experimental opt-in during alpha rollout. The individual VIPs give the accepted rules and implementation status.

VIPs 60 through 73 add standard-library APIs and conventions. They leave the language and compiler unchanged. See the [library inventory](005-services.md#accepted-standard-library-vips) for the modules and current status.

## Retired continuation forms

The first-release retirement diagnostics are `EK3501` for `control` and `handle` syntax or resolved continuation-runtime `Control`, `resume`, `resumeWith`, `abandon` and `handle`, and `EK4607` for a retired `select` block. [VIP-35](../vips/0035-handlers-open.md) is denied. Ordinary TypeScript bindings, callback parameters and members with these names keep their native meaning. Parser recovery only diagnoses and migrates old source.

As for every relic, migrate consumers before enforcing rejection.
