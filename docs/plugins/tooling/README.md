# Tooling, Compiler Host, and Standard-Library Packs

This directory specifies VibeLang's compiler plugin architecture, configuration, declaration emit, runtime guarantees, type-aware lint integration, naming conventions, toolchain CLIs, testing/observability/orchestration standard-library packs, and open tooling RFPs.

VibeLang runs on composable pure-TypeScript language plugin packs and the `.lang` meta-DSL (`lang-kit`) wired into a minimal `tsgo` `contentMappers` patch (`directive`, `checkFile` + `queryType`, `transformEmit`). Every language plugin lowers its surface syntax to TypeScript through a single content-mapper pipeline (`x.vibe -> translator -> x.ts -> tsgo checks & emits x.js`), with explicit `effect` coloring and standard module calls / `|>`.

## Core Compiler & Host Tooling

| Spec | Summary | Status |
| --- | --- | --- |
| [compiler-and-tooling.md](compiler-and-tooling.md) | Single `tsgo` content-mapper pipeline, syntax-directed lowering, `EKxxxx` diagnostics, exit policy, and `vibe-format` | Active |
| [config-files.md](config-files.md) | `vibe.config.json` / `tsconfig.json` / `jsconfig.json`, `"vibe"` options, `extends` merging, `vibe.experimental`, legacy migration | Active |
| [declaration-output.md](declaration-output.md) | `.d.ts` API identity, generated `@throws {never}`, `.d.vibe.ts` sidecars, `vibe.sidecarDir`, and import spelling | Active |
| [runtime-guarantees.md](runtime-guarantees.md) | Effect equivalence guarantee, canonical `Exit` differential testing, region payloads, and `Symbol.customMatcher` shim | Active |
| [effect-lint.md](effect-lint.md) | Built-in `@effect/tsgo` type-aware lint via `checkFile`/`queryType`, `vibelang lint`, `EK38xx` codes, and `EK3012` migration | Active |
| [vibelang-in-ts-files.md](vibelang-in-ts-files.md) | `// @vibe` directive in `.ts`/`.tsx`/`.mts`/`.cts` via `tsgo` `directive` hook and `vibelang-typescript` | Active |
| [naming-vibe.md](naming-vibe.md) | **Vibe** / `vibelang` naming split (Go/Golang model) and compatibility invariants | Active |
| [eval-declarations.md](eval-declarations.md) | `*.eval.vibe` file kind, `vibe eval` CLI (`--list`, `--live`, `--update`, `--trials`), and bundler refusal | Active |
| [machine-syntax-mode.md](machine-syntax-mode.md) | Machine representation mode and lossless human ↔ machine conversion (from VIP-82) | Active |

## Tooling Standard-Library Packs (No Grammar Changes)

| Spec | Summary | Status |
| --- | --- | --- |
| [std-eval.md](std-eval.md) | `Experimental.Eval` and `Experimental.Scorer` — suites, scorers, model judges, baselines, regression comparison, and CI gates | Active |
| [std-fuzz.md](std-fuzz.md) | `Experimental.Fuzz` and `Experimental.FuzzSimulation` — coverage-guided fuzzing and deterministic fiber-schedule simulation | Active |
| [std-test.md](std-test.md) | `Experimental.Test` — model replay/record layers, virtual host, restartable engine, plan/journal assertions, conformance suites | Active |
| [std-observe.md](std-observe.md) | `Experimental.Otlp` and `Experimental.Logger.journal` — scrubbed, 1 MiB-bounded OTLP export and journal logging | Active |
| [std-patterns.md](std-patterns.md) | `Experimental.Patterns` and `PACKAGE.vibe` — higher-order Effect orchestration patterns and Vibe build declarations | Active |

## Open RFPs

| Spec | Summary | Status |
| --- | --- | --- |
| [consistent-platform-code.md](consistent-platform-code.md) | Unified platform-specific code model reconciling `import.meta`, host globals, and build-tool transforms | Open RFP |
| [custom-loaders.md](custom-loaders.md) | Project-registered loaders and `.lang` integration with `{ text, extension, mappings, diagnostics, inputs }` | Open RFP |
| [compile-time-evaluation.md](compile-time-evaluation.md) | Native compile-time evaluation replacing external token rewriters and three-valued rules | Open RFP |
| [project-file-types.md](project-file-types.md) | Project file types: a project registers a domain extension and a lowering module (from VIP-84) | Open proposal |
