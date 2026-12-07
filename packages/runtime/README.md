# vibelang-runtime

> **Warning:** VibeLang is v0. The language will change in major, breaking ways. It is not suitable for production use.

The runtime for VibeLang programs: the helpers that JavaScript compiled by the
[`vibelang`](https://www.npmjs.com/package/vibelang) compiler imports. Each
helper gives a VibeLang form the behavior of the Effect code it replaces, on
Effect 4's fibers, scopes, and services: `x catch h`, for example, compiles to
a helper call that recovers as `Effect.catch` does. Install it beside
`vibelang`; your own code rarely imports it directly.

The first release uses ordinary services and providers. `.vibe` code cannot
reference the continuation API: the compiler rejects `control`, `handle`, and
continuation-runtime references with `EK3501`, and `select` blocks with
`EK4607`. Code that depends on continuations needs an explicit service or
Effect redesign. VIP-35 remains open and is outside the first release.

## What is in the alpha

VibeLang 0.0.16 is the alpha: the core language of the 33 accepted VIPs
numbered 1 to 41. The [accepted runtime modules](#accepted-runtime-modules)
are experimental. The compiler's built-in opt-in covers `Durable`, the
`task` and `workflow` helpers (`$task` and `$workflow`), and the
[open-proposal modules](#open-proposal-modules-opt-in) `Human`, `Fuzz`,
`FuzzSimulation`, `Eval`, `Test`, `Memory`, `Scorer` and `Patterns`.
Enable it in `tsconfig.json`, `jsconfig.json` or `vibe.config.json`.

```json
{ "vibe": { "experimental": ["builtins"] } }
```

Without the opt-in, the first use of a gated module in a file reports `EK3013`. Platform
`Experimental` modules, such as `Experimental.FileSystem` and
`Experimental.Encoding`, are VIP-33's [platform additions](#experimental-platform-apis):
they are core and need no opt-in.

## Install

```sh
npm install vibelang-runtime effect@4.1.1
```

JavaScript compiled by `vibelang` imports `effect` and `vibelang-runtime`, so an
application lists both as dependencies; `create-vibelang` apps already do. The
runtime requires **effect@4.1.1 exactly**: the kernel accesses that version's
fiber continuation stack. Install one copy of `effect`; with two, a Scope can
miss fibers it must stop.

## Build and test in the repository

These commands apply to a checkout of the
[VibeLang repository](https://github.com/smithersai/vibelang), not to the
installed package. From `packages/runtime`:

```sh
bun install
bun run build
bun run test
```

The build uses TypeScript to write ES2022 JavaScript modules, declarations,
source maps, and declaration maps to `dist/`. Node 22.22.3 (22.x) or Node 24.11.1 or later and Bun 1.4 load the
package's JavaScript export; TypeScript resolves it to `dist/index.d.ts`. The
package includes `dist/`, this README, and the license; build before packing or
installing a local copy. Generated files under `dist/` are ignored.

`bun run test` builds, then runs behavior tests through the package export;
`bun test` uses the current build. The tests import `bun:test`, so they run
only under Bun; Vitest cannot load that module. Fast-call suite only:
`bun run build && bun test tests/fastcalls.test.ts`.

From the repository root, `sh scripts/test-node-versions.sh` checks Node 22.22.3
and current Node 24: it runs `tests/node-compat.mjs` directly under Node, the
Bun suite with that Node on PATH for its subprocess consumers, and the compiler
package tests. Build the native compiler and install the test dependencies first.

The Node floor includes the imported-CommonJS `require(esm)` cache and synchronous loader-hook fixes in
[Node 22.22.3](https://nodejs.org/en/blog/release/v22.22.3) (Node.js #59679).
Earlier Node 22 versions fail compiler import-hook consumers with
`ERR_VM_MODULE_LINK_FAILURE`, even though they supply the individual APIs.

The full suite also runs the repository's shared kernel law suite. Install its
pinned dependencies once, as the repository's
[CONTRIBUTING.md](https://github.com/smithersai/vibelang/blob/main/CONTRIBUTING.md)
describes.

The tests cover each helper module, resource and interruption behavior, and
isolated Node, Bun, and browser bundle consumers, and compile a TypeScript
consumer against the declarations.

## Import paths

Code the `vibelang` compiler generates imports its helpers from
`vibelang-runtime/internal`. The package root re-exports the same helpers, so
hand-written JavaScript can compose them from `vibelang-runtime`:

```js
import { Effect, $bind, $program } from "vibelang-runtime"

const answer = $program(() => $bind(42))
console.log(await Effect.runPromise(answer))
```

Applications normally write `.vibe` programs and let the compiler pick these
helpers. Programs stay lazy: a helper that receives a program starts no root
fiber; an explicit Effect runner starts execution at the application boundary.

### Effect primitives in TypeScript interop

Use `Effect.interrupt` and `Effect.yieldNow` as Effect values when composing
TypeScript interop code. They work with the runtime's masking, catch, service
provision and finalization helpers.

```ts
import { Effect } from "effect"

const interrupted = Effect.interrupt
const yielded = Effect.andThen(Effect.yieldNow, Effect.succeed(1))
```

The compiler-owned `vibelang-runtime/internal` entry and the public `vibelang-runtime/core` subpath both preserve the Effect version check and helper identities without any static dependency on the optional `Experimental` namespace. Core helpers import the Effect subpaths they use, so unrelated Effect modules also stay out of their dependency graph. The public package root and experimental subpaths retain their existing exports. Keep the compiler and runtime versions aligned.

## Effect version guard

At module load, `version.js` statically imports the public `effect/package.json`
export with the JSON import attribute and checks its version. This works in Node
and Bun, and bundlers inline the same metadata without a Node module loader or
file-system access. A mismatch names the runtime version from its installed
package manifest, the installed and required Effect versions, and the command
`npm install effect@4.1.1`.
Package metadata keeps module side effects, so browser tree shaking can't drop
the guard when a caller imports only a helper. The mismatch tests cover a
different patch version and Effect 3.

## Public exports

Every export from the package root. `$` marks compiler helpers; types have no
JavaScript value. Decisions are in [`docs/design/history/DECISIONS.md`](../../docs/design/history/DECISIONS.md).

A row whose decision is VIP-55 is an open proposal: it is experimental and
needs the [opt-in](#what-is-in-the-alpha).

The continuation exports below remain for legacy artifacts and migration
verification. Their presence in this package does not make the retired forms
or runtime references valid in first-release `.vibe` source.

| Export | Purpose | Decision |
| --- | --- | --- |
| `$assertMatch` | Require a successful pattern match | - |
| `$asyncHatch` | Adapt an asynchronous hatch and its optional AbortSignal | - |
| `$await` | Lower a retired await form | - |
| `$awaitAll` | Type of a retired `await.all`, which the compiler reads to report `EK1802`; compiled code never calls it | VIP-18 |
| `$awaitAllSettled` | Type of a retired `await.allSettled`, read to report `EK1802`; compiled code never calls it | VIP-18 |
| `$awaitAny` | Type of a retired `await.any`, read to report `EK1802`; compiled code never calls it | VIP-18 |
| `$awaitRace` | Type of a retired `await.race`, read to report `EK1802`; compiled code never calls it | VIP-18 |
| `$catchCause` | Recover a complete Cause while preserving control abandonment | - |
| `$defineProperty` | Captured Object.defineProperty intrinsic | - |
| `$eager` | Track eager-call depth and its shared limit | - |
| `$errorSubclass` | Construct a tagged error subclass | - |
| `$errors` | The key under which a `trusted` value carries its failure classes | D514 |
| `$extract` | Extract pattern bindings; optional third argument retains a member pattern receiver | - |
| `$failureOf` | Find the first expected failure in a recoverable Cause | - |
| `$finallyExit` | Run cleanup with the try block exit | - |
| `$forConcurrent` | Run a concurrent loop | - |
| `$freeze` | Captured Object.freeze intrinsic | - |
| `$global` | Captured global object, for a global failure class such as SyntaxError that a binding of the module shadows | - |
| `$is` | Test a lowered pattern; optional third argument retains a member pattern receiver | - |
| `$join` | Join a fiber or collection of fibers | - |
| `$task` | Build a `task` declaration's value from its boundary signature, options, schemas and implementation | VIP-55 (open, experimental) |
| `$workflow` | Build a `workflow` declaration's value from its options, schemas and body | VIP-55 (open, experimental) |
| `DurableOptions` | Type of a declaration's `static readonly` options | VIP-55 |
| `Task` | Type of a `task` declaration's value | VIP-55 |
| `Workflow` | Type of a `workflow` declaration's value | VIP-55 |
| `DurableSchemas` | Type of a declaration's derived payload, success and error schemas | VIP-44, VIP-55 |
| `$handoff` | `return W.to(…)` in W's own body, typed by W's parameters | VIP-55 |
| `$Handoff` | Type of a handoff in a workflow's written return type | VIP-55 |
| `Handoff` | Type of a workflow round's handoff, `W.to(…)` | VIP-55 |
| `$foreign` | One function of a `foreign "c" from "lib"` block: a lazily loaded native binding, synchronous for `pure fn` and an Effect requiring `Capability.Ffi` for `effect fn` | VIP-81 (open) |
| `$reprC` | A `@repr("C") schema`: its struct codec, checked against the layout the compiler computed | VIP-81 (open) |
| `$ReprC` | Type of a `@repr("C") schema` value | VIP-81 (open) |
| `$FfiCallError` | Type of the failure every `foreign` `effect fn` may raise | VIP-81 (open) |
| `$FfiCapability` | Type of the `Capability.Ffi` requirement of a `foreign` `effect fn` | VIP-81 (open) |
| `$try` | `try p` before an Effect value, which the lowering writes as `yield* p` (VIP-5) | - |
| `$tryAll` | `try.all [a, b]`: run every Effect at once and keep their results in order (Effect.all, unbounded) | VIP-18 |
| `$tryAllSettled` | `try.allSettled [a, b]`: run every Effect at once and return each one's `Exit`; never fails | VIP-18 |
| `$tryAny` | `try.any [a, b]`: the first Effect to succeed wins; fails with every failure when all fail (Effect.raceAll) | VIP-18 |
| `$tryRace` | `try.race [a, b]`: the first Effect to finish wins, success or failure (Effect.raceAllFirst) | VIP-18 |
| `$noFailure` | Sentinel for a Cause without a recoverable expected failure | - |
| `$uninitializedBinding` | Create a private pattern-binding TDZ identity for a compiled module | VIP-7 |
| `$readBinding` | Read an initialized pattern binding or throw `ReferenceError` | VIP-7 |
| `$bindingReference` | Preserve native read and write ordering for pattern bindings | VIP-7 |
| `$noMatch` | Throw for a value that no match arm handled | - |
| `$patternError` | Mark an unsupported pattern during checking | - |
| `$duplicateBinding` | Throw `ReferenceError` when a pattern initializes one binding twice | VIP-7 |
| `$provideEntries` | Provide a block's `Layer` providers and `Key = value` entries through `Effect.provide` in source order | VIP-12 |
| `$provideService` | Supply a service implementation | - |
| `$registerErrorMatcher` | Record and return a generated error matcher so error subclasses retain tag matching | D278, VIP-7 |
| `$relation` | Test a relational pattern (`<`, `>`, `<=`, `>=`, `in`) as the proposal does | - |
| `$relates` | Tell whether a relational pattern admits its subject, before its operand runs | VIP-7 |
| `$rest` | Extract object rest properties for a pattern | - |
| `$isError` | Refine the Schema of an `Error` field to `Error` instances | VIP-44 |
| `$schemaErrorFamily` | Register a schema error family and its union schema | - |
| `$schemaErrorMatcher` | Install a schema error declaration matcher that tests its tag across package copies | VIP-7, VIP-29 |
| `$schemaErrorMember` | Register a schema error subclass with its ancestor families | - |
| `$select` | Lower a retired select operation | - |
| `acquireDisposable` | Effect's `acquireDisposable`, recording the value whose disposal it registered so `using` releases it once | D401, D481 |
| `acquireRelease` | Effect's `acquireRelease`, recording the value whose release it registered so `using` releases it once | D401, D481 |
| `callback` | Adapt a callback API with cancellation | - |
| `customMatcher` | Shared custom pattern matcher key, installed and typed as `Symbol.customMatcher` | VIP-7, VIP-27 |
| `detach` | Fork a program independently of the current block | - |
| `interruptible` | Run a program with interruption enabled | - |
| `join` | The prelude's `join`: `join(x)` is the keyword `join x`, joining a fiber or collection of fibers | D391, D432 |
| `restore` | Restore the enclosing uninterruptible region’s previous interruptibility | - |
| `runCallback` | Run a program with a callback for its exit | - |
| `runFork` | Run a program on a new fiber | - |
| `runPromise` | Run a program as a Promise | - |
| `runSync` | Run a synchronous program | - |
| `sync` | Run a TypeScript hatch; exceptions become defects | - |
| `uninterruptible` | Run a program with interruption masked | - |
| `$bind` | Run an Effect result or lift an ordinary value during prototype call lowering | D24 |
| `$bindMethod` | Internal compiler adapter: capture a method and receiver without reading its `bind`, `call` or `apply` properties; invoke after the arguments | VIP-2 |
| `$propertyKey` | Internal compiler adapter: convert a computed key before a `do` where it stands, as a computed key in a literal does (`ToPropertyKey`) | VIP-2 |
| `$spreadItems` | Internal compiler adapter: spread the items a spread before a `do` produced where it stood, without reading `Array.prototype[Symbol.iterator]` | VIP-2 |
| `Bind` (type) | Keep `$bind`'s success, failure, and requirement types | D24 |
| `$program` | Convert a zero-argument function to a lazy, rerunnable Effect | D7 |
| `$programs` | Convert an iterable of zero-argument functions to an array of Effects, or a record of them to a record of Effects | D49 |
| `$isRun` | Test whether a call's value runs where the call stands: an Effect that isn't a Config, a Context key, or an Error (including cross-realm YieldableErrors) | D24, L3 |
| `$direct` | Name the property, `f[$direct] = f$direct`, that gives callers in other modules a pure function's plain body | D10, D65 |
| `$done` | Return a finished fast call's value, as `Exit.succeed(value)` when the run check would run the value | L2 |
| `$settle` | Finish a fast call eagerly after its first step, or return the Effect that resumes its body on the fiber | L2 |
| `$fast` | Make the fast entry that bounds eager nesting; emitted today for every function the projector can't prove pure | L2, D10 |
| `Fast` (type) | Type a fast entry's result: the body's value, or an Effect that produces it | L2 |
| `$normal` | Represent normal completion of a lowered region or loop body | D14, D26 |
| `$catch` | Recover a cause containing expected failures only | D13, D28, D46 |
| `$catchExpression` | Run a catch expression's left side and recover as `$catch` does | D236 |
| `$isFailure` | Test a caught failure's `_tag` against a retired typed catch clause's tags | D131, D216 |
| `$finally` | Run cleanup on every exit and retain cleanup failures | D15, D46 |
| `$expected` | Mark a typed failure thrown in a function that compiles to plain JavaScript | D54, D282 |
| `$caught` | Return the expected failure the catch of an Effect function that compiles to plain JavaScript received, and rethrow a defect | D54, D282 |
| `$thrown` | Unwrap the expected failure a plain function's catch received, and return any other exception as it is | D54, detail 205 |
| `$finallyFailure` | Join a failure a plain function's finally block raises to the failure in flight; two failures with a defect leave as a `SuppressedError` that stands for their joined cause | D15, D54, D340 |
| `$plainSync` | A plain function's Effect form: run the plain form, failing with the cause a `SuppressedError` the runtime made stands for, and record the plain form on the program | D340, D446 |
| `$plainOf` | A plain function's plain form from another module, before its module has attached `f[$direct]` too | D268, D446 |
| `$joinedFrame` | Internal compiler adapter: fail a generated frame with the cause a `SuppressedError` the runtime made stands for, where Effect would make it one defect | D340, D341 |
| `$region` | Create a block-owned scope without adding it to the body's Context | D14, D47 |
| `$using` | Run an acquisition with a block's scope, keeping its own interruptibility, and register disposal for objects and functions with interruption masked; await `Symbol.asyncDispose` when no acquisition release exists and no `Symbol.dispose` is present | D14, D25, D94 |
| `$fork` | Fork into a block's scope, with `forkIn`'s options, or require a scope from the caller | D19, D47 |
| `$forkIn` | Fork into the scope `fork.in(s)` names, with the scope written first | D47 |
| `$forkScoped` | Fork `fork.scoped` into the current `Scope` | D47 |
| `$forkDetach` | Fork `fork.detached` into a fiber nothing owns | D47 |
| `fork` | Expose `Effect.forkScoped` to TypeScript and prelude type positions | D4, D19 |
| `forkIn` | Fork a program into a given Scope | D47 |
| `$Context` | Expose Effect's Context namespace for generated service references | D1, D40 |
| `$service` | Create the Context key base merged with a generated service interface | D1, D45 |
| `$schemaService` | Base of a generated `schema service` class: `$service(key)` plus its RpcGroup thunk and typed-transport members | VIP-57 (experimental) |
| `$worker` | The handle a `with { type: "worker" }` import binds: module URL, schema services, bundled-entry flag | VIP-57 (experimental) |
| `$reference` | Create the `Context.Reference` base of a service class that declares `static readonly default` | D40, D45 |
| `ServiceKey` (type) | Name the static side of a compiled service class or legacy control artifact in its declaration file | D45 |
| `ReferenceKey` (type) | Name the static side of a compiled service class with a static default in its declaration file | D40, D45 |
| `$control` | Retained legacy helper: register one kernel operation per control method | D2 |
| `Control` | Retained legacy control base; first-release references report `EK3501` | D2, D4 |
| `wire` | Retained legacy (denied by VIP-24): compose layers in the dependent-first order computed by the compiler | VIP-24, legacy D27 |
| `Continuation` (type) | Type the clause-local, one-shot continuation token: `Continuation<V, E, H>` | D16, D50 |
| `handle` | Retained legacy handler; first-release references report `EK3501` | D16, D50 |
| `resume` | Retained legacy continuation resume; first-release references report `EK3501` | D16 |
| `resumeWith` | Retained legacy injected resume; first-release references report `EK3501` | D17 |
| `abandon` | Retained legacy abandonment; first-release references report `EK3501` | D16 |
| `$tailResume` | Return a tail-resume request without adding a clause frame | D18 |
| `$tailResumeWith` | Return a tail-resume request with an injected Effect | D17, D18 |
| `$clause` | Type a handle statement's clause bindings for the checker; compiled code never calls it | D132 |
| `YieldOf` (type) | Type a producer body's yields until a loop or a Stream handles them | D26 |
| `Producer` (type) | A producer: a `Stream` that also carries its body | D26 |
| `$produce` | Turn a generated producer body into a cold `Stream`: `Stream.callback` with a one-element buffer, ended by `Queue.end`. Its result omits the callback-supplied `Scope` requirement and retains other services | VIP-21 |
| `$yield` | Perform the built-in yield operation | D26 |
| `$yieldAll` | Yield every element of another producer, a Stream, or an iterable (`yield*`) | D26 |
| `$forOf` | Pull a Stream, a producer included, or iterate a JavaScript iterable with IteratorClose, and lower loop completion records | D18, D26 |
| `$bindingIterators` | Internal compiler state for statement-lowered array binding defaults; preserves native jumps and closes unfinished iterators in order | VIP-2 |
| `$iteratorFrame` | Legacy compiler adapter retained for previously compiled programs; current compilers abandon failed generators without resuming them | VIP-31 |
| `$matchCache` | Internal compiler helper: cache pattern property presence, property reads and iterable pulls, and close unfinished iterators on JavaScript completion; an Effect failure abandons them | VIP-7, VIP-31 |
| `$forStream`, `$toStream` | Kept for the prototype compiler's output: `$forOf`, and the identity | D26 |
| `trusted` | Wrap a synchronous implementation as one plain function that carries its expected-failure classes | D249, D514 |
| `$trusted` | Run a trusted call: an instance of a listed class is an expected failure, any other exception a defect | D5, D23 |
| `$trustedPlain` | Run a trusted call inside a plain function's own try: a listed exception becomes an expected failure its catch receives | D54, D282 |
| `Effect` | Supply the prelude Effect namespace | D4 |
| `Layer` | Supply the prelude Layer namespace | D4 |
| `Schema` | Supply the prelude Schema namespace | D4 |
| `Scope` | Supply the prelude Scope namespace | D48 |
| `Experimental` | Supply the prelude Experimental namespace: VibeLang's additions where Effect lacks an API | VIP-33 |
| `TaggedError` | Expose Effect's `Data.TaggedError` | D3 |
| `pipe` | Supply the prelude pipeline function | D8 |
| `Exit` | Expose Effect completion values to TypeScript adapters | D43 |
| `runMain` | Run a prototype entry program and return its Exit | D38 |
| `$entry` | Run an entry module's `main` when the host started the module, unbundled or as a bundle's entry module | D135 |
| `$runMain` | Run an entry module's `main` as `NodeRuntime.runMain` would, when `@effect/platform-node` isn't installed | D135 |
| `$sqlBooleans` | Wrap a `schema database` query's tag so the 0 and 1 a SQLite or MySQL driver answers for its boolean columns read as `false` and `true` | VIP-80 |
| `$sqlNumbers` | Wrap a `schema database` query's tag so the decimal strings a PostgreSQL or MySQL driver answers for `bigint` and `numeric` values (`COUNT`, `SUM`, `AVG`) read as the `number` the column is typed | VIP-80 |
| `$brandNominal` | Create a zero-cost nominal `brand Name = Base` constructor backed by `Brand.nominal` | VIP-83 |
| `$brandRefined` | Create a refined `brand Name = Base where pred` Effect-returning constructor with `.is`, `.option`, `.result`, `.unsafe`, `.brand`, and custom-matcher support | VIP-83 |
| `$brandAll` | Compose `brand Name = A & B` constructors through `Brand.all` with the same refined brand surface | VIP-83 |
| `suspend` | Bridge callback registration with a resumer that reports a lost race | D43 |
| `Resumer` (type) | Type `resume` and the callback registration state | D43 |
| `handoff` | Bridge sources that acknowledge cancellation before releasing late values | D43 |
| `HandoffProtocolViolation` | Report duplicate delivery or delivery after acknowledged shutdown | D43 |

The kernel's implementation modules are private package files; their source
stays in `src/kernel/` so the original law and trace suites can test the
continuation machine directly. Code the `vibelang` compiler generates imports
its helpers from `vibelang-runtime/internal`, as [Import paths](#import-paths)
says; hand-written code imports from the package root. Only the prototype text-only
projector also imports `vibelang-runtime/data-methods`, described below. Tests and
instrumentation import the kernel module itself from `vibelang-runtime/kernel`,
such as its `hooks`, which report each capture and resumption; the compiler's
acceptance case `stack-depth` uses them to check that loops run in constant stack.

## Native FFI (VIP-81, open)

`vibelang-runtime/ffi` calls C-ABI shared libraries with no N-API, no
`node-gyp` and no npm dependency. Under Bun it dispatches through `bun:ffi`,
and under Node through the experimental `node:ffi` builtin, which Node exposes
only when started with `--experimental-ffi`. Deno, `vibe run` and a Node
without that flag have no backend yet: there a load fails with a typed
`FfiLoadError` whose `reason` is `"unsupported-runtime"`, unless the host
installs `globalThis.__VIBE_FFI_BRIDGE__`. Under `node:ffi` a callback is made
through an open library, so open one with `FFI.dlopen` before `FFI.callback`.

- `FFI.dlopen(path, symbols)` opens a library for the enclosing `Scope` and
  needs `Capability.Ffi`; `FFI.callback(signature, fn)` makes a C-callable
  function pointer for the same `Scope`.
- `FFI.struct(fields)` is a zero-copy codec over a C-layout struct (`size`,
  `align`, `offsets`, `alloc`, `read`, `write`, `view`). Its layout matches
  what `cc` reports for `sizeof`, `alignof` and `offsetof` on 64-bit targets.
- `FFI.unsafe` holds the raw pointer operations (`ptr`, `read`, `CString`,
  `toArrayBuffer`), so a review can find every one.
- `Capability.allowAll`, `Capability.denyAll` and `Capability.allowPaths(globs)`
  are the layers that grant or refuse loads; a refusal carries `EK5801`.

A `foreign "c" from "lib" { ... }` block lowers to `$foreign`, one binding per
function, and a `@repr("C") schema` to `$reprC`. A `foreign` library is loaded
on first use and stays loaded. Its name gets the host's suffix (`libimage` is
`libimage.so` on Linux) and is looked up in the directories of the
`VIBE_FFI_LIBRARY_PATH` environment variable before the system loader's own
path. An `effect fn` runs on the calling thread today; the worker pool and
cancellation token that VIP-81 describes are not built.

## Data method dispatch

`vibelang-runtime/data-methods` exports `$method`, the helper the prototype
text-only projector ([Fast calls without types](#fast-calls-without-types))
imports for data-first method calls, and the `MethodCandidate` type. The
`vibelang` compiler uses type information to resolve data-first method calls
at compile time. The prototype helper runs a callable member with its receiver.
Otherwise, exactly one matching Effect module candidate receives the value as
its first argument. An absent or ambiguous candidate keeps JavaScript's
missing-method failure.

## Total forms and checked assertions

Since 0.0.14 the compiler tracks `JSON.stringify`, `String.prototype.repeat`,
`Number.prototype.toFixed`, `encodeURI`, `encodeURIComponent`,
`Redacted.value`, `Effect.runSync` and test assertions as calls that may
throw, and a plain function never throws. `vibelang-runtime/total` exports a
total form of each built-in, which returns a fallback where the built-in would
throw, so a plain function may call it:

| Built-in | Total form | Fallback |
|---|---|---|
| `JSON.stringify(value, replacer, space)` | `jsonText(value, replacer, space)` | `"null"` for a cycle, a `BigInt`, a throwing `toJSON` or replacer, or a value with no JSON text |
| `encodeURIComponent(value)` | `uriComponent(value)` | Each lone surrogate is written as U+FFFD |
| `encodeURI(text)` | `uriText(text)` | Each lone surrogate is written as U+FFFD |
| `value.toFixed(digits)` | `fixed(value, digits)` | `String(value)` when `digits` is out of range |
| `text.repeat(count)` | `repeated(text, count)` | `""` for a negative or infinite count, or a result that is too long |
| `Redacted.value(secret)` | `revealed(secret)` | `""` once the secret is wiped |
| `Effect.runSync(effect)` | `ranSync(effect)` | None: `effect` must be `Effect.Effect<A>`. Wrap one that can fail in `Effect.orDie`, which is what `runSync` did to its failure |

A fallback changes what happens in the cases that used to crash. Make the
caller an `effect function` instead when the failure matters.

`check(assertion, ...args)` runs an assertion that may throw as an Effect that
fails with `UnknownError`, for test assertions in effect code. The arguments
are evaluated first, in the caller's effect code, so they may run effects:

```vibe
import { check } from "vibelang-runtime/total"

try check(assert.equal, try load(), 1)
try check((actual) => expect(actual).toBe(1), try load())
```

Its parameter type, `Assertion<Args, A>`, is declared `@throws {unknown}`, so
it accepts `assert.*` and any other function that may throw. Pass an
assertion unbound only when it does not use `this`.

## Experimental platform APIs

These modules are VIP-33's platform additions, part of the core alpha; they
need no opt-in. The [accepted runtime modules](#accepted-runtime-modules)
and [open-proposal modules](#open-proposal-modules-opt-in)
that share the `vibelang-runtime/experimental` path are listed separately.

`vibelang-runtime/experimental` holds what VibeLang adds where Effect lacks a
platform API (VIP-33), one module per service, each also a subpath:
`vibelang-runtime/experimental/FileSystem` (Effect's `FileSystem` plus
`access` with `executable`, `open` with `nonBlocking` and `File.chmod`),
`vibelang-runtime/experimental/Crypto` (the members of Effect 4.0's `Crypto`,
which Effect 4.1 removed, plus `hmac`, `sign` and `verify`), `vibelang-runtime/experimental/Process` (the optional native uid, process id,
platform, host name and other facts, `kill` and `isRunning`),
`vibelang-runtime/experimental/Locks` (Web Locks: `hold`, `tryHold` and
`query`) and `vibelang-runtime/experimental/MediaQuery` (`matches` and
`changes` over `window.matchMedia`). Each service has its own key; `FileSystem` is a superset of
Effect's interface. The layers are in
`vibelang-runtime/experimental/platform-node` (`ExperimentalNodeServices`,
`ExperimentalNodeFileSystem`, `ExperimentalNodeCrypto`, `ExperimentalNodeProcess`, `ExperimentalNodeStdio`, `ExperimentalNodeLocks`, `ExperimentalNodeHttpServer`), `vibelang-runtime/experimental/platform-bun`
(`ExperimentalBunServices`, `ExperimentalBunFileSystem`, `ExperimentalBunCrypto`, `ExperimentalBunProcess`, `ExperimentalBunStdio`) and `vibelang-runtime/experimental/platform-browser`
(`ExperimentalBrowserServices`, `ExperimentalBrowserCrypto`, `ExperimentalBrowserLocks`, `ExperimentalBrowserMediaQuery`, `ExperimentalBrowserInfo`, `ExperimentalBrowserWindow`, `ExperimentalBrowserDocument`, `ExperimentalBrowserResizeObserver`, `ExperimentalBrowserIntersectionObserver`, `ExperimentalBrowserMutationObserver`, `ExperimentalBrowserResponse`, `ExperimentalBrowserFileReader`, `ExperimentalBrowserAnimations`, `ExperimentalBrowserAudioContext`). A layer of a service
that extends Effect's provides the experimental service and Effect's service
of the same name from one implementation; a `Crypto` layer provides the
experimental `Crypto` and the platform's Effect crypto services, such as
`SecureRandom` and `Digest`. `ExperimentalNodeServices` and `ExperimentalBunServices`
are Effect's bundles plus `FileSystem`, `Crypto`, `Process` and `Stdio`;
`ExperimentalBrowserServices` provides `Crypto`, Effect's crypto services, the browser services; `ExperimentalNodeLocks`, which requires Node 24.5 or later and locks
within one process only, is in no bundle. Install the matching
`@effect/platform-*` package, an optional peer dependency. The
platform-neutral modules import only `effect`, and the service keys are pure,
so a program that does not use them bundles none of them.

The remaining individual subpaths are:

| Subpath | Purpose |
| --- | --- |
| `vibelang-runtime/experimental/Animations` | Browser animation controls |
| `vibelang-runtime/experimental/AudioContext` | Browser audio context operations |
| `vibelang-runtime/experimental/BrowserInfo` | Browser and navigator information |
| `vibelang-runtime/experimental/Document` | Document operations |
| `vibelang-runtime/experimental/FileReader` | Browser file reading |
| `vibelang-runtime/experimental/ResizeObserver` | Element resize observation |
| `vibelang-runtime/experimental/Window` | Window operations |
| `vibelang-runtime/experimental/ChildProcess` | Experimental child-process compatibility helpers |
| `vibelang-runtime/experimental/Headers` | Experimental header compatibility helpers |
| `vibelang-runtime/experimental/NodeStream` | Experimental Node stream compatibility helpers |
| `vibelang-runtime/experimental/IntersectionObserver` | Scoped stream of element intersection entries |
| `vibelang-runtime/experimental/MutationObserver` | Scoped stream of mutation record batches |
| `vibelang-runtime/experimental/Response` | Native Web Response construction with standard Headers |
| `vibelang-runtime/experimental/Request` | Experimental request compatibility helpers |
| `vibelang-runtime/experimental/Stdio` | Effect standard I/O plus `awaitInputClosed` |
| `vibelang-runtime/experimental/Dns` | Typed DNS resolution |
| `vibelang-runtime/experimental/Encoding` | Pure `decodeBase64Lenient`, requiring no layer |
| `vibelang-runtime/experimental/platform-worker` | `ExperimentalWorkerDns` layer |

### Accepted runtime modules

| Subpath | Purpose |
| --- | --- |
| `vibelang-runtime/experimental/Capability` | Check platform operations against a policy and narrow grants for a caller |
| `vibelang-runtime/experimental/Durable` | Resume a crashed workflow from its journal and reuse completed steps |
| `vibelang-runtime/experimental/Trigger` | Start workflows on a schedule or deliver verified webhooks |
| `vibelang-runtime/experimental/WorkQueue` | Offer keyed work to a worker and wait for its durable result |
| `vibelang-runtime/experimental/Model` | Select a model provider and replay recorded calls and streams in workflows |
| `vibelang-runtime/experimental/Agent` | Run typed model cell loops (`Agent.run`, `Agent.stream`), discover installed coding agents, and run configured agents over ACP |
| `vibelang-runtime/experimental/Rpc` | Provide and call `schema service` RPC groups across worker threads, processes, and remote hosts |
| `vibelang-runtime/experimental/Tools` | Standard capability-checked filesystem, shell, HTTP, web, and LSP tools and toolkits |
| `vibelang-runtime/experimental/McpClient` | Connect to stdio and Streamable HTTP MCP servers as allowlisted toolkits |
| `vibelang-runtime/experimental/Sandbox` | Run isolated commands and jobs behind standard platform services (`directory`, `command`, `container`, `kubernetes`, `interpreter`) |
| `vibelang-runtime/experimental/Secrets` | Resolve secrets at an HTTPS egress proxy using HMAC placeholders and response scrubbing |
| `vibelang-runtime/experimental/Otlp` | Export scrubbed, bounded logs, metrics, and traces over OTLP |
| `vibelang-runtime/experimental/Logger` | Mirror a durable run's log records, scrubbed, into its journal (`Logger.journal`) |

### Open-proposal modules (opt-in)

These modules are built from open proposals (VIPs 56, 66, 69, 70, 71 and 73). They are
experimental, not part of the alpha, and `.vibe` code that names one, through
`Experimental` or its subpath, needs the [opt-in](#what-is-in-the-alpha).

| Subpath | Purpose |
| --- | --- |
| `vibelang-runtime/experimental/Human` | Questions a durable workflow asks a person, and the answers that wake it |
| `vibelang-runtime/experimental/Eval` | Eval suites, runs, baselines, regression comparison and a gate with a CI exit code |
| `vibelang-runtime/experimental/Scorer` | Scorers with a stable identity: `exact`, `contains`, `checks`, `rubric` (a model judge) and `make`; `bind` scores a durable workflow's live runs into a memory or SQL score store |
| `vibelang-runtime/experimental/Memory` | Facts that outlive a run, recalled by query within a byte budget |
| `vibelang-runtime/experimental/Fuzz` | Feedback-guided fuzzing over a Schema or an Effect `Arbitrary`: shrunk, replayable findings and a corpus store |
| `vibelang-runtime/experimental/FuzzSimulation` | An execution mode for `Fuzz` that makes fiber scheduling and virtual time part of the input |
| `vibelang-runtime/experimental/Test` | Test doubles for agentic programs: `replay`, a `LanguageModel` that answers from a recording, `decisions`, the same for a `DecisionModel`, `record`, which records what the file is missing, `modelServer`, the recording served over HTTP, `durable` and `restartable` engines with `crash`, `host`, a machine of fixed files and scripted commands, `journal` and `divergence` assertions over a durable run, and `conformance.engine()`, nine cases that certify a workflow engine |
| `vibelang-runtime/experimental/Patterns` | Orchestration patterns as plain Effect code: `Panel.run`, `ReviewLoop.run`, `Bounded.run`, `Quarantine.run`, `CheckSuite.run`, `MergeQueue.run`, `Runbook.run`, `Escalation.run`, `Debate.run`, `MapReduce.run`, `Saga.run`, `Kanban.run`, `Supervisor.run`, `Sidecar.run`, `DriftDetector.run`, `Intervene.run`, `Trellis.validate`, `Trellis.execute`, `DelegationChain.run`, `Optimizer.run`, `ScanFixVerify.run`, `Recursion.run`, `Burndown.round`, `Burndown.run`, `PatternError` |

Each pattern of `vibelang-runtime/experimental/Patterns` also has its own subpath,
`vibelang-runtime/experimental/patterns/*`, such as
`vibelang-runtime/experimental/patterns/Panel`, so a declaration file can name a
pattern's result type. `vibelang-runtime/experimental/patterns/internal` is closed.

The Node, Bun and browser service bundles provide both `Experimental.Response` and
`Experimental.Headers`. A VibeLang handler can copy incoming headers and return
a native Web response with the following effect function:

```ts
export effect function reply(input: globalThis.Headers) {
  const headers = try Experimental.Headers.Headers
  const responses = try Experimental.Response.Response
  const copied = try headers.copy(input)
  const response: Response = try responses.create("ok", { headers: copied })
  return response
}
```

### Browser conformance tests

From `packages/runtime`, install Chromium with `bunx playwright install chromium`,
then run `VIBELANG_REQUIRE_BROWSER_TESTS=1 bun test tests/experimental-browser-services.test.ts`.
The tests bundle the browser service layer and run it in a real Chromium page
and a worker. The required mode fails if Chromium is missing; ordinary runtime
test runs report the browser tests as skipped when it is unavailable. Browser
fixture failures include page errors and console errors.

`vibelang-runtime/experimental/NetAddress` exports the pure `isIPv6` predicate. It delegates address grammar to Effect and preserves Node-compatible scoped literals without a Node import, service or layer.

## Fast calls without types

> **Prototype.** This section describes the executable rendering of the
> text-only projector, which only the unpublished TypeScript 7 content mapper
> runs. Its call rules (L2, L3) are not the language's: the `vibelang` compiler
> decides from types.

The text-only projector (decision (B)) can't see types, so `$isRun`, `$direct`,
and the fast-call helpers decide at run time what the fork decided from types.
That decision's language changes: a function is plain JavaScript only with a
plain return annotation (L2), and a call runs its value when the value is an
Effect at run time (L3). No helper changes what a call computes.

| Call in an Effect body | JavaScript the projector writes |
| --- | --- |
| A same-file pure function | `f$direct(x)` |
| A function another `.vibe` module exports | `(($t = (f[$direct] ?? f)(x)), f[$direct] ? $t : ($isRun($t) ? (yield* $t) : $t))` |
| Any other same-file function | `(($t = f$fast(x)), $isRun($t) ? (yield* $t) : $t)` |
| Anything else | `(($t = c), $isRun($t) ? (yield* $t) : $t)` |

A fast entry runs the function's generator, `f$body`, eagerly on the caller's
stack. If the body finishes without needing the fiber, the entry returns the
value through `$done`, which wraps in `Exit.succeed` a value `$isRun` would run.
Otherwise it returns an Effect that resumes the body on the fiber after the
Effect the body yielded, or the failure the body yielded. The call site then
has the slow call's result, `yield* f(x)`. A yielded Exit resolves in place, as
Effect.gen's own generator step resolves it. The projector writes this entry
today for every function it can't prove pure:

```js
const f$fast = $fast(f$body)
```

A planned per-function entry uses `$done` and `$settle` directly for functions
outside a same-file call cycle:

```js
function f$fast(a, b) { const it = f$body(a, b), s = it.next(); return s.done ? $done(s.value) : $settle(it, s) }
```

Only a same-file call cycle nests eager runs without limit; a call of another
module's function, a lambda, or a function value starts its body on the fiber.
`$fast` counts eager nesting: after 100 nested entries it returns the slow
call's Effect, which starts the body on the fiber with heap frames (D10). Each
eager level holds three JavaScript frames, sized by the body's live locals.
Node 26.10's default stack overflows at 3,085 levels with no locals, 888 with
80, 485 with 200, and 272 with 400; with 80 locals on a 6,000-frame plain base
stack, at 297. Bun 1.4.1 overflows at 9,384 with no locals and 4,143 with 80. A
cap of 100 leaves room in these measured cases but can't guarantee stack safety
for every body: enough live locals, a deeper base stack, or plain recursion
inside a body can still overflow. A RangeError becomes a Die; retrying the body
would be unsound because its side effects may already have run. The tests run
100,000-deep recursion on Bun and Node, including Node bodies with 0, 80, and
200 live locals.

The run check also recognizes cross-realm YieldableErrors, whose Effect 4.1.1
string key `"~effect/Effect/identifier"` is `"YieldableError"`, so they stay
data even when `instanceof Error` is false.

The edges, each with a test in `tests/fastcalls.test.ts`:

- Handlers, `resume`, and interruption see the suspended body as an ordinary
  generator frame: tail and non-tail resumes, a continuation resumed twice,
  and cleanup on interruption behave as for the slow call.
- The eager part has no interruption check or scheduler yield, like a
  `$direct` call. An interrupt pending at the call arrives at the first
  suspension, after the eager part ran; the slow call takes it before the
  body starts.
- A failure the body yields, and a defect it throws after its first step,
  surface at the call site's `yield*`, inside the caller's regions, with the
  slow call's Cause. A throw in the planned per-function entry's first step,
  or while `f$body(a, b)` binds its parameters, leaves the caller's body as a
  JavaScript exception, which the fiber makes the same defect at the
  caller's step; an Effect body has no JavaScript `try` (D54) to see the
  difference. `$fast`'s entry catches both.
- Running one suspended fast call twice is a defect: the body resumes once.
- The fast path has no span, so a function that D34's tracing compiles with
  `Effect.fn` keeps the slow call.

Nanoseconds per call, in the text-only study's shapes: 200,000 calls of
`n * 2` in one Effect function, best of 15 rounds. From this directory:

```sh
bun run build && node tests/fastcalls-bench.mjs
```

| Call | ns per call |
| --- | ---: |
| `$direct`, same file (D10 today) | 1.9 |
| Plain helper + `$isRun` (L3) | 4.8 |
| `f[$direct]`, another module | 6.0 |
| Fast call, pure body | 14.9 |
| `$fast` entry, pure body | 15.1 |
| Fast call, body yields an Exit | 36.2 |
| `$fast` entry, body yields an Exit | 37.2 |
| Effect function + `$isRun` | 118.3 |
| Fast call, body suspends | 139.4 |
| Effect function, `yield* f(x)` (the slow call) | 149.0 |
| `$fast` entry, body suspends | 149.4 |
| Effect function, body yields an Exit | 228.5 |
| Effect function, body suspends | 428.8 |

The run check alone costs 2.9 ns over an inline call; the property check,
4.1 ns. Node 26.10.0 measured these on a Mac mini (darwin arm64, 14 cores) that
other jobs held at a load average of 78 to 147, so each row is the best of two
runs. Rows that allocate (Effect functions and suspending fast calls) still
carry that load: on an idle machine the study measured the slow call at 179 ns
and a suspending one at 259 ns. Rows that don't allocate repeated within 0.5 ns.

## Provide blocks

`provide Key = value { }` compiles to
`$provideEntries(body, [$provideService(Key, "Key", value)])`. Each entry is
`Layer.succeed(Key, value)`, and the complete provider list goes through
`Effect.provide`, as VIP-12 requires. Later providers of the same service win,
including when a written `Layer` follows a service entry. Native scopes, `Layer`
memo maps and finalizers apply to every form.

The benchmark compares the block helper with its native Layer counterpart and
with `Effect.provideService`. Run it from this directory:

```sh
bun run build && node tests/provide-bench.mjs
```

## Prototype compatibility

The continuation contracts in this section describe retained prototype runtime
behavior, outside the first-release language.

The extraction keeps the prototype's helper names and execution behavior. The
compiler orders `wire` arguments with dependents before providers; the runtime
doesn't inspect or sort Layer dependencies. `$trusted` tests `instanceof`
against the classes the compiler passes (D51); the prototype matched exception
tags and constructor names.

`Continuation<V, E, H>` follows D50: `V` is what the perform site receives, `E`
the operation's declared errors, which `resumeWith`'s program may raise, and `H`
what `resume` returns. `handle` takes `H` to be the program's own result,
exact when no clause that returns a value of another type resumes; with
`onReturn`, `H` is `never`, so a clause's tail `resume` adds nothing to the
`handle`'s result (D97).

A producer is a `Stream`: Effect's `Stream.callback` with a one-element
buffer and the `suspend` strategy (VIP-21). Each run starts its body on a fiber
of its own; `yield v` offers `v` to the stream's queue, and `Queue.end` ends the
stream when the body returns. The producer may run up to two elements ahead of
its consumer, one in the buffer and one waiting to be offered. Closing the
stream, as a loop that ends early does, interrupts that fiber, which runs the
producer's cleanup; a failure of that cleanup reaches no one, as in Effect.

`Experimental.Stdio` extends Effect standard I/O with `awaitInputClosed`, a cold listener-only wait for stdin end/close. It preserves transport input bytes and error ownership; Node/Bun layers and test overrides are available through the experimental subpaths.

The guarded package entry exports every runtime ABI helper with the same identity as the ABI module, including generated error matcher registration. Keep compiler and runtime versions aligned when distributing generated modules.

The build graph checks that the guarded entry and ABI module export the same runtime values and identities through Node's package condition. It also replays generated matcher registration across subclass histories.
