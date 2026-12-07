# Welcome to Vibe

Vibe (published on npm as `vibelang`, like Go and Golang) lets you vibe your own language on TypeScript, so domain code reads like a spec, runs on [Effect](https://effect.website), and keeps the TypeScript ecosystem.

Vibe ships with `.vibe` as its built-in base language: typed errors, services, `brand` types, structured concurrency, and experimental durable workflows in TypeScript syntax. It compiles to JavaScript with TypeScript declarations, so `.ts` files, npm packages, and your editor stay one import away. Use `.vibe` directly for Effect code, or target it from your own domain language ([Vibe a Lang](vibelang-features/vibe-a-lang.md)). You can start without knowing Effect.

Here is one program twice: a typed error, a service, a fallback and the layer that provides the service. First in Effect TypeScript, then in Vibe.

```ts effect
import { Console, Context, Data, Effect, Layer } from "effect"

interface User { id: string; name: string }

class UserNotFound extends Data.TaggedError("UserNotFound")<{ readonly id: string }> {}

class Users extends Context.Service<Users, {
  find(id: string): Effect.Effect<User, UserNotFound>
}>()("app/Users") {}

const greet = (id: string) => Effect.gen(function* () {
  const users = yield* Users
  const user = yield* users.find(id).pipe(Effect.orElseSucceed(() => ({ name: "guest" })))
  return `Hello, ${user.name}`
})

const UsersLive = Layer.succeed(Users, {
  find: (id: string) => Effect.succeed({ id, name: "Ada" })
})

const main = Effect.gen(function* () {
  yield* Console.log(yield* greet("ada"))
}).pipe(Effect.provide(UsersLive))

await Effect.runPromise(main)
// Output: Hello, Ada
```

```vibe
import * as NodeRuntime from "@effect/platform-node/NodeRuntime"

interface User { id: string; name: string }

error UserNotFound { id: string }

service Users {
  static readonly key = "app/Users"
  find(id: string): User!UserNotFound
}

effect function greet(id: string) {
  const users = try Users
  const user = users.find(id) catch () => ({ name: "guest" })
  return `Hello, ${user.name}`
}

const UsersLive = Layer.succeed(Users, {
  find: effect (id: string) => ({ id, name: "Ada" })
})

effect function main() {
  provide UsersLive {
    try Console.log(try greet("ada"))
  }
}

NodeRuntime.runMain(main())
// Output: Hello, Ada
```

Both programs print `Hello, Ada`, and both run on Effect.

- `error` declares the tagged error class.
- `service` declares the capability (`Users`) that callers can ask for without threading an implementation through every parameter list.
- `effect function` returns an Effect without running it.
- `try` runs an Effect inside another Effect; `catch` handles its declared failure.
- `provide` supplies the layer so `main()` needs nothing left to run.
- `NodeRuntime.runMain(main())` starts execution once, at the edge of the program.

The compiler infers `greet` as `string!!Users`, short for `Effect<string, never, Users>`: it returns a `string`, cannot fail with an expected error (the `catch` handled `UserNotFound`), and requires `Users`. TypeScript code importing `greet` sees that exact Effect type.

![Every Effect carries three compile-time channels: Success (A), Expected Errors (E), and Required Services (R)](/diagrams/effect-three-channels.svg)

> **Alpha notice.** VibeLang is v0. The language will change in major, breaking ways, and it is not ready for production use.

## Why a language

A TypeScript signature names what a function returns. It says nothing about what can fail or what services it needs. Effect puts all three into one compiler-checked type, `Effect<Success, Error, Requirements>`, and builds retries, timeouts, structured concurrency, resource cleanup, and tracing around it.

Because Effect is a library, it constructs those ideas out of TypeScript's existing syntax: generators and `yield*` to sequence steps, `pipe` to compose operators, and class declarations for errors and services.

VibeLang gives each core Effect construct its own statement syntax and compiles directly to the Effect program you would write by hand. [Why VibeLang?](getting-started/002-why-effect.md) makes the full case, including Effect's own argument against a language.

## Language syntax without losing shared tooling

Custom languages usually force a tradeoff between syntax and host tooling. VibeLang keeps TypeScript's editors, linters, formatters, bundlers, debuggers, and package consumers working:

- **One TypeScript 7 compiler for `.vibe` and `.ts`:** VibeLang forks the TypeScript 7 compiler so `.vibe` and `.ts` files typecheck in a single program. It emits ordinary Effect JavaScript, standard v3 [source maps](setup/source-maps.md), and `.d.vibe.ts` declarations, so stock `tsc`, `vue-tsc`, TypeDoc, and published npm packages consume VibeLang modules as ordinary Effect functions.
- **Shared editors:** The same compiler runs as a native language server for [VS Code and Cursor](setup/vscode.md), [Neovim](setup/neovim.md), [Zed](setup/zed.md), and [other LSP editors](setup/other-editors.md), with hover, completions, diagnostics, formatting, and go-to-definition across `.vibe` and `.ts`.
- **Shared linters, formatters, and static analysis:** First-party adapters and TypeScript projection connect `.vibe` files to [ESLint, Oxlint, Knip, and ast-grep](setup/developer-tools.md). One shared formatter backs `vibelang format`, [dprint](setup/formatting.md), Prettier (`vibelang/prettier`), and editor formatting using your repository's existing style config.
- **Shared bundlers, frameworks, runtimes, and tests:** `vibelang-vite` integrates [Vite and Vitest](setup/vite.md) (HMR, React, Vue, Svelte, and coverage); `vibelang-unplugin` integrates webpack, Rspack, Rollup, Rolldown, esbuild, and `Bun.build`; `vibelang/metro` and `vibelang/babel` support React Native and the React Compiler; and `vibelang/register` and `vibelang/bun` run source directly in Node and Bun with `.vibe` stack traces and debugger breakpoints.

Adopt VibeLang file by file without replacing your TypeScript stack ([Set up VibeLang](setup.md)).

## Humans and coding agents

Across 30 verified Effect 4 programs and 342 live cached-skill agent trials (no fine-tuning), TypeScript-shaped `.vibe` outperformed both Effect 4 TypeScript verbosity and unfamiliar "agent-only" syntaxes:

- **For humans:** Idiomatic `.vibe` uses **24.2% fewer tokens** (`4,688` vs `6,183` `o200k_base` tokens) and **27.5% fewer characters** across 30 complete Effect 4 programs, replacing generator and class boilerplate with flat statements while keeping expected errors and services visible in signatures.
- **For coding agents:** Indentation-delimited and Lisp/S-expression syntaxes shrank static code tokens further, but increased hidden thinking tokens by up to **+412.5%** (`2.6×` total cost, `2.5×` slower) and dropped small-model pass@1 from **90.9%** to **40.9%**. VibeLang preserves pretrained TypeScript intuition, reaches **100% pass@2** on frontier models with a cached `4,713`-token skill file, checks edits **~6× faster** than `tsc --strict` (`108 to 135 ms` vs `693 to 800 ms`), and rejects 18 of 30 realistic Effect failure modes at compile time.

See [Benchmarks: humans and agents](vibelang-features/benchmarks.md) for the full tables, [Human and machine syntax mode](vibelang-features/machine-mode.md) for lossless two-way conversion (`vibe convert --to=machine|human`), and [Coding agents](setup/coding-agents.md) to configure `vibelang agents init`.

## Vibe a Lang: vibe your own language

Because VibeLang keeps TypeScript's shared tooling intact, `.vibe` serves as the base layer for custom domain languages (`TypeScript -> Effect -> Vibe -> Your Lang`). Build a dialect with VIP-83 `brand` declarations, line-for-line `.vibe` lowering (as in `onto` and `fucorytweetlang`, with native registration proposed in [VIP-84](https://vibelang.sh/vips/0084-project-file-types)), or by extending the Apache-2.0 compiler directly so both humans and agents get ~120 ms compile-time checks instead of prose checklists.

- [Vibe a Lang: Vibe Your Own Language](vibelang-features/vibe-a-lang.md): thesis, dialects, design rules, and compiler extension points.
- [VibeLang for your team](business.md): scoping a custom domain language or pilot with the VibeLang team.

## TypeScript stays one step away

![VibeLang compiles .vibe and .ts together into ordinary Effect JavaScript and .d.vibe.ts declarations](/diagrams/vibe-ts-interop.svg)

Interop rests on two facts:

1. **The output is ordinary Effect code.** The compiler checks `.vibe` and `.ts` files in one program and emits JavaScript plus a `.d.vibe.ts` declaration beside each `.vibe` file. Any TypeScript caller imports a VibeLang function as an ordinary Effect function ([VibeLang for Effect users](vibelang-features/114-vibelang-for-effect-users.md)).
2. **A `.ts` file can sit beside any `.vibe` file.** Plain and `async` functions keep TypeScript semantics. Code that needs a Node or browser global, or that throws JavaScript exceptions, stays in `.ts` and crosses into Effect code through Effect's own adapters: `Effect.try` for synchronous throws, `tryPromise` for Promises, and `callback` for callback APIs.

Based on [Effect's Creating Effects](https://effect.website/docs/v4/getting-started/creating-effects#trypromise), this adapter wraps an `async` function from a `.ts` file:

```ts
// TypeScript (.ts)
// todos.ts
export async function fetchTodo(id: number, signal: AbortSignal): Promise<string> {
  const response = await fetch("https://jsonplaceholder.typicode.com/todos/" + id, { signal })
  if (!response.ok) throw new Error("Todo request failed: " + response.status)
  return response.text()
}
```

```vibe
// load-todo.vibe
import { fetchTodo } from "./todos.ts"

error TodoFailed { cause: unknown }

effect function getTodo(id: number) {
  return try tryPromise({ try: (signal) => fetchTodo(id, signal), catch: (cause) => new TodoFailed({ cause }) })
}
// (id: number) => string!TodoFailed

effect function todoOrFallback(id: number) {
  return retry(getTodo(id), Schedule.recurs(2)) catch () => "Todo unavailable"
}
```

`tryPromise` forwards Effect's cancellation `AbortSignal` into `fetchTodo`, and `retry` wraps the cold Effect returned by `getTodo(id)`.

## Effect's features, in VibeLang syntax

Effect's functions and modules are in scope without imports. Common constructs have dedicated syntax; everything else keeps its Effect library API:

| Feature | VibeLang |
| --- | --- |
| Effect types | `User!NotFound!Users` (returns `User`, fails with `NotFound`, needs `Users`) |
| Effect functions | `effect function load(id) { const user = try find(id); ... }` |
| Typed errors | `error NotFound { id: string }`, `throw new NotFound({ id })`, `x catch () => fallback` |
| Dependency injection | `service Users { ... }`, `provide UsersLive { ... }` |
| Structured concurrency | `fork work()`, `join f`, `try.all [a(), b()]`, `for concurrent(8) (const id of ids) { ... }` |
| Retries and timeouts | `try (work() \|> retry(%, policy) \|> timeout(%, "1 second"))` |
| Resource safety | `try scoped(effect { const conn = try acquireRelease(connect(), close); ... })`, `try ensuring(work, cleanup)` |
| Tracing | `try withSpan(effect { ... }, "checkout")` |
| Streams | `effect function* rows() { yield row }`, `for try (const row of rows()) { ... }` |
| Schema validation | `schema User { id: string; role: "admin" \| "member" }` |
| Pattern matching | `match (e) { when NotFound: ...; }` |

The [cheat sheet](vibelang-features/115-cheat-sheet.md) puts every VibeLang form beside the Effect code it replaces.

## Try it

You need Node `22.22.3` (`22.x`) or Node `24.11.1` or later. Bun is optional. If you use it, install Bun 1.4.2 or later. See how to [run sources with Bun](setup/vibelang-cli.md#run-sources-with-bun).

```sh
npm create vibelang@latest my-app
cd my-app
npm run start
```

With Bun:

```sh
bun create vibelang@latest my-app
cd my-app
bun run start
```

Open the folder in VS Code or Cursor and install the bundled editor extension:

```sh
code --install-extension node_modules/vibelang/editor/vibelang.vsix
```

[Getting Started](013-getting-started.md) walks through the starter project. [Installation](getting-started/004-installation.md) covers platforms, editors, and existing projects.

## Where to go next

- **New to Effect:** start the Learning Path with [The Effect Type](getting-started/003-the-effect-type.md), then [Creating Effects](getting-started/005-creating-effects.md) and [Two Types of Errors](error-management/006-two-error-types.md).
- **Coming from Effect:** skim the [cheat sheet](vibelang-features/115-cheat-sheet.md) and read [VibeLang for Effect users](vibelang-features/114-vibelang-for-effect-users.md).
- **Modeling a business domain:** [one use case](getting-started/002-why-effect.md#use-case-a-domain-model-that-typescript-imports) declares an order's states with `schema`, `data` and `match`, and a TypeScript file imports the compiled model.
- **Real production code:** [A real provider, before and after](getting-started/real-provider-before-after.md) compares one Alchemy resource provider in both languages.
- **Full language rules:** the [specification](../../design/src/000-intro.md) defines every rule formally.
