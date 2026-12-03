# VibeLang Language Plugins

VibeLang is structured as a set of composable TypeScript language plugins rather than monolithic compiler VIPs. Every syntax extension, prelude module, type-level check, and emit transform lives in its own plugin pack built in pure TypeScript (with `.lang` meta-DSL support via `lang-kit` for declarative forms) and wired into TypeScript through the minimal `tsgo` `contentMappers` patch:

- **`contentMappers` translation**: translates `.vibe` / `.vibex` (and `// @vibe`-marked `.ts` / `.tsx`) source into plain TypeScript on a single code path (`source -> translator -> TypeScript -> tsgo type-check & emit`).
- **`directive` hook**: activates plugin translation on `.ts` / `.tsx` / `.mts` / `.cts` files beginning with `// @vibe`.
- **`checkFile` + `queryType` analyzer**: runs plugin-specific static checks (exhaustiveness, effect-context rules, throw tracking, durable-value checks, Effect lint) without hardcoded Go parser/checker forks.
- **`transformEmit` hook**: adjusts emitted JavaScript and `.d.ts` declarations where needed (such as `@throws` contracts).

Two foundational principles apply across every plugin pack:

1. **Explicit `effect` coloring**: Effectful functions and blocks are explicitly marked with `effect` (`effect function`, `effect (x) => ...`, `effect { ... }`). Unmarked lambdas are ordinary JavaScript functions — there is no unmarked-lambda effect guessing.
2. **Standard module calls and `|>`**: Operations use ordinary module calls (`Array.map`, `Effect.sleep`, `Schema.decodeUnknownEffect`) or the [`|>` pipe operator](syntax/pipe.md). There is no receiver-type dot-method dispatch (`datamethods`).

## Plugin Packs

| Plugin | Scope | Key Syntax / Modules | Index |
| --- | --- | --- | --- |
| [`effect`](effect/README.md) | Effectful functions, blocks, error handling, execution, concurrency, streams, interruption, Effect prelude & platform stdlib | `effect`, `try`, `catch`, `throw`, `A!E!R`, `error`, `fork`, `join`, `try.all`, `for concurrent`, `for try`, `effect function*`, `uninterruptible`, `restore` | [effect/README.md](effect/README.md) |
| [`data`](data/README.md) | Tagged union declarations and generic ADTs | `data Name { ... }`, `data Result<A, E> { ... }` | [data/README.md](data/README.md) |
| [`match`](match/README.md) | TC39 pattern matching with compile-time exhaustiveness checking | `match (x) { when ...; default: ...; }`, `is` | [match/README.md](match/README.md) |
| [`schema`](schema/README.md) | Serializable types, errors, tagged unions, and RPC/worker services | `schema`, `schema error`, `schema data`, `schema service` | [schema/README.md](schema/README.md) |
| [`service`](service/README.md) | Dependency-injection services and scoped layer provision | `service Name { ... }`, `provide` | [service/README.md](service/README.md) |
| [`durable`](durable/README.md) | Durable values, tasks, workflows, waits, capabilities, durable runtime & triggers | `task`, `workflow`, `Experimental.Durable`, `Experimental.Trigger`, `Experimental.WorkQueue` | [durable/README.md](durable/README.md) |
| [`agent`](agent/README.md) | Standard library pack for AI models, agents, tools, MCP, memory, sandboxes & secrets | `Experimental.Model`, `Experimental.Agent`, `Experimental.Tools`, `Experimental.McpClient`, `Experimental.Memory`, `Experimental.Sandbox`, `Experimental.Secrets` | [agent/README.md](agent/README.md) |
| [`brand`](brand/README.md) | Nominal brands, `is` narrowing, program-global brands | `brand Name = T`, `x is Name` | [brand/README.md](brand/README.md) |
| [`proofs`](proofs/README.md) | Supplemental formal verification in TypeScript syntax | `theorem`, `spec function`, `proof { }` | [proofs/README.md](proofs/README.md) |
| [`jsx`](jsx/README.md) | VibeLang with JSX syntax | `.vibex` | [jsx/README.md](jsx/README.md) |
| [`syntax`](syntax/README.md) | Standalone syntax packs | `\|>` pipe operator, `module` TypeScript blocks | [syntax/README.md](syntax/README.md) |
| [`tooling`](tooling/README.md) | Compiler plugin architecture, `.d.ts` output, config, runtime contract, lint, `// @vibe`, evals, testing, fuzzing, observability & open RFPs | `vibe`, `vibe.config.json`, `// @vibe`, `*.eval.vibe`, `Experimental.{Eval,Fuzz,Test,Otlp,Patterns}` | [tooling/README.md](tooling/README.md) |
| [`archived`](archived/README.md) | Denied, superseded, and retired historical proposals & design directions | Retired VIP governance, `datamethods`, unmarked-lambda inference, denied proposals | [archived/README.md](archived/README.md) |

