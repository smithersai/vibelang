# vibelang-lang-syntax

The syntax half of the VibeLang language kit's core: the one masking scanner (`vibelang-lang-syntax/scan`), the form parser with multi-error recovery, the line-preserving lowerer with its namespaced prelude, the position maps between a language file and its lowering, and the kit's diagnostic text.

Zero dependencies and no `node:` imports. Import it through [`vibelang-lang`](../lang), which re-exports every function here and declares their types; this package exists so that each half of the core stays under the kit's 40 kB source limit.

This package is private (version 0.0.1) and is not published yet. It is one of the twelve packages of the language kit; see `packages/lang-cli` for the `vibe-lang` command.

License: Apache-2.0.
