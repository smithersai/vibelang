# vibelang-lang-cli

The Node side of the VibeLang language kit and its `vibe-lang` bin: load a language, write lowered siblings with source maps, check with the published `vibelang` compiler, run after the same checks as `check` (the installed extensions' checks included, so a definition that has drifted from its runtime does not run) with source maps that name the language file, build generated files, and validate the registry field.

When compiling with `--out-dir`, keep sources inside the consumer project. Output paths follow that project's directory structure. The CLI rejects inputs outside the project and symlinks in the output tree.

`checkVirtual` accepts language files and plain `.vibe` files together. Supply each imported language file under its project-relative name. With `noFiles`, also supply relative host imports. The checker reports errors in imported TypeScript files using their original positions.

Every kit command and flag is listed in one static table, `vibelang-lang-cli/command-table.json`.

This package is private (version 0.0.1) and is not published yet. It is one of the twelve packages of the language kit; see `packages/lang-cli` for the `vibe-lang` command.

License: Apache-2.0.
