# vibelang-lang

The browser-safe core of the VibeLang language kit: a language is one JSON-serialisable definition, and this package validates it, scans, parses and lowers language files to VibeLang with a namespaced prelude, maps positions both ways and writes and composes source maps.

No `node:` imports. The scanner, parser, lowerer, position maps and diagnostic text live in [`vibelang-lang-syntax`](../lang-syntax) (its only dependency, also browser-safe) and are re-exported here, so `vibelang-lang` and `vibelang-lang/scan` are the import paths to use. `vibelang-lang/scan` is the one masking scanner every part of the kit uses. `vibelang-lang/scan-gen` is the tagged program generator of the scanner's fuzz test (every generated character's class is known by construction), shared with the quality suite's scanner property; any source of choices drives it.

`vibelang-lang/metadata` exposes the command and registry metadata helpers used by the CLI. The core entry point also provides `declarationScopes` for resolving local and imported names and `remapDiagnostic` for mapping compiler errors back to their sources.

This package is private (version 0.0.1) and is not published yet. It is one of the twelve packages of the language kit; see `packages/lang-cli` for the `vibe-lang` command.

License: Apache-2.0.
