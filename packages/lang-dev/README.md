# vibelang-lang-dev

The development loop of the VibeLang language kit: the form formatter, golden tests, the compiler diagnostic-code table, and the `replay` command that runs a program against recorded service calls.

This package is private (version 0.0.1) and is not published yet. It is one of the twelve packages of the language kit; see `packages/lang-cli` for the `vibe-lang` command, which loads this package's commands when it is installed.

## Formatter

`formatProgram(language, source, options?)` from `vibelang-lang-dev/format` prints every declaration of a language file in canonical form:

- the header on one line, with one space between its words;
- a body with one statement or none stays on one line when it was written on one line; otherwise one statement per line, indented two spaces (`options.indent`) past the declaration (for a code-bearing form, the first line of each statement; an island's later lines are copied as written);
- keys in their canonical spelling (the first alias in the definition, so `examples` becomes `example`);
- between tokens, one space where the source had any blank and none where it had none, no space before a comma and one after it;
- strings keep their quote style and text;
- comments stay where they were: on the brace line, on their own line, or after the statement they trail; at most one blank line between statements;
- host text, islands, `code:block` host statements, statement-rule lines (such as `require ... else`) and foreign bodies are copied byte for byte. Literal rewrites are a lowering matter and are never applied to source.

A file with error diagnostics is returned unchanged. The result parses to the same forms as the input, and formatting it again changes nothing. When the canonical printing of one declaration would read differently (for example a canonical key that the parser would take as the start of a longer key), that declaration keeps its source text.

## Commands

```sh
vibe-lang fmt [files...] [--check | --write] [--vibe]
vibe-lang test [--update] [--live]
```

`fmt` formats the given files, or every language file of the project. By default it prints a diff of what would change. `--check` exits 1 when a file would change, `--write` rewrites the files, and `--vibe` also formats the host text with `formatSource` from `vibelang/format`, keeping the definition's literal rewrites (such as `1.5 ether`) as written; host text that `formatSource` cannot read is reported, counted in the summary, and makes `fmt` exit 1. Files with errors are reported and left alone.

`test` lowers and checks every file in `examples/` and every `test/cases/*<extension>` file, and compares each with `test/cases/<name>.golden.json` (`{ lowered, declarations, diagnostics }`). A missing or different golden fails with a diff; `--update` writes the goldens. Then the `tests` hook of every installed kit extension runs (the replay extension replays each recorded example), and any failing step fails the command. `--update` and `--live` are passed to those hooks. The exit code is 1 when anything failed.

## Compiler diagnostic codes

`codes/vibe-codes.json` lets `vibe-lang explain` explain compiler codes as well as kit and rule codes:

```sh
vibe-lang explain EK4402
vibe-lang explain TS2322
```

It is generated from three files in the repository: `docs/design/inventory/lint-codes.json` (the imported lint rules), Appendix B of `docs/design/src/900-appendices.md` (the other `EK` codes, including retired ones) and TypeScript's `typescript/tsc/internal/diagnostics/diagnosticMessages.json`. TypeScript publishes only a message template for each of its codes, so a `TS` entry has that template and its category.

```sh
node packages/lang-dev/scripts/vibe-codes.mjs --write   # regenerate
node packages/lang-dev/scripts/vibe-codes.mjs --check   # exit 1 when the table is stale
```

License: Apache-2.0.
