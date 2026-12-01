# vibelang-lang-grammar

Grammar export for the VibeLang language kit: a Lark grammar for constrained decoding (with a manifest of what it does not enforce), a standalone tree-sitter grammar and a TextMate grammar, all derived from one language definition.

This package is private (version 0.0.1) and is not published yet. It is one of the twelve packages of the language kit; see `packages/lang-cli` for the `vibe-lang` command.

## Use

```sh
vibe-lang grammar --lark                      # the Lark grammar of the forms profile
vibe-lang grammar --lark --manifest           # what that grammar does not enforce
vibe-lang grammar --lark --profile form:voice # one declaration of one form
vibe-lang grammar --lark --scope examples/shower-thought.tweet   # closed world: references are those names
vibe-lang grammar --tree-sitter
vibe-lang grammar --textmate
vibe-lang build                               # writes all of them under generated/
```

`build` writes `generated/<name>.lark`, `generated/<name>.lark.manifest.json`, `generated/tree-sitter/{grammar.js,tree-sitter.json,queries/highlights.scm,queries/injections.scm}` and `generated/syntaxes/<name>.tmLanguage.json`, each with the generated-file notice, and the registry field names them.

From code: `larkGrammar(language, { profile, scope, exactLimit })` returns `{ text, manifest }`; `treeSitterGrammar(language)` returns the four files by path; `textmateGrammar(language)` returns the grammar object; `kitVerdict(language, source, options)` is the kit's verdict the differential compares with.

## The Lark grammar

- Written in llguidance's Lark dialect (`%llguidance {}`). `NAME` subtracts the form keywords and header words (`/[A-Za-z_$][A-Za-z0-9_$]*/ & ~/(voice|tweet|...)/`), so a declaration or a reference is never named like a keyword.
- Whitespace is explicit, so tokens split where the kit's parser splits them: two word-like tokens (a word, or a number written after a word) need a blank or a comment between them; anything else may touch (`about"x"`, `slop<=-1`). Statements end at a line break or `;`.
- Strings in all three quote styles (a template literal with a `${ }` hole is refused, as the kit refuses it), `//` and `/* */` comments anywhere a blank may stand.
- Profiles: `forms` (declarations, comments and blank lines; host text is outside it) and `form:<id>` (exactly one declaration of that form).
- `scope`: each reference becomes one of the listed names of its type; a type the scope does not list cannot be written.
- Exact groups: a form with at most `exactLimit` (default 6) non-repeat fields gets its required and at-most-once constraints in the grammar, by subset construction over the fields written so far. Larger forms are listed in the manifest.
- Code-bearing forms: islands are opaque balanced text, a foreign body is a balanced block listed as `foreign`, and a form emitted by a hook is left out and listed as `hook`.

The manifest (`GrammarManifest`) lists every constraint the grammar leaves to the kit: at-most-once and required fields of large forms, references (unless scoped), declaration-name uniqueness, rules, int values whose fraction rounds away in floating point, host text and code.

## The differential

The grammar is tested against the kit in two parts, so the test is never vacuous.

1. With the engines, on a machine with Python 3:

   ```sh
   sh packages/lang-grammar/scripts/grammar-venv.sh
   packages/lang-grammar/.cache/venv/bin/python packages/lang-grammar/scripts/grammar-differential.py --write
   ```

   The venv holds `lark==1.3.1` and `llguidance==1.3.0`. Over sampled programs, syntactic mutants, byte-level mutants, the fixture's own files and hand-written edge cases, the kit's verdict, lark (Earley) and llguidance (a byte tokenizer) must agree in both directions, for three grammars (the forms profile, `form:voice`, and a scoped one). The run writes `test/cases/grammar/differential.json` with the grammar's sha256, the engine versions and every input with the three verdicts and, for a rejected input, the first byte llguidance refused. It exits 1 on any disagreement and 3 when an engine is missing, and then writes nothing. lark 1.3.1 does not read llguidance's `&` and `~` operators, so for lark alone the script drops the `%llguidance` line and rewrites each subtraction as the equivalent negative lookahead.

2. Without Python (`test/grammar-differential.test.mjs`, run by `test/run.sh`): the regenerated grammars must hash to the committed sha256 values, and the kit's verdict on every committed input must equal the committed verdicts. A grammar or parser change fails there until part 1 is re-run and the file committed.

The kit's verdict is the parser's errors minus what the manifest lists as not enforced, with the profile's own limits: host text may hold only blanks and closed comments, no reserved word is a name or reference, references are inside the scope when one is given, and `form:<id>` holds exactly one declaration.

## Tree-sitter and TextMate

The tree-sitter grammar is standalone: one rule per form (the keyword token includes an optional `export`), statement rules from the fields, and host text as opaque `passthrough` lines that `queries/injections.scm` injects as `vibe` (combined). Islands and code blocks are `passthrough` too; a foreign body is a `foreign` node with no injection. Known limit: a form keyword at the start of a line inside a host function body is parsed as a form, because the grammar does not track bracket depth as the kit's parser does.

The TextMate grammar is `source.<name>`: the forms (keyword, name, keys, enum words, strings, numbers, comments) with TypeScript scope names, followed by `source.vibe` for everything else.

License: Apache-2.0.
