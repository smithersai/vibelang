# `throw` and calls that may throw

- **Plugin:** `effect`
- **Feature:** `throw` and calls that may throw
- **Lowered via:** contentMapper + `checkFile`/`queryType`
- **Status:** Active
- **Origin:** migrated from VIP-4

## Specification

```ts
// load.vibe
module io {                                    // TypeScript, as in a sibling .ts file
  /** @throws {Error} */
  export function parse(s: string): string { if (!s) throw new Error("empty"); return s }   // may throw
  export function queryDb(q: string): Promise<string> { return Promise.resolve(q) }
}
import { parse, queryDb } from io
error NotFound { id: string }

function add(a: number, b: number) { return a + b }                       // a plain function never throws
function bad(s: string) { if (!s) throw new Error("empty"); return s }    // expect-error: EK0401
async function get(url: string) { return Promise.reject(new Error(url)) } // allowed, as in TypeScript

effect function load(id: string, s: string, q: string) {
  if (!id) throw new NotFound({ id })          // the same as failing with Effect.fail(new NotFound({ id }))
  add(1, 2)                                    // ok: doesn't throw
  parse(s)                                     // expect-error: EK0403; may throw, so wrap it and run it with try
  try Effect.try(() => parse(s))               // ok: Effect.try (a reserved word, so not a global)
  try tryPromise(() => queryDb(q))             // a Promise is always wrapped (Effect global)
}
```

### Where `throw` is allowed

