# Languages

A language built with the VibeLang language kit describes itself in the `vibelang` field of its package.json: its name, file extension, definition and the files the kit generated for it. This page is read from that field. Each language links its agent skill, its playground, its MCP server, its explainer page and its health report.

## Listed languages

| Language | Extension | Skill | Playground | MCP | Explainer | Health |
| --- | --- | --- | --- | --- | --- | --- |
| [order-lang](https://www.npmjs.com/package/@acme/order-lang/v/1.2.0) 1.2.0 | `.order` | [`generated/skills/order-lang/SKILL.md`](https://unpkg.com/@acme/order-lang@1.2.0/generated/skills/order-lang/SKILL.md) | [playground](https://play.acme.example/order) | `order-lang mcp --stdio`, [mcp.acme.example](https://mcp.acme.example/order) | [`generated/explainer.html`](https://unpkg.com/@acme/order-lang@1.2.0/generated/explainer.html) | [health: 2 failing](https://unpkg.com/@acme/order-lang@1.2.0/generated/health.json) |
| [demo](https://github.com/example-org/demo-lang) 0.1.0 | `.demo` | [`generated/skills/demo/SKILL.md`](https://github.com/example-org/demo-lang/blob/HEAD/lang/generated/skills/demo/SKILL.md) | [`generated/playground.html`](https://github.com/example-org/demo-lang/blob/HEAD/lang/generated/playground.html) (source) | `demo mcp --stdio` | [`generated/explainer.html`](https://github.com/example-org/demo-lang/blob/HEAD/lang/generated/explainer.html) (source) | [health: passing](https://github.com/example-org/demo-lang/blob/HEAD/lang/generated/health.json) |
| eth-slice 0.0.1 | `.eth` | none | none | none | none | none |

### @acme/order-lang

- Package: `@acme/order-lang` 1.2.0, [published on npm](https://www.npmjs.com/package/@acme/order-lang/v/1.2.0)
- Repository: [github.com/acme/order-lang](https://github.com/acme/order-lang)
- Definition: `language.ts`, compiled to `generated/language.json` (hash `aa5c3a6f3e2b1a09f8e7d6c5b4a39281706f5e4d3c2b1a0918273645546372bb`)
- Compiler: `^0.0.15`
- Grammars: Lark [`generated/order-lang.lark`](https://unpkg.com/@acme/order-lang@1.2.0/generated/order-lang.lark)

### demo-lang

- Package: `demo-lang` 0.1.0, not published on npm
- Repository: [github.com/example-org/demo-lang](https://github.com/example-org/demo-lang), directory `lang`
- Definition: `language.ts`, compiled to `generated/language.json` (hash `0d5c3a6f3e2b1a09f8e7d6c5b4a39281706f5e4d3c2b1a0918273645546372a1`)
- Compiler: `0.0.15`
- Grammars: Lark [`generated/demo.lark`](https://github.com/example-org/demo-lang/blob/HEAD/lang/generated/demo.lark), tree-sitter [`generated/tree-sitter`](https://github.com/example-org/demo-lang/blob/HEAD/lang/generated/tree-sitter), TextMate [`generated/syntaxes/demo.tmLanguage.json`](https://github.com/example-org/demo-lang/blob/HEAD/lang/generated/syntaxes/demo.tmLanguage.json)

### eth-slice

- Package: `eth-slice` 0.0.1, not published on npm
- Repository: not given
- Definition: `language.ts`, compiled to `generated/language.json` (hash `d762b9fe70f6e8b8e0fc5d0be7063c424c0b899f38b140639d86c5aa3f55995e`)
- Compiler: `0.0.15`
- Grammars: none declared

## Convert my repo

To turn an existing repository into a language, open a [convert-my-repo request](https://github.com/smithersai/vibelang/issues/new?template=convert-my-repo.yml) with the repository, what the language should make easy, one slice to port first and the command that runs its tests. A durable conversion flow drafts the ontology, scaffolds the language package and ports that slice; the result comes back as a pull request for review.

## How entries are read

An entry is added from a package.json with `node site/scripts/languages-docs.mjs --add <package.json>` in this repository; the page is generated from `site/languages.json`. A path in the `vibelang` field is relative to the package. It links to the file on unpkg when the package is published at that version, otherwise to the file in its repository, otherwise it is shown as a path. An HTML file in a repository links to its source, marked (source); it opens as a page once the package is published. An https value links as written. An entry marked published was checked against npm when it was added, and the site build refreshes each entry from the version npm serves. The health column is the badge from the health report when the entry was added or refreshed.

## Example entry

This entry is the language kit's test fixture. It is not a published language; it shows what a listing contains. Its files are shown as paths: the fixture is neither published nor in a repository with its generated files, so there is nothing to link to.

| Language | Extension | Skill | Playground | MCP | Explainer | Health |
| --- | --- | --- | --- | --- | --- | --- |
| tweet-fixture 0.0.1 | `.tweet` | none | none | none | none | `generated/health.json` (no snapshot) |

### tweet-fixture

- Package: `tweet-fixture` 0.0.1, not published on npm
- Repository: not given
- Definition: `language.ts`, compiled to `generated/language.json` (hash `cb9ddb240fee3bef312db25be3a95288b4e2134cc90f4a4c06cef18fcc15b88f`)
- Compiler: `0.0.15`
- Grammars: none declared
