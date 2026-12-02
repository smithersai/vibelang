# Special syntax for Effect resources (`using` / `scoped`)

- **Plugin:** `archived`
- **Feature:** Special syntax for Effect resources (`using` / `scoped`)
- **Lowered via:** N/A (denied)
- **Status:** Archived (Denied)
- **Origin:** migrated from VIP-8

## Outcome

VibeLang has no special syntax for Effect resources. `using` retains TypeScript's exact meaning (`Symbol.dispose` at block exit), and Effect resources use Effect's own `scoped` (available as an [Effect global](../effect/effect-globals.md)).

```ts
effect function load(p, q) {
  using f = openFile(p)            // TypeScript's using: f[Symbol.dispose]() at the end of the block
  return try scoped(effect {       // Effect resources: Effect's own scoped
    const db = try openDb()
    return try db.query(q)
  })
}

// Effect TS counterpart
const load = (p, q) => Effect.gen(function* () {
  using f = openFile(p)            // TypeScript's using, unchanged
  return yield* Effect.scoped(Effect.gen(function* () {
    const db = yield* openDb()
    return yield* db.query(q)
  }))
})
```

Using TypeScript's `using` inside effect code emits teaching warning `EK0801` (because a failure or interruption can abandon the generator before JavaScript disposal runs; use `acquireDisposable` inside `scoped` instead). That warning is owned by [compiler and tooling](../tooling/compiler-and-tooling.md); this archived proposal adds no language rule.

## What Was Proposed

- **Option A (adopted via denial):** No special syntax; `using` stays TypeScript, Effect resources use `scoped(effect { … })`.
- **Option B (`try` in initializer):** `using db = try openDb()` lowering to `Effect.scoped` around the enclosing block plus `yield* openDb()`, and `using f = openFile(p)` lowering to `Effect.acquireDisposable`.
- **Option C (type-directed `using`):** Using the initializer's static type to distinguish an Effect resource from a JS `Disposable`.
- **A `scoped` keyword:** `try scoped { … }` as sugar for `scoped(effect { … })`. Rejected because `scoped(x)` becomes ambiguous between a function call and keyword syntax, and removing the `scoped` global would break `pipe(program, scoped)`.

## Why It Was Denied

Effect has no block-scoped resource lifetime: a resource lives until its enclosing `Effect.scoped`. Mapping block-scoped `using` onto Effect required type-directed initializer classification, rules deciding which block owns a scope, custom interruption masking, and double-release guards across layers—accumulating ~35 design findings across 10 review rounds:

| Problem encountered | Nature |
| --- | --- |
| Distinguishing an Effect resource from a `Disposable` required type-directed lowering | Architecture conflict |
| Custom interruption masks required repeated rewrites before falling back to `acquireRelease` | Architecture conflict |
| Double release between acquisition finalizer and `using` disposal | Local edge case |
| Determining which enclosing block owns a resource scope | Architecture conflict |
| Interactions with `using` inside layer setup | Local edge case |

## Standard Effect Scope APIs (Effect 4.1.1)

Effect's own scope functions handle resource management directly without dedicated syntax:

```ts
scoped(self: Effect<A, E, R>): Effect<A, E, Exclude<R, Scope>>   // fresh Scope, closed when self ends
scopedWith((scope: Scope) => Effect<A, E, R>): Effect<A, E, R>   // same, with Scope passed as a value
scope: Effect<Scope, never, Scope>
acquireRelease(acquire, (a, exit) => release, { interruptible?: boolean })
acquireDisposable(acquire)
addFinalizer((exit) => cleanup)
```
