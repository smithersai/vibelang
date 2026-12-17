# VibeLang for Zed

Install the VibeLang compiler in your project. In Zed, choose **Install Dev Extension** and select this directory. Open a `.vibe` file for upstream TypeScript highlighting and language features from the workspace's VibeLang compiler. The server uses the same project configuration and plugins as the command line.

Use `lsp.vibelang.binary.path` in your Zed settings to select a compiler explicitly. The extension runs the compiler with `--lsp --stdio`. Zed can also discover the workspace's `node_modules/.bin/vibelang` or a compiler on `PATH`.

The [0.0.x integration](https://github.com/smithersai/vibelang/tree/maintenance/0.0.x/editors/zed) supports the earlier compiler.
