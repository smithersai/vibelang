# vibelang-lang-pages

Generated explainer and playground pages for languages built with the VibeLang language kit.

This package is private (version 0.0.1) and is not published yet. It is one of the twelve packages of the language kit; see `packages/lang-cli` for the `vibe-lang` command.

## Commands

With the package installed next to `vibelang-lang-cli`, the kit's bin gains two commands, and `vibe-lang build` gains two generators:

```sh
vibe-lang explainer            # print the explainer page
vibe-lang explainer --write    # write generated/explainer.html
vibe-lang playground           # print the playground page
vibe-lang playground --write   # write generated/playground.html
```

`build` writes both files and the `registry-field` generator names them in the package.json `vibelang` field (`explainer`, `playground`). Both pages are pure functions of the definition and the language's sources: neither reads `generated/`.

## The explainer

`generated/explainer.html` is one self-contained file: inline CSS and SVG, no script, no external request and no absolute path.

- **Ontology diagram.** Object types as boxes with their key, fields and invariant rules; links as labelled arrows; actions as badges on the type they act on, with tier, capability patterns and rules. Types and actions declared in source by lazy-emission forms (an `object` or `action` form) are drawn too, with their run-time `require` rules, and a type that `implements` a declaration gets a dashed arrow to the type of that declaration's form. A line longer than a box holds is wrapped, never cut. The layout is layered and deterministic: a type sits one row above the deepest type it links to. The diagram keeps its size on a narrow screen and scrolls sideways instead of shrinking.
- **Forms.** One section per form: its synopsis, a field table and an example with its lowered line. Examples come from `harvestExamples` (vibelang-lang-skill), which type-checks every candidate, the pinned ones included, and shows only declarations that check clean.
- **Before and after.** Every program under `examples/` that checks clean next to its lowered VibeLang, with token counts (o200k_base). A program that does not check clean gets its diagnostics in place of a panel.
- **Rules.** Every rule with its code, what it applies to, its message and when it is checked.

## The playground

`generated/playground.html` is one static file. It inlines:

- the kit bundled for the browser with `bun build --target browser --format esm`: `vibelang-lang`, `vibelang-lang-ontology` and, for a code-bearing language, `vibelang-lang-code` (so generating the page needs `bun` on the PATH);
- the language's hooks module, only when its static imports need nothing from Node, for its literal hooks and its loaders; otherwise the page says which rewrites run without their hook and that loaders do not run;
- `language.json`, the programs under `examples/` and the page script.

The page lowers the source pane as you type and lists the kit's diagnostics: syntax, fields, rewrites and the ontology. It treats the source as untrusted (`noFiles: true`): a `from "file"` input reports `LK0111` and nothing is read. An inline body that needs a loader runs the bundled hooks module's loader, so an inline contract compiles in the page as it does under `check`; without a browser-safe hooks module it reports `LK0109` "loader unavailable in the browser". The source and lowered panes share font, line height and height and scroll together, so each lowered line sits beside its source line. Served next to the VibeLang WebAssembly compiler (`/playground/vibelang.wasm.gz`), it also type-checks the lowered text through `window.vibelangCompile` and maps the positions back to the source; anywhere else a badge reads "lowering only". The WebAssembly tier is built only in release CI and has not been exercised by this package's tests, which use a stand-in with the same call shape.

## API

```js
import { explainerHtml, playgroundHtml, explainerGraph, playgroundBundle } from "vibelang-lang-pages"
import { loadLanguage } from "vibelang-lang-cli"

const loaded = await loadLanguage({ cwd: process.cwd() })
const html = await explainerHtml(loaded)
```

License: Apache-2.0.
