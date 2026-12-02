# vibelang-lang-skill

Generated SKILL.md files for languages built with the VibeLang language kit, the checker that keeps fenced examples honest, `skills get`, and the two authoring skills.

This package is private (version 0.0.1) and is not published yet. It is one of the twelve packages of the language kit; see `packages/lang-cli` for the `vibe-lang` command.

## Commands

The `vibe-lang` bin loads this package's extension (`vibelang-lang-skill/ext`):

```sh
vibe-lang skill                      # print the generated SKILL.md
vibe-lang skill --write              # write generated/skills/<name>/SKILL.md
vibe-lang skill --check              # check the committed skill: fresh (LK0402), every block, its token budget
vibe-lang skill --check README.md    # check the blocks of hand-written pages (a page stamped as this skill keeps its budget)
vibe-lang skill --check --lint       # also apply the SK lints of the write-language-skill skill
vibe-lang skill --check --lint --json  # the same as JSON: every block's status and diagnostics, and the lint findings
vibe-lang skills get <name> [--json] [--allow-mismatch]
vibe-lang skills list
```

`vibe-lang build` runs the `skill` generator, so the registry field of the language's `package.json` names the skill.

Without file arguments, `skill --check` checks the committed `generated/skills/<name>/SKILL.md`: it fails when the file differs from a fresh generation (LK0402), when a block fails (LK0501 to LK0504) or when it is over budget (LK0503). Before the first `vibe-lang build` there is no committed file, so a fresh generation is checked instead.

## The generated skill

`generated/skills/<name>/SKILL.md` has front matter, a summary, `## Forms` (a synopsis, the keys and one checked example per form; one record example also shows its lowering, and every other emission mode shows its own), `## Literals` for a language with rewrite rules, `## Enums`, `## Rules`, `## Commands` (the kit's command table plus the definition's `cli.commands`), `## Don'ts` and a stamp:

```
<!-- vibe-lang skill <name>@<version> hash:<definition hash, 12 hex> vibelang:<version> kit:<version> text:<sha256 of the page without the stamp, 12 hex> -->
```

Examples are pinned in the definition (`skill.examples`) or harvested: the shortest declaration of the form under `examples/` that checks clean, with the declarations it references. A pin is type-checked like any other example: one that is missing or does not check clean is not used, the build prints a warning and `skill --lint` reports `SK03`. Examples are never made up. Over the budget (`skill.budget`, default 3000 tokens, o200k_base) is `LK0503` with a per-section table; nothing is trimmed.

## Checked blocks

`checkMarkdown` checks every fence of a Markdown page and reports at Markdown lines:

| Block | Check |
| --- | --- |
| The language (its name or extension) | Lowered with `lowerFile` and type-checked with the published compiler (`LK0501`) |
| `vibe` | Type-checked; with `// lowered`, every line must appear, in order, in the lowering of the language block above (not checked when the block above is in another language) |
| `sh`, `bash`, `console`, unlabelled | Lines that start with the bin or `vibe-lang` must name a command, subcommand and flags of the command table or of the definition's `cli.commands` (`LK0504`) |
| `ts language.ts` | Must be a valid definition |

Directives on the first lines of a block: `// continues`, `// expect-error: CODE`, `// lowered`, `// file: name`, `// fragment`. A page that must show examples and has no checked block is `LK0502`.

## `skills get`

`skills get <name>` prints, in this order of precedence: one of the authoring skills (`write-language-skill`, `codebase-to-language`), `vibelang` (the SKILL.md of the `vibelang` package installed in the working directory; where none is installed it exits 2 and says so, and `skills list` leaves it out), or an installed language's skill. A language's skill exits 3 with `LK0403` unless `--allow-mismatch` is given when its stamp names another definition hash, when its text no longer matches the digest in its stamp (the `text:` field: the skill was edited by hand), or when its language does not accept the installed compiler version.

## The authoring skills

- `skills/write-language-skill/SKILL.md`: what is generated, how to pin examples and phrase don'ts, the token budget, and the lints `SK01` to `SK06`.
- `skills/codebase-to-language/SKILL.md`: convert a codebase by writing its ontology first, adding forms where they save tokens, and porting an existing superset lowerer as code-bearing forms pinned by a differential.

Their examples are written in the two fixture languages of the kit's tests, a tweet language and a slice of eth-lang. Each fixture checks its own fences and skips the other's, so `vibe-lang skill --check <page>` passes on both skills in either.

License: Apache-2.0.
