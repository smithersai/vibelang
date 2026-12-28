# VibeLang for VS Code and Cursor

This extension starts the project's VibeLang language server and gives `.vibe` documents TypeScript highlighting. The language server loads the project's selected plugins. It supports diagnostics, completions, hover, go to definition, rename, and TypeScript's quick fixes.

Install the VibeLang compiler in your project. Use **Extensions → Install from VSIX…** to install the matching extension from a local build. Open a trusted workspace containing a `.vibe` file or a `vibe.config.json`. Use **VibeLang: Show Language Server Output** to see which compiler started.

Set `vibelang.server.path` to select the compiler explicitly. By default the extension looks for `node_modules/.bin/vibelang` in the workspace and its ancestors, then on `PATH`. If it finds none, it looks again, starting from the file's directory, when you open a `.vibe` file.

Use `vibelang.server.typeScriptFiles` to choose who provides diagnostics,
hover and completions for TypeScript and JavaScript, including TSX and JSX.

- `auto` (default) includes those files when the built-in TypeScript extension
  is disabled or Cursor has `typescript.experimental.useTsgo` enabled.
- `on` always includes them. If diagnostics appear twice, switch to `auto`.
- `off` serves only `.vibe` documents. Change it to `auto` before running
  **VibeLang: Serve TypeScript Files in This Workspace**.

Run `bun install --frozen-lockfile`, `bun run package`, and `bun test test/unit.test.ts` from this directory to build and check the VSIX. Run `bun run test` to open an isolated VS Code test workspace and exercise the packaged extension. It uses the oldest VS Code version the extension supports unless you set `VSCODE_VERSION` or `VSCODE_EXECUTABLE`.

The [0.0.x extension](https://github.com/smithersai/vibelang/tree/maintenance/0.0.x/editors/vscode) supports projects using the earlier compiler.
