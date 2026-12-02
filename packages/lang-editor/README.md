# vibelang-lang-editor

Editor support for the VibeLang language kit: a language-server proxy over the `vibelang` compiler's own server, and generated client files for VS Code, Neovim and Zed.

This package is private (version 0.0.1) and is not published yet. It is one of the twelve packages of the language kit; see `packages/lang-cli` for the `vibe-lang` command.

## The language server

```sh
vibe-lang lsp --stdio
```

The command runs `vibelang --lsp --stdio` (the binary `findBinary()` returns) and sits between it and the editor:

- Each open language file `x.<ext>` is lowered the way `vibe-lang check` lowers it (with the language's loaders and their cache) and shown to the compiler's server as the virtual document `x.<ext>.vibe`. On save the sibling `x.<ext>.vibe` and its source map are written, so other files' imports resolve; an imported language file that is not open gets a fresh sibling too.
- Diagnostics (pull, and pushed after every change) are the kit's, the loaders' and the ontology rules', plus the compiler's mapped back to the language file. Line 1 is shifted by the width of the prelude. A compiler diagnostic that repeats a kit error is dropped, as `check` drops it.
- Hover, completion, definition and references are mapped both ways through the lowering's span map. Positions inside code islands map exactly. Where a position has no lowered counterpart the answer comes from the definition: hover on a keyword or key shows the form or field, completion offers keys, enum words and declared names, and definition and references follow declared names across imported language files.
- Formatting is `formatProgram` from `vibelang-lang-dev/format`, answered as line edits. Islands and host code are not changed.
- The server advertises no code actions, no rename and no commands. Nothing but formatting changes source.

Other documents, such as plain `.vibe` files, pass through to the compiler's server unchanged. A language file outside the project's `tsconfig.json` `include` is type-checked in the compiler server's inferred project, as a plain `.vibe` file would be.

```js
import { serveLsp } from "vibelang-lang-editor/lsp"
await serveLsp(loaded) // process.stdin and process.stdout, until the client sends exit
```

## Editor clients

`vibe-lang build` runs the `editors` generator, which writes:

| File | What it is |
| --- | --- |
| `generated/editors/vscode/package.json`, `extension.js`, `language-configuration.json` | A minimal VS Code extension: the language id and file extension, the TextMate grammar from `generated/syntaxes/` when the grammar generator ran, and a client (`vscode-languageclient`) that starts `<bin> lsp --stdio` from the workspace's `node_modules/.bin`. |
| `generated/editors/nvim/<name>.lua` | `vim.filetype.add`, the tree-sitter parser name for the filetype (and `generated/tree-sitter/parser.so` when built), and `vim.lsp.start` on the language server. Load it with `dofile`. |
| `generated/editors/zed/extension.toml`, `languages/<name>/config.toml` | A Zed extension manifest and language configuration. The file says how to point Zed's `lsp` settings at the server and where the grammar repository goes. |

`<bin>` is the language's own bin (`cli.bin` in the definition), with `vibe-lang` as the fallback.

The Neovim file is tested with a headless Neovim that starts the server and receives its diagnostics. The VS Code client is tested against stub `vscode` modules, and the Zed files are checked as TOML. The VS Code and Zed clients have not been run in those editors.

License: Apache-2.0.
