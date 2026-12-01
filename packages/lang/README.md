# vibelang-lang

The browser-safe core of the VibeLang language kit: a language is one JSON-serialisable definition, and this package validates it, scans, parses and lowers language files to VibeLang with a namespaced prelude, maps positions both ways and writes and composes source maps.

No dependencies and no `node:` imports. `vibelang-lang/scan` is the one masking scanner every part of the kit uses.

This package is private (version 0.0.1) and is not published yet. It is one of the eleven packages of the language kit; see `packages/lang-cli` for the `vibe-lang` command.

License: Apache-2.0.
