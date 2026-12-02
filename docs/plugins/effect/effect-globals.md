# Effect globals in scope

- **Plugin:** `effect`
- **Feature:** Effect globals in scope
- **Lowered via:** contentMapper prelude
- **Status:** Active
- **Origin:** migrated from VIP-6

## Specification

```ts
effect function load(q) {
  const r = try tryPromise((signal) => queryDb(q, { signal }))   // Effect.tryPromise
  const n = try sync(() => Date.now())                           // Effect.sync
  try retry(tryPromise(() => queryDb(q)), policy)
  try sleep("1 second")
  const d = try Effect.try(() => JSON.parse(s))                  // `try` is a reserved word, so it stays Effect.try
}
```

- Every export of Effect's `Effect` module is available as a global binding in `.vibe` files via the `contentMapper` prelude (`retry`, `sleep`, `log`, `all`, `race`, `tryPromise`, `sync`, `callback`, `map`, etc.). A local declaration or explicit import shadows any global, as with any other global.
- Globals can be turned off in `tsconfig.json` (see [Effect modules in scope](effect-modules-in-scope.md) and [config files](../tooling/config-files.md)).
- **Clash exclusion rule:** An `Effect` export that clashes with any of the following is not exposed as a bare global and must be accessed as `Effect.<name>` instead:
  - a JavaScript/TypeScript reserved word (`try`, `catch`, `void`, `let`);
  - a JavaScript global (`undefined`);
  - a VibeLang keyword.
- **Keyword-removed globals (Effect 4.1.1):** Six `Effect` exports are removed from the global prelude because VibeLang plugins reserve those keywords: `match` and `when` ([`match`](../match/match.md)), `service` ([`service` declarations](../service/service-declarations.md)), `provide` ([`provide`](../service/provide.md)), and `uninterruptible` and `interruptible` ([interruption blocks](interruption-blocks.md)). Access them as `Effect.match`, `Effect.provide`, and so on; the bare identifier resolves only to a local declaration or import, and otherwise reports TypeScript's `TS2304` (`TS2552` when TypeScript suggests a near name). `fork`, `join` ([`fork` and `join`](fork.md)), and `spawn` ([tasks and workflows](../durable/tasks-and-workflows.md)) remove nothing because Effect 4.1.1 exports none of them. See [Effect's functions are globals](../../design/src/005-services.md#effects-functions-are-globals).
- **No dedicated wrapper syntax:** VibeLang introduces no special language syntax for wrapping TypeScript into Effects. Code uses Effect's own functions (`tryPromise`, `sync`, `callback`, `Effect.try`), and their callbacks capture locals just as in Effect TypeScript. (The example calls `queryDb` imported from a `.ts` module because [the platform standard library](platform-stdlib.md) forbids host globals such as `fetch` in `.vibe` files.)
- [Effect modules in scope](effect-modules-in-scope.md) specifies which Effect namespace modules are in scope without imports, together with their configuration and precedence rules.

## Prior art

Rust's prelude, Elixir's `Kernel`, Kotlin's top-level `launch` and `delay`, Python's builtins.
