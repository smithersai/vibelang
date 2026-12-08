# VibeLang

VibeLang starts with TypeScript. Give `vibe` a `tsconfig.json` and it runs the upstream TypeScript compiler. An existing TypeScript project can use the same source, compiler options, imports, and runtime.

```sh
vibe -p tsconfig.json --noEmit
vibe -p tsconfig.json
```

Projects can add language syntax by installing a plugin and listing its package in `vibe.config.json` next to their TypeScript configuration. Plugins run in the listed order unless a plugin declares a `before` or `after` constraint for another enabled plugin. Each receives the current source and returns edits whose offsets refer to that source. The compiler checks the resulting TypeScript and reports errors against the author's file. Two plugins claiming the same syntax form produce a configuration error.

This checkout contains the development version. The existing npm release uses the earlier language design.
