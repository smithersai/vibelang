# VibeLang examples

The [default TypeScript example](../packages/create-vibelang/template/src/index.ts) is the source installed by the project starter. The [new project guide](../docs/user/src/setup/new-project.md) shows how to install, check and run it. Each optional plugin maintains its own examples, linked from the [plugin guide](../docs/user/src/setup/language-plugins.md).

## Smithers workflows

The [current task example](../docs/user/src/setup/language-plugins.md#run-a-smithers-workflow) runs on the Smithers memory engine. The [History workflow](https://github.com/smithersai/vibelang-smithers/blob/main/examples/history.vibe) calls a Smithers agent five times. The [plugin tests](https://github.com/smithersai/vibelang-smithers/blob/main/test/integration.test.mjs) run that example offline and exercise SQLite replay and human approval.

## 0.0.x examples

The projects below exercise the previous release. Use its [maintenance checkout](https://github.com/smithersai/vibelang/tree/maintenance/0.0.x/examples) to run the historical examples and their original tooling.

Each historical project has exact Effect 4.1.6 dependencies, `.vibe` sources in `src`,
a short README and a test that asserts its behavior. The Node examples emit
ESM to `dist`; the frontend examples build browser bundles with Vite.

Run every command from the example's own directory after `bun install`.

| Example | Shows | Run it |
| --- | --- | --- |
| [hello](hello/) | One function, one log, and a written application runner. | `bun run build`, `bun run start`, `bun run test` |
| [users](users/) | Service declarations, layer composition, typed failures, and test layers. | `bun run build`, `bun run start`, `bun run test` |
| [http-api](http-api/) | A schema-validated HTTP route, tagged `catch { when … }` mapping of conflict and schema errors, and socket-free route tests. | `bun run build`, `bun run start` (serves `PORT`, default 3000), `bun run test` |
| [file-tree](file-tree/) | A recursive function with a written contract, platform services, a producer, and concurrent reads. | `bun run build`, `bun run start`, `bun run test` |
| [resilience](resilience/) | Retry schedules, deadlines, races, block-owned fibers, and virtual-time tests. | `bun run build`, `bun run start`, `bun run test` |
| [approval](approval/) | A durable release workflow that parks on `Experimental.Human.confirm` waits and resumes on `Experimental.Human.answer`, in memory or over SQLite; its test kills the parked process and answers from new ones. | `bun run build`, `bun run start`, `bun run test` (after `build`) |
| [agent-workflow](agent-workflow/) | A durable workflow with three tasks, a retry, a durable timer and a signal wait, over SQLite; its test kills the process and resumes the run. | `bun run build`, `bun run start`, `bun run test` (after `build`) |
| [agent-loop](agent-loop/) | An agent that reviews a file: `Experimental.Agent.run` with read-only tools and memory, tested against a scripted in-process model. | `bun run build`, `bun run start`, `bun run test` |
| [pipeline](pipeline/) | A callback stream flowing through Stream operators and a `for try` consumer. | `bun run build`, `bun run start`, `bun run test` |
| [react-vite](react-vite/) | A React component that runs a VibeLang service lookup through a `ManagedRuntime` and renders its recovered error. | `bun run dev`, `bun run test` |
| [vue-vite](vue-vite/) | A Vue single-file component over a VibeLang layer whose setup holds the todo list. | `bun run dev`, `bun run test` |
| [svelte-vite](svelte-vite/) | A Svelte 5 `{#await}` block over quotes that `try.all` runs concurrently. | `bun run dev`, `bun run test` |
| [foldkit-app](foldkit-app/) | A Foldkit counter and todo list with one HTTP command, beside its Effect TypeScript original. | `bun run dev`, `bun run test` (both versions) |
| [alchemy-stack](alchemy-stack/) | An Alchemy stack with a Cloudflare Worker over an R2 bucket and a tagged `catch` for its errors, beside its Effect TypeScript original; tested without credentials. | `bun run test` (both versions) |
| [effect-ui-domains](effect-ui-domains/) | Full-stack `@effect/ui` domain search with a shared `HttpApi`, a `schema data` result model, `schema error`, `service` + `Layer.effect`, `Query.Service`, `@effect/ui-kit` components, and Effect TS parity + `Story`/`HtmlScene` tests. | `bun run dev`, `bun run test` |
| [effect-ui-uploads](effect-ui-uploads/) | Concurrent `@effect/ui` uploads with `Command.Service` (`mode: "switch"`) fiber interruption, exhaustive `match` views, a VIP-21 `effect function*` progress `Subscription`, and `@effect/ui-devtools`. | `bun run dev`, `bun run test` |
| [effect-ui-snake](effect-ui-snake/) | One `.vibe` Snake core mounting to both `@effect/ui/html` (Web) and `@effect/ui-opentui` (Terminal), with shared `Story` and `HtmlScene` tests. | `bun run dev` (browser), `bun run dev:tui` (terminal), `bun run test` |

Each Node application starts in `src/entry.vibe`, which calls `NodeRuntime.runMain` with its platform services. The exported functions in `src/main.vibe` stay unrun when imported by tests.
The Node examples' Vitest suites compile their `.vibe` sources through `vibelang-vite`, with source maps for assertion stacks.
In a frontend example, `bun run test` type-checks with `vibelang`, runs Vitest and makes the production build.
Run file-tree and agent-loop from their own directories so their bundled fixtures resolve.

Each example pins `vibelang`, `vibelang-runtime` and `vibelang-vite` at the version in `packages/compiler/package.json`, the release it ships with; no compiler source build or Go installation is needed once that version is on npm. Before then, check the examples against this checkout with the packed check below, which fails any example pinning another version.
The seven-day minimum release age exempts the exact dependencies those packages require, including the bundler source-map helpers `magic-string` and `@jridgewell/remapping`. Other dependencies retain the minimum age.

## Checking the examples from a checkout

Build the local compiler and runtime with `sh scripts/setup.sh` first.

- `node scripts/check-examples-packed.mjs` (`smthrs ci //:examples-packed`) packs this checkout the way a release does: the host's native compiler package, `vibelang`, `vibelang-runtime`, `vibelang-vite` and `create-vibelang`. It installs each example and both `create-vibelang` starters (with and without `--ui`) from those tarballs, checks that the installed compiler is the local build, then builds, tests and runs each one. Every example this table lists must have a directory and a `package.json`, and every example directory must be listed; otherwise its row fails by name. Every project needs a test script whose tests pass at least one test; a missing script, a suite that passes nothing, or one that reports a failed test fails the row, and approval must also pass `test/restart.mjs`. Node programs with an `expected-output.txt` must print it exactly; http-api is started with its own `bun run start` on a free `PORT` and sent requests there once it logs a complete listening line; other Node programs must run their `start` script successfully, and one without a `start` script fails; the seven frontend examples, named in the checker, must make a production build; a Node example whose tests run `vite build` must still pass its `start`. A Vitest file that fails to load fails the row even when every counted test passed. Only alchemy-stack is tests only. The starters are created through the packed `create-vibelang`'s npm bin, and must pin the versions the release tarballs ship before those pins are pointed at the tarballs. It prints one table row per project, writes each run's logs and `report.md` to its own directory under `.cache/check-examples-packed/` (printed at the start), and exits 1 on any failure. Pass project names to check a subset, `--binary <path>` to select the compiler, or `--tarballs dist-npm/tarballs` to check the release's own tarballs from `scripts/release/make-packages.mjs` instead of packing.
- `scripts/check-examples.sh` (`smthrs ci //:examples`) links the compiler package directory instead of packing it, and selects the compiler with `VIBELANG`/`VIBELANG_BINARY` (otherwise `vibelang` on PATH, then `typescript/built/local/tsc`). Each project gets one status line, execution has a 15-second bound, and diagnostics stay in `.cache/check-examples/`.
- `sh examples/frameworks-check.sh` checks the React, Vue and Svelte examples against their published pins.
