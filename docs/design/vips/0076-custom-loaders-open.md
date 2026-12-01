# VIP-76: Custom loaders (RFP)

**Status:** RFP (request for proposal), 2026-11-30. Recorded as a problem statement and a proposed result contract, inviting a concrete design; no candidate model is selected, the number 76 is provisional until the maintainers confirm it, and this VIP changes no compiler behavior until a concrete proposal is accepted.

**One sentence.** A project can register a loader that turns a file the compiler does not read (a language built on VibeLang, a Solidity contract, YAML, SQL or GraphQL) into VibeLang text, and the compiler checks, emits and serves that text as if it were a `.vibe` module, reporting every position on the original file and recompiling when any file the loader read changes.

**One paragraph.** The [proposals page](../../../site/src/pages/proposals.mdx#custom-loaders) lists custom loaders as an idea of the earlier design with no VIP. Languages built on VibeLang now need one. With no loader step, such a language lowers its source to `.vibe` text with its own code, writes that text to a file and asks the compiler to check the file: the language kit (private, unpublished packages being developed in this repository) writes a sibling `x.tweet.vibe` beside `x.tweet`, and eth-lang writes its lowered program into a build directory as `program.vibe` and compiles that project. Each then maps compiler diagnostics and stack traces back to its own file. This RFP proposes the kit's result shape as the contract an accepted loader returns: `{ text, extension, mappings, diagnostics, inputs }`. The first four fields are what `vibelang --ts-projection` already prints, TypeScript's content-mapper transform result; `inputs`, the files the result depends on, is new. With that contract, the sibling file becomes an in-memory step of the compiler.

## Existing rules to reconcile

| Rule or mechanism | What to reconcile |
| --- | --- |
| [VIP-30](0030-config-files.md): options live in the `vibe` section of `vibe.config.json` or `tsconfig.json` | Where a project registers a loader, how `extends` merges registrations, and whether a loader is gated by `vibe.experimental` while this VIP is open. |
| [VIP-34](0034-compiler-and-tooling.md), item 1: every VibeLang diagnostic has an `EK` code | Loader diagnostics come from another tool (solc, a YAML parser, a language's own rules). Whether they keep their own codes, as TypeScript's `TS` codes stay `TS`, or are wrapped in one `EK` code that names the loader. |
| [VIP-34](0034-compiler-and-tooling.md), item 4: linters, bundlers and test runners each read `.vibe` | A loaded file must reach the same tools: the language server, `vibelang/register`, `vibelang-vite`, `vibelang-unplugin` and `--ts-projection`, not only `vibelang` on the command line. |
| [VIP-39](0039-vibex.md) and [VIP-59](0059-eval-declarations.md): `.vibex` and `*.eval.vibe` are file kinds the compiler knows | A loader adds file kinds that the compiler does not know in advance. Whether file kinds stay a closed list decided by VIPs, with loaders only for other extensions. |
| [VIP-54](0054-consistent-platform-code-open.md): build-tool transforms such as `?raw` imports and `import.meta.glob` | Both are compile-time transforms of non-code files. A loader model and a platform model should not decide the same imports twice. |
| TypeScript's `contentMappers` (tsconfig) and `--runExternalCode` | TypeScript 7.1 already runs external content mappers as child processes; `vibelang-ts-mapper` uses that seam so that stock `tsc` reads `.vibe`, and `EK9003` reports its unsupported options. A VibeLang loader could be the same protocol pointed the other way, or a separate one. TypeScript runs a mapper only when execution is allowed explicitly. |
| VibeLang ships no quick fixes or codemods before its first release | A loader reads source and produces text; it never rewrites the file it loads. |

## The case that exposed it

A language definition is a declarative loader. The language kit reads a language's definition and lowers each declaration on its own first source line, padding with blank lines, so the output has as many lines as the input and host VibeLang between declarations is copied unchanged. A namespaced runtime import sits at the start of line 1, and its width is an offset in the position map. For the kit's test language, this `x.tweet`:

```text
voice Will {
  handle "@will"
  about "Builds compilers."
}
const greeting = "hi"
```

lowers to this `x.tweet.vibe`, written beside it:

```text
import * as __tweetfixture from "fucorytweetlang"; export const Will: __tweetfixture.Voice = { name: "Will", handle: "@will", about: "Builds compilers.", never: [], examples: [] }



const greeting = "hi"
```

Because no loader hook exists, the kit writes `x.tweet.vibe` and its source map to disk, filters compiler diagnostics to the files it lowered, subtracts the prelude width from line-1 columns, and chains its own source map with the compiler's so that a stack trace names `x.tweet`. Every language built this way repeats that work.

eth-lang adds effects. A `contract` form holds Solidity inline or names a file, and lowering asks an injected `Compiler` service for the artifact:

```eth
contract Vault solidity { function deposit() external payable {} }
contract Token from "./Token.sol"
const fee = 1.5 ether + 30 gwei
```

eth-lang's `lower` is `Lowered!LowerError!Compiler`. Inline Solidity is wrapped on the body's first line (`pragma solidity ^0.8.20; contract Vault {`) so that compiler lines equal `.eth` lines. Each compiler diagnostic moves to the form's line plus its own line minus one, and the wrapper's width is subtracted from first-line columns. A file named by `from` is read through the same service, and the program's correctness now depends on `Token.sol` and the files it imports, which nothing outside eth-lang knows about.

The kit's loaders, whose interface is declared in its core package and whose implementation is still being built, are that service made generic. A definition names a loader, a hooks module implements it, and a caller or a test can inject a different implementation under the same name, as eth-lang's tests replace its compiler with scripted output. A loader returns its value, its diagnostics (as an offset into the text it was given, or a line and column in the text it compiled, together with the wrapper width it added on the first line) and the extra files it read. The kit remaps those diagnostics with the line offset and the prefix width, and keys a cache on the loader's version, its options and the contents of those inputs. The unit literals in the last line are a separate need, compile-time evaluation, covered by [VIP-77](0077-compile-time-evaluation-open.md).

## Requirements to evaluate

These are goals for the proposed model, not changes to the accepted language.

- **One result contract.** A loader returns `{ text, extension, mappings, diagnostics, inputs }`:

  | Field | Meaning |
  | --- | --- |
  | `text` | The VibeLang (or TypeScript) text the compiler checks in place of the file. |
  | `extension` | The kind of that text: `.vibe`, `.vibex`, `.ts`, `.tsx` or `.json`. |
  | `mappings` | The span map from `text` back to the original file, in the format `--ts-projection` prints. Text outside every span is synthesized and reports at the nearest mapped position. |
  | `diagnostics` | The loader's own errors and warnings, in the original file's coordinates. |
  | `inputs` | Every other file the result depends on, so that a change to an imported contract, schema or ABI recompiles the module. |

- **Positions are the original file's.** Diagnostics, hovers, go-to-definition, emitted source maps and stack traces name the loaded file, line and column; no tool rewrites printed output with a regular expression.
- **Every tool, one loader.** The compiler, the language server, `vibelang/register` and the bundler plugins run the same registered loader and see the same text.
- **Explicit execution.** A loader is code from a dependency that runs during compilation. It runs only where the project allows it, as TypeScript requires for content mappers, and an editor or a service reading untrusted source can refuse loaders that read files.
- **Deterministic and cacheable.** The same loader version, options, file text and input contents give the same result, so builds can cache it and a reviewer can reproduce it.
- **No new syntax.** Loading is decided by configuration and file extension, not by new forms in `.vibe` files.

## Candidate models (to design and compare; none decided)

1. **TypeScript's content-mapper protocol.** VibeLang accepts `contentMappers` entries for other extensions, runs them as TypeScript does, and adds `inputs` (or uses the protocol's supplemental files) for dependency tracking.
2. **A VibeLang loader section.** The `vibe` section maps extensions to loader packages; the compiler calls each loader in process or as a child process, with the contract above.
3. **Bundler-only loaders.** Loaders stay in the bundler plugins (Vite and unplugin already transform other file types). The compiler only learns to read a generated text and map with its span map, without running anything itself.
4. **Generated siblings, standardized.** No loader runs in the compiler. The contract above becomes a file format (`x.tweet.vibe` plus its map and its inputs) that the compiler, the language server and `vibelang/register` read beside the source.

## Open questions

- Which model, or which combination, meets all six requirements?
- Does a loaded module's emitted JavaScript belong to the compiler, or, as TypeScript decides for content-mapped files, to the loader or the build tool?
- How does a language's own diagnostic code (`TW2201`) appear next to `EK` and `TS` codes, and can `vibe.severities` adjust it?
- What does the language server do while a slow loader (a Solidity compile) is running?
- What does a declaration file for a loaded module look like, and where is it written?

## What this changes

Nothing until accepted. Acceptance would select a loader model, fix the result contract, assign the diagnostic codes and update the configuration and tooling chapters of the specification. Until then the language kit keeps writing sibling `.vibe` files, and this draft neither accepts a model nor changes any existing rule.
