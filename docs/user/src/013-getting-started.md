# Getting Started

Vibe lets you vibe your own language on TypeScript, starting with `.vibe` as its built-in Effect language. Create a project, run it and test it, then see how the pieces fit together. ([Vibe a Lang](vibelang-features/vibe-a-lang.md) explains the domain-language vision and [Welcome](001-onboarding.md) explains `.vibe`; this page gets code running on your machine.)

## 1. Create and run the starter

You need Node 22.24.0 (22.x), Node 24.24.0 (24.x) or Node 26.15.1 or later. Bun is optional. If you use it, install Bun 1.4.2 or later. See how to [run sources with Bun](https://github.com/smithersai/vibelang/blob/v0.0.16/docs/user/src/setup/vibelang-cli.md#run-sources-with-bun).

```sh
npm create vibelang@latest my-app
cd my-app
npm run start
npm run test
```

With Bun as the package manager:

```sh
bun create vibelang@latest my-app
cd my-app
bun run start
bun run test
```

The starter prints:

```out
Hello, VibeLang!
Recovered from EmptyName
```

### What ran

Open the scaffolded files to see the three pieces of a VibeLang app:

| File | Role |
| --- | --- |
| `src/greeting.vibe` | Declares `error EmptyName` and `effect function greeting(name)` that throws it on empty input. |
| `src/main.vibe` | Declares a `Greeter` service, wires it with `Layer.succeed`, reads it via `try Greeter`, recovers from `EmptyName` with `catch effect`, and calls `NodeRuntime.runMain(main())` at module top level. |
| `src/greeting.test.vibe` | Tests both success and failure paths with `it.effect` from `@effect/vitest`. Vitest compiles `.test.vibe` on the fly through `vibelang-vite`. |

Run `npm run dev` (or `bun run dev`) during development: it starts `vibelang --watch`, waits for the first build, and restarts Node whenever output changes. Press Ctrl+C to stop both.

A build writes JavaScript to `dist/` and declaration pairs (`greeting.d.vibe.ts`, forwarding `greeting.d.ts`, and `.vibelang-sidecar-*.owner` receipts) into `.vibe/declarations/`. Both directories are gitignored so `src/` stays clean.

## 2. Your first program in one file

Everything in the starter fits in 17 lines. Notice there are no imports for `Console`, `Effect`, or `try`/`catch`:

```vibe
import * as NodeRuntime from "@effect/platform-node/NodeRuntime"

error EmptyName

effect function greeting(name: string) {
  if (name.length === 0) throw new EmptyName()
  return `Hello, ${name}!`
}

effect function main() {
  try Console.log(try greeting("VibeLang"))
  const recovered = greeting("") catch (error) => `Recovered from ${error._tag}`
  try Console.log(recovered)
}

NodeRuntime.runMain(main())
// Output: Hello, VibeLang!
// Output: Recovered from EmptyName
```

> **Watch the compiler work for you.**
> The compiler infers `greeting` as `string!EmptyName` (`Effect<string, EmptyName, never>`).
>
> - If a caller runs `try greeting(s)` with no return annotation, `EmptyName` automatically flows into the caller's own error channel.
> - If a caller promises no failures (`effect function caller(): string!! { return try greeting("") }`), leaving that failure unhandled is a compile error: catch `EmptyName` or add it to the signature.

To understand the contract in depth, read [The Effect Type](getting-started/003-the-effect-type.md), [Creating Effects](getting-started/005-creating-effects.md), and [Running Effects](getting-started/009-running-effects.md).

## 3. Set up your editor

The VS Code / Cursor extension ships inside the `vibelang` package:

```sh
code --install-extension node_modules/vibelang/editor/vibelang.vsix
```

For Neovim, Zed, platform prerequisites, or adding VibeLang to an existing codebase, see [Installation](getting-started/004-installation.md).

## 4. Debug with source maps and spans

Run emitted JavaScript with `node --enable-source-maps` so stack traces point back to `.vibe` lines. Source maps do not record async caller chains and VibeLang adds no hidden spans; attach a named span where it helps with `try withSpan(effect { ... }, "load")`. See [Debug stack traces](getting-started/012-devtools.md#debug-stack-traces).

## 5. Pick your next guide

These guides target **Effect 4.1.1**. On [effect.website](https://effect.website/docs/v4/api), select version 4, because Effect 3 APIs differ.

| Goal | Start here |
| --- | --- |
| Learn the core model step by step | [The Effect Type](getting-started/003-the-effect-type.md) |
| Handle typed failures, retries, timeouts | [Two Types of Errors](error-management/006-two-error-types.md) · [Expected Errors](error-management/014-expected-errors.md) |
| Run work concurrently & safely cancel | [Basic Concurrency](concurrency/007-basic-concurrency.md) |
| Wire dependencies with services & layers | [Managing Services](requirements-management/025-services.md) |
| Guarantee resource cleanup | [Resource Management](resource-management/029-introduction.md) |
| Validate external JSON & inputs | [Schema Introduction](schema/085-introduction.md) |
| Logs, metrics, and tracing | [Logging](observability/031-logging.md) |
| Process pull-based streams | [Streams Introduction](stream/053-introduction.md) |
| Every VibeLang form vs. Effect TypeScript | [Cheat sheet](vibelang-features/115-cheat-sheet.md) |

## Using coding agents

The `vibelang` package ships an agent skill at `node_modules/vibelang/skills/vibelang/SKILL.md`. Run `npx vibelang agents init` to install it along with language-server hooks ([Coding agents](setup/coding-agents.md)). Point your agent at the relevant guide plus your `error` and `service` declarations, then verify with `vibelang` and tests.

[Upstream Effect page](https://effect.website/docs/v4/getting-started)
