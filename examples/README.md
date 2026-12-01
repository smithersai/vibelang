# VibeLang examples

Each project has exact Effect 4.1.6 dependencies, `.vibe` sources in `src`,
and a short README. The Node examples emit ESM to `dist`; the frontend
examples build browser bundles with Vite.

| Example | Shows |
| --- | --- |
| [effect-ui-domains](effect-ui-domains/) | Full-stack `@effect/ui` domain search with shared `HttpApi`, `schema` models, `schema error`, `service` + `Layer.effect`, `Query.Service`, `@effect/ui-kit` components, and Effect TS parity + `Story`/`HtmlScene` tests. |
| [effect-ui-uploads](effect-ui-uploads/) | Concurrent `@effect/ui` uploads with `Command.Service` (`mode: "switch"`) fiber interruption, exhaustive `match` views, a VIP-21 `effect function*` progress `Subscription`, and `@effect/ui-devtools`. |
| [effect-ui-snake](effect-ui-snake/) | One `.vibe` Snake core mounting to both `@effect/ui/html` (Web) and `@effect/ui-opentui` (Terminal), with shared `Story` and `HtmlScene` tests. |
| [hello](hello/) | One function, one log, and a written application runner. |
| [users](users/) | Service declarations, layer composition, typed failures, and test layers. |
| [http-api](http-api/) | A schema-validated HTTP route, conflict errors, and socket-free route tests. |
| [file-tree](file-tree/) | A recursive function with a written contract, platform services, a producer, and concurrent reads. |
| [resilience](resilience/) | Retry schedules, deadlines, races, block-owned fibers, and virtual-time tests. |
| [approval](approval/) | A durable release workflow that parks on `Experimental.Human.confirm` waits and resumes on `Experimental.Human.answer`. |
| [agent-workflow](agent-workflow/) | A durable workflow with three tasks, a retry, a durable timer and a signal wait, over SQLite; its test kills the process inside the timer, on the signal wait and inside the irreversible task, and resumes the run each time. |
| [agent-loop](agent-loop/) | An agent that reviews a file: `Experimental.Agent.run` over `Experimental.Model`, with `Experimental.Tools.readOnly` and `Experimental.Memory.tools` joined by `Experimental.Tools.merge`, tested against a scripted in-process model. |
| [pipeline](pipeline/) | A callback stream flowing through Stream operators and a `for try` consumer. |
| [react-vite](react-vite/) | A React component that runs a VibeLang service lookup through a `ManagedRuntime` and renders its recovered error. |
| [vue-vite](vue-vite/) | A Vue single-file component over a VibeLang layer whose setup holds the todo list. |
| [svelte-vite](svelte-vite/) | A Svelte 5 `{#await}` block over quotes that `try.all` runs concurrently. |
| [foldkit-app](foldkit-app/) | A Foldkit counter and todo list with one HTTP command, beside its Effect TypeScript original. |
| [alchemy-stack](alchemy-stack/) | An Alchemy stack with a Cloudflare Worker over an R2 bucket, beside its Effect TypeScript original; tested without credentials. |

Each Node application starts in `src/entry.vibe`, which calls `NodeRuntime.runMain` with its platform services. The exported functions in `src/main.vibe` stay unrun when imported by tests.

Each example pins the published VibeLang packages; no compiler source build or Go installation is needed.
The seven-day minimum release age exempts the exact dependencies those packages require, including the bundler source-map helpers `magic-string` and `@jridgewell/remapping`. Other dependencies retain the minimum age.
In a Node example directory, run `bun install`,
`bun run build`, and `bun run start`. In a frontend example, run
`bun install`, `bun run dev`, or `bun run test` to check and build it.
In `effect-ui-snake`, run `bun run dev` for the browser or `bun run dev:tui` for the OpenTUI terminal host.
In foldkit-app or alchemy-stack, `bun run test` checks both versions with one suite.
The users, http-api, resilience, and agent-loop
projects also have `bun run test`; Vitest compiles their `.vibe` sources
through `vibelang-vite`, with source maps for assertion stacks.
In approval and agent-workflow, `bun run test` needs `bun run build` first: it starts
the built program as separate processes, kills them, and resumes the run.
Run file-tree from its own directory to find the bundled fixtures.

From the repository root, `scripts/check-examples.sh` stages disposable copies with this checkout's compiler, packed runtime and Vite plugin, installs dependencies, and checks every project. It compares the seven finite programs with their output fixtures. It runs the available source tests and frontend production builds, and compiles
http-api without starting its persistent server. Build the local compiler and runtime with
`sh scripts/setup.sh` before running this repository check. Set `VIBELANG=/path/to/vibelang` to
select a compiler; otherwise it uses `vibelang` on PATH, then `typescript/built/local/tsc`.
Each project gets one status line. A failure returns exit code 1 and leaves
diagnostics in `.cache/check-examples/`. Execution has a 15-second bound.
