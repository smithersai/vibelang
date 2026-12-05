# Vibe: Vibe your own language on TypeScript

Every number is from the repository. [Where the numbers come from](README.md#where-the-numbers-come-from) gives the file and the command for each one.

## Problem

Every serious engineering team invents shared domain vocabulary — entities, lifecycles, policies, ledgers, workflows — and traps it in prose guidelines, helper libraries, and code-review checklists. Meanwhile, coding agents now write a growing share of that code, and every fresh agent session starts cold.

TypeScript's compiler leaves both domain invariants and operational invariants unchecked. It doesn't infer the exceptions a function throws into the function's type, so a caller finds them at run time. Nothing owns a `Promise`, so nothing cancels it. A crash loses a run that waited six hours for an approval. Traditionally, building a domain-specific language to enforce those rules meant abandoning TypeScript's editors, bundlers, linters, formatters, and npm packages.

## Product

Vibe lets you vibe your own language on TypeScript, so domain code reads like a concise spec, runs on Effect, and keeps the TypeScript ecosystem.

The architecture is four layers: **TypeScript -> Effect -> Vibe -> Your Lang**.

- **Built-in base language (`.vibe`).** Solves universal reliability concerns once in TypeScript syntax:
  - **Domain types and errors.** `brand` declarations (nominal, refined, composed, and global) with `is` narrowing, plus `error` and `throw` where the compiler infers the expected failures a function can raise and puts them in its type. An exception thrown inside imported TypeScript is not one until the call is wrapped.
  - **Durable workflows.** `task` and `workflow` declarations that wait for a timer, a signal or a person. On the SQLite-backed engine (`Experimental.Durable.layerSql` over a SQLite file), a run that crashes resumes where it stopped, and a step whose result was recorded isn't run again. A step that stopped before its result was recorded runs again, so a deploy sends an idempotency key. The in-memory engine is for tests and demos: its runs end with the process. The compiler rejects a workflow that can't replay.
  - **Structured concurrency.** Parallel work that is cancelled with its parent.
  - **Capabilities, secrets, and evals.** A step declares what it may touch, holds a placeholder for a secret instead of the value, and `vibe eval` scores `*.eval.vibe` files against a committed baseline.
  - **A skill for coding agents.** The package teaches an agent the whole base language in 5,187 tokens.
- **Custom domain languages on top.** Teams layer domain dialects on `.vibe` — via line-for-line lowering modules (as in `onto` for `.onto` domain ontologies and `fucorytweetlang` for `.tweet` workflows, with native `tsconfig.json` registration proposed in VIP-84) or by extending the Apache-2.0 TypeScript 7 Go compiler — while inheriting Effect's fiber runtime, `.d.vibe.ts` declarations, source maps, LSP, and bundlers.

The compiler is a fork of the TypeScript 7 compiler. The runtime is Effect, an existing open-source TypeScript library, so Vibe uses Effect's fiber scheduler instead of writing its own. Durable runs execute on Vibe's own journaled engine, `Experimental.Durable`, which implements Effect's `WorkflowEngine` interface.

## Proof

| What | Number |
| --- | --- |
| Acceptance cases in the compiler suite | 4,253 |
| Of those, programs the compiler must reject | 1,768 |
| Fuzz targets | 954 |
| Design proposals (VIPs) in the repository | 76 |
| Guide code samples the snippet check compiles | 886 of 974, on 139 pages; the other 88 are fragments, and none fail |
| Tokens an agent loads to learn the language | 5,187 |
| Token saving against Effect TypeScript across 47 cheat-sheet pairs | 6.7% |

The saving is source size, not model performance: across the 47 short pairs of the cheat sheet, Vibe's source is 6.7% smaller in tokens than the Effect TypeScript it replaces, and it is longer in 20 pairs. The counts are sizes too: they say how many cases and targets exist, and the trust page says what each one proves.

[Why we trust Vibe works](https://vibelang.sh/trust) lists the evidence.

## What ships in the alpha

- The Vibe alpha on npm as `vibelang`: compiler, language server, formatter, runtime, Vite plugin and project starter.
- The base `.vibe` language (including `brand`, `schema data`, tagged `catch`, `api`, `defer`, `sql`, FFI, and human/machine syntax mode), plus open VIP-84 for project file types.
- Durable workflows, capabilities, secrets, evals and the agent standard library, experimental behind an opt-in.
- The site at vibelang.sh: guides (including [Vibe a Lang](https://vibelang.sh/vibelang-features/vibe-a-lang)), specification, playground and the trust page.
- Editor support for VS Code, Cursor, Zed and Neovim.

It is an alpha. It is not ready for production, and the language will change in breaking ways. The registry rehearsal installs a fresh starter with npm, Bun and pnpm on Linux x64 only. A second rehearsal installs it from packed tarballs on Linux x64, macOS arm64 and Windows x64. The Linux arm64, macOS x64 and Windows arm64 binaries are built and published without a rehearsal.

## What comes next

The path from alpha to beta has no dates: the alpha works, behavior settles, a person reads every line, then beta. The alpha leaves this work open:

1. Finalize and implement VIP-84 (project file types) so custom domain languages register directly in `tsconfig.json` with native LSP and bundler support.
2. Durable workflows, capabilities, secrets and evals are experimental. Each has to become supported.
3. The core language still changes in breaking ways. It has to settle, and the release rehearsal needs full coverage across all six target platforms.
4. Teams designing a domain language or running agent workflows can [book a 30-minute call](https://intake.vibelang.sh/book) about a pilot.
