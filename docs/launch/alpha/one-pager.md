# Vibe: TypeScript for agents

Every number is from the repository: [where the numbers come from](README.md#where-the-numbers-come-from).

## Problem

Teams build agents in TypeScript, and coding agents now write some of that code. An agent's program calls models, tools and people. Those calls fail, run for hours and change things that can't be undone.

TypeScript's compiler checks little of that. It doesn't infer the exceptions a function throws into the function's type, so a caller finds them at run time. Nothing owns a `Promise`, so nothing cancels it. A crash loses a run that waited six hours for an approval. Teams fill the gap with a workflow engine, an error library, a secrets proxy and an eval harness, each with its own conventions. A coding agent can't check a convention, and nothing tells it when it breaks one.

## Product

Vibe is a language that compiles to JavaScript with TypeScript declarations. A `.vibe` file is TypeScript with a few more declarations, and it imports and is imported by ordinary `.ts` files. Teams keep their packages, types, editor and build.

What the language adds:

- **Durable workflows.** `task` and `workflow` declarations. A run waits for a timer, a signal or a person. On the SQLite-backed engine (`Experimental.Durable.layerSql` over a SQLite file), a run that crashes resumes where it stopped, and a step whose result was recorded isn't run again. A step that stopped before its result was recorded runs again, so a deploy sends an idempotency key. The in-memory engine is for tests and demos: its runs end with the process. The compiler rejects a workflow that can't replay.
- **Typed errors.** The compiler infers the expected failures a function can raise and puts them in its type. An exception thrown inside imported TypeScript is not one until the call is wrapped.
- **Structured concurrency.** Parallel work that is cancelled with its parent.
- **Capabilities and secrets.** A step declares what it may touch, and holds a placeholder for a secret, never the value.
- **Evals as a file kind.** `vibe eval` scores `*.eval.vibe` files against a committed baseline and gates CI.
- **A skill for coding agents.** The package teaches an agent the whole language in 4,713 tokens.

The compiler is a fork of the TypeScript 7 compiler. The runtime is Effect, an existing open-source TypeScript library, so Vibe uses Effect's fiber scheduler instead of writing its own. Durable runs execute on Vibe's own journaled engine, `Experimental.Durable`, which implements Effect's `WorkflowEngine` interface.

## Proof

| What | Number |
| --- | --- |
| Acceptance cases in the compiler suite | 4,220 |
| Of those, programs the compiler must reject | 1,716 |
| Fuzz targets | 921 |
| Design proposals (VIPs) in the repository | 74 |
| Guide pages | 151 |
| Guide code samples the snippet check compiles | 886 of 974, on 139 pages; the other 88 are fragments, and none fail |
| Tokens an agent loads to learn the language | 4,713 |
| Tokens across 30 reference tasks: Effect TypeScript, Vibe, Vibe machine syntax | 6,183, 4,688, 4,019 |

Vibe's source is 24% smaller in tokens than the same 30 programs in Effect TypeScript, and the machine syntax is 35% smaller. That is source size, not model performance: in 22 live tasks with one mid-size model, both Vibe syntaxes passed 22 of 22 within two turns, and on the first turn Vibe passed 20 and the machine syntax 18, against 22 for Effect TypeScript. Against a wider corpus of 47 short cheat-sheet pairs, Vibe is 6.7% smaller and is longer in 20 pairs.

[Why we trust Vibe works](https://vibelang.sh/trust) lists the evidence.

## What ships in the alpha

- The Vibe alpha on npm as `vibelang`: compiler, language server, formatter, runtime, Vite plugin and project starter.
- The core language, supported.
- Durable workflows, capabilities, secrets, evals and the agent standard library, experimental behind an opt-in.
- The site at vibelang.sh: guides, specification, playground and the trust page.
- Editor support for VS Code, Cursor, Zed and Neovim.

It is an alpha. It is not ready for production, and the language will change in breaking ways. The registry rehearsal installs a fresh starter with npm, Bun and pnpm on Linux x64 only. A second rehearsal installs it from packed tarballs on Linux x64, macOS arm64 and Windows x64. The Linux arm64, macOS x64 and Windows arm64 binaries are built and published without a rehearsal.

## What comes next

The path from alpha to beta has no dates: the alpha works, behavior settles, a person reads every line, then beta. The alpha leaves this work open:

1. Durable workflows, capabilities, secrets and evals are experimental. Each has to become supported.
2. The core language still changes in breaking ways. It has to settle.
3. The release rehearsal tests the starter on Linux x64 only. macOS, Windows and Linux arm64 need the same test.
4. Vibe has no production users yet. Teams that run agents today can [book a 30-minute call](https://intake.vibelang.sh/book) about a pilot.
