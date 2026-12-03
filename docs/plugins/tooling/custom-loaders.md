# Custom loaders and `.lang` integration (RFP)

- **Plugin:** `tooling`
- **Feature:** Custom loaders and `.lang` integration (RFP)
- **Lowered via:** RFP (`contentMappers` / `.lang` meta-DSL)
- **Status:** Open RFP
- **Origin:** migrated from VIP-76

> **Open RFP:** This document is a problem statement and proposed result contract inviting a concrete design. No candidate model is selected, and no compiler behavior changes until a concrete proposal is accepted.

## Problem Statement

A project should be able to register a loader that translates a file format the core compiler does not natively read—such as a domain-specific language built on `.lang` (`lang-kit`), a Solidity contract, YAML, SQL, or GraphQL—into VibeLang or TypeScript text. The compiler checks, emits, and serves that text as an in-memory module, maps every diagnostic and stack trace back to the original file, and recompiles whenever any file the loader read changes.

VibeLang's own compiler now lowers `.vibe` and `.vibex` through pure-TypeScript plugin packs and the minimal `tsgo` `contentMappers` patch (`directive`, `checkFile` + `queryType`, `transformEmit`). Without a general project-level loader hook, however, external languages built on `lang-kit` still lower to temporary sibling `.vibe` files on disk (for example `x.tweet` writing `x.tweet.vibe`, or `eth-lang` emitting `program.vibe` into a build directory) and manually remap diagnostics and source maps. This RFP proposes standardizing `lang-kit`'s result shape—`{ text, extension, mappings, diagnostics, inputs }`—where the first four fields match TypeScript's content-mapper transform result (`vibelang --ts-projection`) and `inputs` tracks extra dependency files so sibling files become an in-memory pipeline step.

## Existing Rules to Reconcile

| Rule or mechanism | What to reconcile |
| --- | --- |
| [Configuration](config-files.md): options live under `"vibe"` in `vibe.config.json` / `tsconfig.json` | Where a project registers loaders, how `extends` merges registrations, and whether loaders require a `vibe.experimental` opt-in while experimental. |
| [Compiler and tooling](compiler-and-tooling.md): VibeLang diagnostics carry `EK` codes | Loader diagnostics originate from external tools (e.g. `solc`, YAML parsers, DSL rules). Decide whether they keep their own codes (like `TS` codes) or wrap inside an `EK` code naming the loader. |
| [Compiler and tooling](compiler-and-tooling.md): ecosystem tools read `.vibe` | Loaded files must reach the language server, `vibelang/register`, `vibelang-vite`, `vibelang-unplugin`, and `--ts-projection`, not only the CLI compiler. |
| [JSX / `.vibex`](../jsx/vibex.md) and [eval files](eval-declarations.md): built-in file kinds | Loaders introduce arbitrary file extensions. Decide whether built-in file kinds stay a closed set while loaders claim other extensions. |
| [Platform-specific code model](consistent-platform-code.md): `?raw` imports and `import.meta.glob` | Both transform non-code files at compile time; loader and platform models must not conflict over the same imports. |
| `tsgo` `contentMappers` and `--runExternalCode` | TypeScript 7.1 runs external content mappers as child processes under explicit opt-in (`vibelang-ts-mapper` uses this seam, with `EK9003` reporting unsupported options). Decide whether VibeLang loaders extend the same protocol or define a companion seam. |
| No pre-1.0 quick fixes or codemods | Loaders read source and return lowered text; they never mutate input files. |

## Motivating Cases

### Declarative `.lang` DSLs (`lang-kit`)

A `.lang` language definition lowers each declaration on its first source line, padding with blank lines so output line numbers match input line numbers and copying host VibeLang code unchanged. A namespaced runtime import sits at the start of line 1, with its width recorded in the span map. For example, `x.tweet`:

```text
voice Will {
  handle "@will"
  about "Builds compilers."
}
const greeting = "hi"
```

currently lowers to a sibling file `x.tweet.vibe`:

```text
import * as __tweetfixture from "fucorytweetlang"; export const Will: __tweetfixture.Voice = { name: "Will", handle: "@will", about: "Builds compilers.", never: [], examples: [] }



const greeting = "hi"
```

Without a loader hook, every language built on `lang-kit` must write `x.tweet.vibe` and its source map to disk, filter compiler diagnostics, subtract the prelude width from line-1 columns, and chain source maps so stack traces name `x.tweet`.