- **Effect code:** `throw e` fails the Effect with the typed error `e`, lowered via `contentMapper` identically to `Effect.fail(e)`.
- **`async` functions:** `throw` rejects the returned Promise, as in TypeScript.
- **Plain `.vibe` code (`EK0401`):** Plain `.vibe` functions never throw. A `throw`, or a call known to throw outside the `try` block of a `try`/`catch` statement, reports `EK0401`. Code that needs to throw lives in a `.ts`/`.js` file or a [`module` declaration](../syntax/module-declarations.md). See [Plain code never throws](../../design/src/003-failures.md#plain-code-never-throws).
- **Tracked vs. implicit throws:** "Never throws" counts tracked throws: no `throw` and no call known to throw is reachable from a plain `.vibe` function, so its thrown type is `never` and its [declaration output](../tooling/declaration-output.md) carries `@throws {never}`. A throw unreachable from well-typed input stays untracked—for example, `add(a: number, b: number)` rejects `add(1n, 1)` with `TS2345`, so reaching the `TypeError` of mixing `bigint` and `number` requires `any`. Untracked throws are defects: in effect code, the call dies with `TypeError`, as in `Effect.sync`.
- Before its first release, VibeLang ships no custom quick fixes or codemods; TypeScript's built-in code fixes remain available.

### Wrapping throwing calls and Promises in effect code

- An `effect` function calls non-throwing synchronous functions directly.
- Calling a function that may throw directly in effect code reports `EK0403`. Wrap it with an Effect wrapper and run it with [`try`](try-runs-effects.md): `Effect.try` for synchronous code and `tryPromise` for Promises (see [Effect globals](effect-globals.md); `try` is a reserved word, so `Effect.try` stays qualified).
- **Promises are always wrapped**, whether or not the Promise can reject. Tagged-template invocations use the same selected-signature Promise/thenable result test and explicit bridge. Runtime `import()` uses the same bridge: its own synchronous thrown type is `never`, and source argument expressions retain their separate contracts and evaluation order.
- **Only two wrappers admit a throwing thunk:** `Effect.try` and `Effect.tryPromise`. `sync`, `promise`, `callback`, and `suspend` take `LazyArg`, which has no `@throws`, so passing a throwing thunk to them is a compile error; use the matching wrapper instead.
- **Throwing calls inside wrapper thunks:** A function literal passed where the parameter's function type admits throws—the thunks of `Effect.try` and `Effect.tryPromise`, the `Promise` executor, and a callback passed to a `@rethrows` parameter—attributes calls known to throw inside that literal to the enclosing call. Thus `try Effect.try(() => parse(s))` is allowed, whereas `const read = (s: string) => parse(s)` in plain code is `EK0401`. An explicit `throw` inside that literal is still `EK0401`, and a function nested inside the literal is plain code of its own.

### Thrown-type contracts (`@throws` and `@rethrows`)

Throw tracking is enforced statically via `checkFile`/`queryType`:

- **One rule for all TypeScript and JavaScript:** Only a callable declared in a `.ts`, `.js`, or `.d.ts` file, an npm package, or a [`module` declaration](../syntax/module-declarations.md) has a thrown type. `@throws {T}` means it throws `T`; no `@throws` means it throws `unknown`. npm packages follow the exact same rule as local `.ts` files—there are no package-level exemptions, and package names, re-exports, or returned values grant no contract the declaration lacks.
- **`.vibe` callables (`EK0406`):** A `.vibe` callable always throws `never`. Nothing is inferred from a body, and writing `@throws` or `@rethrows` in a `.vibe` file reports `EK0406`.
- **Effectful callables:** A function whose return type is wholly `Effect`, `Stream`, or `Layer` cannot throw and is never throw-tracked; its failures live in the Effect error channel. `any`, `unknown`, and unions containing a non-effectful member are not effectful. Generic signatures are classified before type-argument substitution, through their constraints.
- **Contracts sit on call signatures:** `@throws` and `@rethrows` attach to individual call signatures (as TypeScript attaches JSDoc to each overload); a returned function's contract sits on its own signature. For example, in Effect 4.1.1, `Schema.decodeUnknownSync(schema)` only builds a decoder and throws nothing, while the returned decoder throws `SchemaError`. [Declaration output](../tooling/declaration-output.md) writes the contract on every emitted call signature.
- **Generated standard-library annotations:** Because `lib.d.ts` globals and Effect 4.1.1's non-Effect exports carry no JSDoc tags, VibeLang ships generated annotations for them: `@throws {never}` only when no `throw` is reachable from well-typed input (`Math.max`, `Option.some`), a named class when known (`JSON.parse` throws `SyntaxError`, sync decoders throw `SchemaError`), and `unknown` otherwise.
- **`@rethrows <param>`:** Declares that a foreign call throws what its callback throws (like Swift's `rethrows`). Shipped rethrowing globals include `map`, `forEach`, `filter`, `reduce`, `find`, `some`, `every`, `sort`, and `Array.from`. `setTimeout` does not rethrow, and the `Promise` executor's throws reject the Promise.
- **Implicit throws (defects):** Implicit runtime throws—such as reading a property of `undefined`, stack overflows, receiver or environment state errors in built-ins, and the pattern protocol—are not tracked and behave as defects, as in `Effect.sync`.
- **Other callable forms:** A function type or interface member with no `@throws` admits only `never`. A call through `any` or `Function` throws `unknown`, and a union of callables throws the union of its alternatives. `new X()` is tracked; getters and setters are not.
- **Testing assertions (`vitest`):** `vitest`'s `expect`, its matchers, `assert`, and `vi` carry no `@throws`, so they throw `unknown`—including when re-exported through `@effect/vitest`. In effect code, a direct `expect(n).toBe(1)` reports `EK0403`; wrap with `try Effect.try(() => expect(n).toBe(1))` (failing the Effect with `UnknownError` on failure), or prefer Effect's native testing utilities (`it.effect`, `layer`, `TestClock`).

### Retirement of legacy `trusted(f, [])` (`EK0407`)

The legacy `trusted(f, [])` runtime wrapper is retired and reports `EK0407`. Rewrite each private direct synchronous call in an explicit Effect body to the identity-mapped bridge captured at the original declaration:

```ts
Effect.orDie(Effect.try({ try: () => f(x), catch: (e) => e }))
```

Use the inline `catch` mapper (which provably cannot throw) rather than an unannotated imported `identity` (which may throw `unknown` and cannot satisfy the `never` contract), leaving existing imports untouched. A reviewed TypeScript helper annotated with `@throws {never}` is an alternative replacement. Calls with listed failure classes are outside this retirement.

## Prior art

- Swift: `throws` in the type, `try` at each call, `rethrows`.
- Koka: the inferred `exn` effect.
- Java's checked exceptions (declared manually).
- TypeScript's `throws` type proposals.