## VIP Migration Table

All historical VibeLang Improvement Proposals (`docs/design/vips/`) have been retired and migrated into their owning plugin directories:

| Former VIP | Former Title | New Plugin Spec | Status |
| --- | --- | --- | --- |
| VIP-1 | `effect` and `async` functions | [effect/effect-and-async-functions.md](effect/effect-and-async-functions.md) | Active |
| VIP-2 | `effect { }` blocks, and `do { }` as TC39 defines it | [effect/effect-blocks-and-do.md](effect/effect-blocks-and-do.md) | Active |
| VIP-3 | `A!E!R` is an alias for `Effect<A, E, R>` | [effect/effect-type-shorthand.md](effect/effect-type-shorthand.md) | Active |
| VIP-4 | `throw`, and calls that may throw | [effect/throw.md](effect/throw.md) | Active |
| VIP-5 | `try` runs an Effect; `await` is only for Promises | [effect/try-runs-effects.md](effect/try-runs-effects.md) | Active |
| VIP-6 | Effect's functions are globals | [effect/effect-globals.md](effect/effect-globals.md) | Active |
| VIP-7 | `match` is TC39 pattern matching, plus exhaustiveness check | [match/match.md](match/match.md) | Active |
| VIP-8 | Special syntax for Effect resources (`using`, `scoped`) | [archived/using-resources-denied.md](archived/using-resources-denied.md) | Archived (Denied) |
| VIP-9 | `service` declarations | [service/service-declarations.md](service/service-declarations.md) | Active |
| VIP-10 | The `Users.find(id)` shorthand | [archived/service-call-shorthand-denied.md](archived/service-call-shorthand-denied.md) | Archived (Denied) |
| VIP-11 | Trailing blocks | [archived/trailing-blocks-denied.md](archived/trailing-blocks-denied.md) | Archived (Denied) |
| VIP-12 | `provide` blocks | [service/provide.md](service/provide.md) | Active |
| VIP-13 | `error` declarations | [effect/error-declarations.md](effect/error-declarations.md) | Active |
| VIP-14 | Effect's modules are in scope without an import | [effect/effect-modules-in-scope.md](effect/effect-modules-in-scope.md) | Active |
| VIP-15 | `schema` declarations | [schema/schema-declarations.md](schema/schema-declarations.md) | Active |
| VIP-16 | `data` declarations (tagged unions) | [data/data-declarations.md](data/data-declarations.md) | Active |
| VIP-17 | `fork` and `join` | [effect/fork.md](effect/fork.md) | Active |
| VIP-18 | Running Effects concurrently (`try.all`, `try.race`, `try.any`, `try.allSettled`) | [effect/concurrent.md](effect/concurrent.md) | Active |
| VIP-19 | `for concurrent` | [effect/for-concurrent.md](effect/for-concurrent.md) | Active |
| VIP-20 | Iterating a Stream with `for try` | [effect/for-try.md](effect/for-try.md) | Active |
| VIP-21 | Producers: `effect function*` returns a Stream | [effect/producers.md](effect/producers.md) | Active |
| VIP-22 | Interruption blocks (`uninterruptible`, `restore`, `interruptible`) | [effect/interruption-blocks.md](effect/interruption-blocks.md) | Active |
| VIP-23 | The pipe operator `\|>` | [syntax/pipe.md](syntax/pipe.md) | Active |
| VIP-24 | `wire`, automatic layer composition | [archived/wire-denied.md](archived/wire-denied.md) | Archived (Denied) |
| VIP-25 | Inline `module` declarations (early denial) | [archived/inline-modules-superseded.md](archived/inline-modules-superseded.md) | Archived (Superseded by [syntax/module-declarations.md](syntax/module-declarations.md)) |
| VIP-26 | Top-level `await`, and no magic `main` | [effect/top-level-and-main.md](effect/top-level-and-main.md) | Active |
| VIP-27 | Declaration output and `@throws` | [tooling/declaration-output.md](tooling/declaration-output.md) | Active |
| VIP-28 | Generic `data` unions | [data/generic-data.md](data/generic-data.md) | Active |
| VIP-29 | Serializable errors: `schema error` | [schema/schema-errors.md](schema/schema-errors.md) | Active |
| VIP-30 | Config files (`vibe.config.json`, `tsconfig.json`, `jsconfig.json`) | [tooling/config-files.md](tooling/config-files.md) | Active |
| VIP-31 | Runtime guarantees | [tooling/runtime-guarantees.md](tooling/runtime-guarantees.md) | Active |
| VIP-32 | Effect version compatibility | [effect/effect-version.md](effect/effect-version.md) | Active |
| VIP-33 | The platform standard library | [effect/platform-stdlib.md](effect/platform-stdlib.md) | Active |
| VIP-34 | Compiler and tooling requirements | [tooling/compiler-and-tooling.md](tooling/compiler-and-tooling.md) | Active |
| VIP-35 | Effect handlers (`control`, `handle`, `resume`, `abandon`) | [archived/handlers-denied.md](archived/handlers-denied.md) | Archived (Denied) |
| VIP-36 | The declaration manifest (`vibelang.manifest.json`) | [archived/manifest-denied.md](archived/manifest-denied.md) | Archived (Denied) |
| VIP-37 | Effectify the universe | [effect/effectify-the-universe.md](effect/effectify-the-universe.md) | Open RFP |
| VIP-38 | Effect's type-aware lint built into VibeLang | [tooling/effect-lint.md](tooling/effect-lint.md) | Active |
| VIP-39 | `.vibex`: VibeLang with JSX | [jsx/vibex.md](jsx/vibex.md) | Active |
| VIP-40 | `module` declarations: TypeScript inside a `.vibe` file | [syntax/module-declarations.md](syntax/module-declarations.md) | Active |
| VIP-41 | TC39 `throw` expressions | [effect/throw-expressions.md](effect/throw-expressions.md) | Active |
| VIP-42 | VibeLang in `.ts` files (`// @vibe`) | [tooling/vibelang-in-ts-files.md](tooling/vibelang-in-ts-files.md) | Active |
| VIP-43 | `theorem` and `spec`, proofs in TypeScript's own syntax | [proofs/theorems.md](proofs/theorems.md) | Active |
| VIP-44 | Durable values | [durable/durable-values.md](durable/durable-values.md) | Active |
| VIP-53 | Naming the language Vibe (Go/Golang model) | [tooling/naming-vibe.md](tooling/naming-vibe.md) | Active |
| VIP-54 | One consistent model for platform-specific code | [tooling/consistent-platform-code.md](tooling/consistent-platform-code.md) | Open RFP |
| VIP-55 | `task` and `workflow`, durable steps and the compiler-derived plan | [durable/tasks-and-workflows.md](durable/tasks-and-workflows.md) | Active |
| VIP-56 | Durable waits: timers, signals, and human answers | [durable/durable-waits.md](durable/durable-waits.md) | Active |
| VIP-57 | `schema service` and worker imports | [schema/schema-services-and-workers.md](schema/schema-services-and-workers.md) | Active |
| VIP-58 | Capabilities: permission kernel + task plan metadata | [durable/capabilities.md](durable/capabilities.md) | Active |
| VIP-59 | Eval declarations (`*.eval.vibe` and `vibe eval` CLI) | [tooling/eval-declarations.md](tooling/eval-declarations.md) | Active |
| VIP-60 | `Experimental.Durable`, the durable runtime | [durable/std-durable.md](durable/std-durable.md) | Active |
| VIP-61 | `Experimental.Trigger` and `Experimental.WorkQueue` | [durable/std-triggers.md](durable/std-triggers.md) | Active |
| VIP-62 | `Experimental.Model` | [agent/std-model.md](agent/std-model.md) | Active |
| VIP-63 | `Experimental.Agent` | [agent/std-agent.md](agent/std-agent.md) | Active |
| VIP-64 | `Experimental.Tools` | [agent/std-tools.md](agent/std-tools.md) | Active |
| VIP-65 | `Experimental.McpClient` | [agent/std-mcp.md](agent/std-mcp.md) | Active |
| VIP-66 | `Experimental.Memory` | [agent/std-memory.md](agent/std-memory.md) | Active |
| VIP-67 | `Experimental.Sandbox` | [agent/std-sandbox.md](agent/std-sandbox.md) | Active |
| VIP-68 | `Experimental.Secrets` | [agent/std-secrets.md](agent/std-secrets.md) | Active |
| VIP-69 | `Experimental.Eval` and `Experimental.Scorer` | [tooling/std-eval.md](tooling/std-eval.md) | Active |
| VIP-70 | `Experimental.Fuzz` | [tooling/std-fuzz.md](tooling/std-fuzz.md) | Active |
| VIP-71 | `Experimental.Test` | [tooling/std-test.md](tooling/std-test.md) | Active |
| VIP-72 | `Experimental.Otlp` | [tooling/std-observe.md](tooling/std-observe.md) | Active |
| VIP-73 | `Experimental.Patterns` and `PACKAGE.vibe` | [tooling/std-patterns.md](tooling/std-patterns.md) | Active |
| VIP-74 | Serializable tagged unions (`schema data`) | [schema/schema-data.md](schema/schema-data.md) | Active |
| VIP-75 | Concise tagged `catch` (`e catch { when ... }`) | [effect/tagged-catch.md](effect/tagged-catch.md) | Active |
| VIP-76 (RFP) | Custom loaders | [tooling/custom-loaders.md](tooling/custom-loaders.md) | Open RFP |
| VIP-77 (RFP) | Compile-time evaluation | [tooling/compile-time-evaluation.md](tooling/compile-time-evaluation.md) | Open RFP |
| VIP-76 (2026-11-30) | TSRX Typed JSX for `@effect/ui` (`.vibex`) | [jsx/tsrx-typed-jsx.md](jsx/tsrx-typed-jsx.md) | Active |
| VIP-77 (2026-11-30) | Nominal `brand` and refinement `where` on `schema` | [schema/schema-brand-where.md](schema/schema-brand-where.md) | Active |
| VIP-78 | First-class `api` declarations | [schema/api-declarations.md](schema/api-declarations.md) | Active |
| VIP-79 | `defer` scoped finalizers in `effect` code | [effect/defer-finalizers.md](effect/defer-finalizers.md) | Active |
| VIP-80 | Compile-time checked `sql` tagged template queries | [syntax/typesafe-sql.md](syntax/typesafe-sql.md) | Active |
| VIP-81 | Built-in zero-dependency multi-language native FFI (`vibe:ffi` & `foreign`) | [syntax/native-ffi.md](syntax/native-ffi.md) | Active |
| VIP-82 | Machine representation mode and lossless human ↔ machine conversion | [tooling/machine-syntax-mode.md](tooling/machine-syntax-mode.md) | Active |
| VIP-83 | `brand` declarations, `is` narrowing, and program-global brands | [brand/brand-declarations.md](brand/brand-declarations.md) | Active |
| VIP-84 | Project file types (register a domain extension and lowering module) | [tooling/project-file-types.md](tooling/project-file-types.md) | Open proposal |

## Vendored TC39 Proposal Snapshots

Pinned TC39 snapshots live alongside the plugins that adopt them:

- [TC39 `do` expressions](effect/tc39-do-expressions/README.md) (`effect` plugin)
- [TC39 `throw` expressions](effect/tc39-throw-expressions/README.md) (`effect` plugin)
- [TC39 pattern matching](match/tc39-pattern-matching/README.md) (`match` plugin)
- [TC39 pipeline operator (`\|>`)](syntax/tc39-pipeline-operator/README.md) (`syntax` plugin)
