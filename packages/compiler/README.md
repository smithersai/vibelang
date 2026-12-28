# VibeLang

VibeLang starts with TypeScript. Give `vibe` a `tsconfig.json` and it runs the upstream TypeScript compiler. An existing TypeScript project can use the same source, compiler options, imports, and runtime.

```sh
vibe -p tsconfig.json --noEmit
vibe -p tsconfig.json
```

On supported Node.js versions, both `import { definePlugin } from "vibelang"` and `const { definePlugin } = require("vibelang")` load the same plugin API.

Use `node --import vibelang/register src/index.ts` to install the Node hooks before loading the entry point. An ES module can also use `import "vibelang/register"` before a dynamic import. The registration module has no exports.

Projects can add language syntax by installing a plugin and listing its package in `vibe.config.json` next to their TypeScript configuration. Syntax transforms run before validation transforms. Within each phase, the host uses the listed order and the enabled plugins’ `before` and `after` constraints. Each receives the current source and returns edits whose offsets refer to that source. The compiler checks the resulting TypeScript and reports errors against the author's file. Two plugins claiming the same syntax form produce a configuration error.

This checkout contains the development version. The existing npm release uses the earlier language design.

The development host uses unmodified TypeScript 6.0.3. Launch the language server with `vibe --lsp --stdio` (diagnostics, completions with detail/doc resolution, hover with JSDoc tags, definitions, type definitions, implementations, references, document highlights, document symbols, signature help, rename, and TypeScript's quick fixes) or run an entry with `vibe run src/index.ts`. See the [maintenance and migration notes](https://github.com/smithersai/vibelang/blob/main/docs/maintainers/modular-compiler.md) for upstream compatibility.