### Effectful Loaders (`eth-lang` + External Compilers)

`eth-lang` allows inline Solidity or file-backed contracts and invokes an injected `Compiler` service (`Lowered!LowerError!Compiler`) during lowering:

```eth
contract Vault solidity { function deposit() external payable {} }
contract Token from "./Token.sol"
const fee = 1.5 ether + 30 gwei
```

Inline Solidity is wrapped on the body's first line (`pragma solidity ^0.8.20; contract Vault {`) so compiler line numbers align with `.eth` lines, shifting each diagnostic by the form's line offset and subtracting the wrapper width from first-line columns. External files referenced via `from "./Token.sol"`—and any contracts `Token.sol` imports—affect correctness and must invalidate cached compilations.

`lang-kit` generalizes this service into pluggable loaders: a language definition names a loader, a hooks module implements it (and tests can inject scripted doubles), and the loader returns its lowered value, diagnostics (with offset or line/column plus first-line wrapper width), and the extra `inputs` files it read. Caching keys on loader version, options, and the contents of `inputs`. (Unit literals like `1.5 ether + 30 gwei` are addressed separately in [compile-time evaluation](compile-time-evaluation.md).)

## Requirements to Evaluate

1. **One result contract.** A loader returns `{ text, extension, mappings, diagnostics, inputs }`:

   | Field | Meaning |
   | --- | --- |
   | `text` | The VibeLang or TypeScript text the compiler checks in place of the source file. |
   | `extension` | The file kind of `text`: `.vibe`, `.vibex`, `.ts`, `.tsx`, or `.json`. |
   | `mappings` | Span map from `text` back to the original file (matching `--ts-projection` format). Unmapped synthesized text reports at the nearest mapped position. |
   | `diagnostics` | The loader's own errors and warnings in the original file's coordinates. |
   | `inputs` | Every additional file the result depends on, so edits to imported contracts, schemas, or ABIs trigger recompilation. |

2. **Original-file positions everywhere.** Diagnostics, hovers, go-to-definition, emitted source maps, and stack traces report the original loaded file, line, and column—without regex rewriting of printed output.
3. **One loader across every tool.** The CLI compiler, language server, `vibelang/register`, and bundler plugins execute the same registered loader and observe identical lowered text.
4. **Explicit execution.** Because loaders execute dependency code at compile time, they run only when explicitly permitted by project/host policy (mirroring TypeScript's content-mapper execution policy), allowing editors or untrusted environments to refuse filesystem-reading loaders.
5. **Deterministic and cacheable.** Identical loader version, options, source text, and `inputs` contents produce identical output for reliable caching and reproducible builds.
6. **No new syntax.** Loading is governed by configuration and file extension rather than new syntax inside `.vibe` files.

## Candidate Models (None Decided)

1. **Extend `tsgo` `contentMappers`.** VibeLang accepts `contentMappers` entries for custom extensions, runs them through the existing content-mapper protocol, and adds `inputs` (or uses supplemental file tracking) for transitive dependency invalidation.
2. **A dedicated `"vibe"` loader configuration.** The `"vibe"` config section maps extensions to loader packages; the plugin host runs them in-process or as child processes against the result contract above.
3. **Bundler-only loaders with compiler map reading.** Loaders remain in bundler plugins (Vite/unplugin), while the compiler learns only to consume generated text + span maps without executing loader code itself.
4. **Standardized generated sibling format.** No loader runs inside the compiler; `{ text, extension, mappings, diagnostics, inputs }` becomes a standardized sibling artifact read by the compiler, LSP, and `vibelang/register`.

## Open Questions

- Which model (or combination) satisfies all six requirements?
- Does emitted JavaScript for a loaded module belong to the compiler, or (as in stock TypeScript content-mapped files) to the loader or bundler?
- How should a custom language's diagnostic codes (e.g., `TW2201`) sit alongside `EK` and `TS` codes, and should `vibe.severities` be able to configure them?
- How should the language server stay responsive while a slow loader (such as `solc`) runs?
- What should declaration output (`.d.ts` / sidecars) look like for a loaded module, and where should it be written?

## Scope of Change

No compiler behavior changes while this RFP is open. Accepting a concrete proposal will select the loader model, finalize the result contract and diagnostics, and update the configuration and tooling specifications.
