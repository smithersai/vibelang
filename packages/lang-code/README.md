# vibelang-lang-code

Code-bearing forms for the VibeLang language kit. A language definition whose forms hold VibeLang (or another language) needs this package: it lowers what the kit's core parses but does not emit.

- **Islands.** `code:expression`, `code:type`, `code:params`, `code:block` and `code:foreign` values are copied verbatim, with kind-0 segments, so positions inside them stay exact.
- **Emission.** `emit: { call }` (`const Name = <ns>.call(<meta>)`), `emit: { call, body, prefix }` (a block body, one output line per source line), `emit: { ontology: "object" }` and `emit: { ontology: "action" }` (lazy object types and actions, eth-lang's shape) and `emit: { hook }` (the hooks module lowers the declaration; a wrong line count is `LK0108`).
- **Rewriters.** `unit` and `match` literal rules (`1.5 ether`, `7 days`, checksummed `0x` addresses) on code characters only, never inside strings, comments or regular expression literals, and inside template `${ }` holes; statement rules (`require <cond> else "<message>"`) in block bodies, at any nesting depth. Statement rules run first, so the rule's text keeps the condition as written. A statement that starts with the rule's keyword and a space but does not match its pattern is `LK0103` on its line and lowers to its indentation; the keyword followed by anything else (`require(x)`) is host code.
- **Loaders.** The effectful part of lowering (an external compiler, an ABI file) is declared by name and injected: `lowerAsync(language, source, { services: { loaders } })` never rejects; a failing or missing loader is `LK0109` at the declaration, a `from "file"` input under `noFiles` is `LK0111`. Loader diagnostics are moved to the language file (line offset, the wrapper width on the first line). Pass `root` (the directory `file` is relative to; the CLI passes the language root) and a `from` path reaches the loader absolute, resolved against the source file's directory.

```js
import { compileDefinition } from "vibelang-lang"
import { lowerAsync } from "vibelang-lang-code"

const lowered = await lowerAsync(compileDefinition(definition), source, { file: "ledger.eth", hooks, services: { loaders: hooks.loaders } })
```

Templates (`meta`, `prefix`, `as`, `lead`, `backing`, rule `as`) are flat strings with holes: `$name`, `$ns`, `$<field or part>` (strings re-quoted; words, enums and references bare; islands after rewriting), `.str` (the source text as a string literal), `.raw` (a string token as written), `.names` and `.specs` (for `code:params`), and `$<hole>?`, which renders nothing and drops the text back to the previous comma when the value was not written. A loader's object value spreads as `key: <json>` members.

## Subpaths

- `vibelang-lang-code/effect`: the `Loaders` service, `LowerFailed`, `lowerEffect` (`Lowered!LowerFailed!Loaders`) and `loadersLayer`. The only module that imports `effect`.
- `vibelang-lang-code/ext`: the CLI extension. Its `prepare` step runs the hooks module's loaders (inline bodies and `from "file"` inputs) with a content-hash cache under `.vibelang/cache/loaders/`, written through a temporary file and a rename, for `compile`, `compile --stdout`, `check` and `run`. The key covers the loader, its version and options, the source file and line, the declaration and field, the header, the text, the `from` path and the hooks module's own contents. An entry is reused only while the `from` file and every file the loader lists in `inputs` are unchanged. With `noFiles`, inline inputs bypass the disk cache and `from` inputs are rejected. The only module with Node imports.

This package is private (version 0.0.1) and is not published yet. It is one of the twelve packages of the language kit; see `packages/lang-cli` for the `vibe-lang` command.

License: Apache-2.0.
