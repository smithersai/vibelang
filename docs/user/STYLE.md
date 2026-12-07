# Writing the VibeLang user docs

These docs mirror the Effect 4 documentation page for page: same sections, order and topics (see `inventory.md`). Every page is original writing about VibeLang. Read the upstream page to learn what it covers; never copy its prose or code (see `ATTRIBUTION.md`).

## Sources of truth

1. The accepted VIPs in `docs/design/vips/` win every conflict. Nothing is part of the language unless a VIP adds it.
2. `docs/design/src/`, the spec, rewritten from the VIPs, one file per chapter. Chapter numbers change; refer to topics.
3. `docs/design/history/`, the previous specification and its decision log (`DECISIONS.md`). Use these archives for historical context. Confirm current tool names and diagnostic codes against the compiler and [Appendix B](../design/src/900-appendices.md#appendix-b-diagnostics).
4. Effect’s API at the version pinned in `packages/runtime/package.json`. Check each Effect name against that version.

## The language

Read the VibeLang skill, `packages/compiler/skills/vibelang/SKILL.md`: every form, rule and idiom on one page, current through the newest decision. Use the accepted VIPs, specification, and compiler checks above to resolve discrepancies.

- Calling an Effect function builds a program. Use `try` in effect code to run it.
- Declare a service with `service`, request it with `const users = try Users`, and run a member with `try users.find(id)`. Build implementations with `Layer.effect` or `Layer.succeed`.
- A plain `catch` handler maps an expected failure to a value. Use `catch effect` when the handler runs Effects or fails with `throw`.
- Use `Effect.try` for foreign calls that may throw, `tryPromise` for promises, and services and layers for platform access.
- Use `for try (const item of stream)` to consume a Stream in effect code.
- Put compiler settings under `"vibe"` in `tsconfig.json`, or use `vibe.config.json`.
- Explain any VibeLang advisory that a comparison example intentionally triggers. Keep network examples compile-checked and omit `// run:`.


## Voice

- Write for a developer learning VibeLang. Serve readers who know Effect with a short "Coming from Effect" section at a page's end, not a comparison on every line.
- Plain, concrete, active sentences in second person and present tense. Lead with what the reader gets or does, show code first, then explain in two to five sentences. Keep paragraphs to four sentences or fewer.
- Verify every symbol, flag, command, path, and count against source before writing. Cut unverifiable claims ("fast", "80% of the benefit").
- No em dashes or en dashes in prose, no hedging ("might", "could potentially"), no intro padding ("This page explains", "In this section"), no negative parallelisms ("not just X, but Y"), no filler ("simply", "just", "easily", "actually"), and no marketing words ("seamless", "powerful", "robust", "effortless", "crucial", "out of the box", "superpower").
- One Diataxis type per page (tutorial, how-to, reference, or explanation). Keep one home per explanation and link to it instead of repeating pitches across pages.

## Page template

```md
# Page title

One paragraph: what this is and when you use it.

## A section per topic in the stub's topic list

Example first, then two to five sentences.

## Coming from Effect        (optional)

- Use `effect { … }` for the Effect built by `Effect.gen(function* () { … })`.
```

VibeLang code uses the `vibe` fence. Real TypeScript uses the `ts` fence and starts with `// TypeScript (.ts)`; Effect TypeScript shown for comparison uses `ts effect`. Name a file in a first-line comment when it matters (`// main.vibe`, `// vite.config.ts`); its extension matches the fence. After a function, show the inferred contract as a comment when it teaches something: `// User!UserNotFound!Users`.

## Tested output

Show exact stdout with an `output` fence immediately after a runnable `vibe` or checked `ts` block (blank lines between are allowed), or with one `// Output: text` line per stdout line inside the block; an empty `// Output:` asserts no stdout. Don't combine the two forms. `out` and `text` fences are display-only.

`bun docs/tools/check-snippets.ts --run` runs these examples. Use an explicit top-level runner for a standalone program. For a function excerpt, add a header comment such as `// run: try Console.log(greet("Ada"))`: the checker runs that expression in a VibeLang entry function with the excerpt's declarations in scope. Use `Console.log` for stable output. Match spaces and line order exactly; only line endings and one final newline are normalized. Marked `@effect/vitest` examples run in Vitest, where an empty output marker checks that their assertions pass silently. Keep examples deterministic and under ten seconds. See [the checker conventions](../tools/README.md#running-examples).

Every output a page shows comes from code the reader can see. Publication turns a `// run:` header into a visible `// Run in an effect function:` comment (`// Run:` in a `ts` block) above the block's first `// Output:` line, or at its end when an `output` fence follows, and drops empty `// Output:` markers. Write the run statements as a reader would: name the layers, test clocks and fixtures that make the output true, and make each fixture the run uses a block on the page. `docs/tools/published-run-lines.test.ts` fails when a published page or Markdown copy hides a run line.

## Pages about APIs that do not change

Many modules work exactly as in Effect: `Option`, `Chunk`, `HashMap`, `Duration`, `DateTime`, `BigDecimal`, `Equal`, `Hash`, `Order`, `Schedule`, most of `Schema`, and more. Say so in the first paragraph ("`Duration` works in VibeLang exactly as in Effect.") and show VibeLang usage, where building a value is a plain call and only Effect-returning functions run.

## When the spec has no answer

Write the answer most consistent with the rules above, and mark it with a block quote: `> **Proposed.** …`. If no consistent answer exists, write `> **Not designed yet.** <the precise question>`. Record unresolved questions with the page path in the issue or review. Keep drafting and process history outside the public source tree.

Keep checkout-only migration guidance in the [contributor migration guide](migrate-flow.md).

## Token counts

`vibelang-features/117-token-counts.md` publishes each page's token count. After changing any page, the skill or the decision log, run `bun docs/tools/token-counts.ts --write`; `--check` fails until you do.
