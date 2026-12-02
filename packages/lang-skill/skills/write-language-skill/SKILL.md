---
name: write-language-skill
description: "Keep the generated SKILL.md of a VibeLang language kit language accurate and small: pin examples, phrase don'ts, stay under the token budget and keep every fenced block checked. Use when `vibe-lang skill --check` fails, a skill is over budget, or a language's examples or don'ts change."
---

# Write a language skill

A language built with the VibeLang language kit has a generated skill: `generated/skills/<name>/SKILL.md`. `vibe-lang build` writes it from the definition (`language.ts`), the command table and the programs under `examples/`. You change the skill by changing those sources, never the file.

## What is generated

- Front matter (`name`, `description`) and a two-sentence summary from the definition's `doc`.
- `## Forms`: per form a synopsis, its keys, and one example that the checker lowers and type-checks. One record example also shows its lowering.
- `## Literals` (only with `rewrite`): each rewrite rule with an example found in `examples/`.
- `## Enums`, `## Rules` (each rule's code and message, and each action), `## Commands` (the kit's command table plus the definition's `cli.commands`), `## Don'ts`.
- A stamp: `<!-- vibe-lang skill <name>@<version> hash:<definition hash> vibelang:<version> kit:<version> text:<page digest> -->`. `vibe-lang skills get <name>` refuses a skill whose stamp does not match the installed language, or whose text was edited after generation (exit 3, LK0403).

SK02: never edit the generated file. A stamped page that differs from fresh generation fails the lint. Rebuild instead:

```sh
vibe-lang build
vibe-lang build --check
vibe-lang skill --check --lint
```

## The `skill` block of the definition

```ts language.ts
import { defineLanguage } from "vibelang-lang"

export default defineLanguage({
  kit: 1,
  name: "greeter",
  extension: ".greet",
  doc: "Greet people by name.",
  runtime: { module: "greeter", dev: "./src/index.vibe" },
  forms: {
    greeting: { type: "Greeting", fields: { to: { type: "string", required: true }, times: { type: "int", default: 1 } } },
  },
  skill: {
    budget: 1200,
    examples: { greeting: "examples/hello.greet#Hello" },
    donts: ["Do not write `to Ada`; the name is a quoted string."],
  },
})
```

- `budget`: tokens (o200k_base). Default 3000. Over budget is LK0503 with a per-section table; nothing is trimmed.
- `examples`: form id to `path#Declaration`. Unpinned forms get the shortest declaration of that form under `examples/` that checks clean, with the declarations it references.
- `donts`: extra don'ts, after the ones the kit derives.

## Examples

SK03: a pinned example must name an existing file and a declaration of that form that checks clean (an unclean pin is not shown). SK04 (a warning): every form needs an example, pinned or harvested; a form without one is shown with its keys only.

Pin the smallest real declaration that shows the form's keys. Prefer an example whose references are already shown by an earlier form: later examples continue the earlier blocks, so shared declarations are printed once. A long pinned example is the most common reason a skill goes over budget.

Hand-written pages are checked the same way. A language block is lowered and type-checked; directives on its first lines change that:

- `// continues`: the previous language block of the page is prepended.
- `// expect-error: CODE`: the block must fail with that code.
- `// lowered` (on a `vibe` block): every line must appear, in order, in the lowering of the language block above.
- `// file: name`: the virtual file name.
- `// fragment`: not checked. SK06: a skill must not contain fragments.

```tweet
voice Ada {
  about "Writes compilers."
  never "hashtags", "emoji"
}
```

```tweet
// expect-error: LK0102
voice Bob {
  about "Ships on Fridays."
  never hashtags
}
```

Shell blocks are checked too: a line that starts with `vibe-lang` or the language's bin must name a command, subcommand and flags of the command table or of the definition's `cli.commands` (LK0504).

## Don'ts

SK05: each entry of `skill.donts` starts with "Do not", shows the wrong text in backticks, and says what to write instead. One don't per mistake you have seen; the kit already adds unquoted list items, repeated keys, unknown keys and every rule's message.

## Front matter

SK01: the page starts with front matter that has `name` and a `description` of at most 1,024 characters. The generated description names the extension and the definition's `doc`; improve it by improving `doc`.

## Staying under budget

When `vibe-lang skill` reports LK0503, read the per-section counts, then in this order: pin a shorter example, shorten long `doc` strings, merge don'ts that say the same thing, and only then raise `skill.budget` on purpose.

## Commands

```sh
vibe-lang skill
vibe-lang skill --write
vibe-lang skill --check
vibe-lang skill --check README.md --lint
vibe-lang skill --check --lint --json
vibe-lang skills get tweet-fixture --json
vibe-lang skills list
```
