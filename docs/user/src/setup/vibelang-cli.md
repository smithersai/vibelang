# Compiler commands

Run these commands with the project-local `vibe` executable. The compiler also installs the `vibelang` command.

| Command | Purpose |
| --- | --- |
| `vibe --noEmit` | Check a TypeScript project. |
| `vibe -p tsconfig.json` | Compile according to the named config. |
| `vibe --watch` | Watch project inputs and check changes. |
| `vibe --build` | Build referenced projects. |
| `vibe run src/index.ts` | Check and execute a source entry point. |
| `node --import vibelang/register src/index.ts` | Run an entry with the Node loader. |
| `vibe --lsp --stdio` | Start the language server. |

The development compiler uses upstream TypeScript 6.0.3. The project selects syntax packages in `vibe.config.json`; the [plugin guide](language-plugins.md) covers local files, installed packages, presets and ordering.
