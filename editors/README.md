# VibeLang editors

Use ordinary TypeScript tooling for plain TypeScript projects. To edit a project with VibeLang plugins, point an LSP client at its installed `vibe` command with `--lsp`. The server reads the project's `tsconfig.json` and `vibe.config.json` and reports diagnostics at the original source locations. Install the same compiler and plugins that you use from the command line.

- [VS Code and Cursor](./vscode/README.md) run the workspace compiler and use VS Code's TypeScript highlighting for `.vibe`.
- [Zed](./zed/README.md) uses the upstream TypeScript grammar for `.vibe`.
- In Neovim 0.10 or later, use the built-in language client with the configuration below. It locates the workspace's compiler, including hoisted installations, and highlights `.vibe` with the TypeScript parser or Neovim's TypeScript syntax.

```lua
dofile("/path/to/vibelang/editors/nvim/vibelang.lua").setup()
```

Use `setup({ typescript = true })` if this server should also serve TypeScript buffers. Use `setup({ cmd = "/path/to/vibe" })` to select a compiler explicitly.

The 0.0.x editor integrations and fork-specific grammars remain available in the [maintenance branch](https://github.com/smithersai/vibelang/tree/maintenance/0.0.x/editors).
