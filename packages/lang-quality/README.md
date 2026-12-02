# vibelang-lang-quality

The generated quality suite of the VibeLang language kit. Everything is derived from a language's definition; nothing
is written by hand per language.

This package is private (version 0.0.1) and is not published yet. It is one of the twelve packages of the language
kit; see `packages/lang-cli` for the `vibe-lang` command. License: Apache-2.0.

## Commands

The commands come from `vibelang-lang-quality/ext`, each equal to its row of the kit's command table:

```sh
vibe-lang quality [--seed <n>] [--executions <n>] [--programs <n>] [--json]  # fuzzing, properties, seeded defects, replays; exit 1 on any failure
vibe-lang bench [--rounds <n>] [--json]                       # best of N rounds of parse, lower and check over examples/ and corpus/
vibe-lang defects [--write <dir>]                             # one seeded defect per rule code, mutation kind and literal rule
vibe-lang eval-file [--write <dir>] [--model <seat>] [--record]  # the generated agent eval, its cases and its reference recorder
```

With this package installed, `vibe-lang explain <rule code>` also prints a failing and a passing program for the rule.

## What `quality` runs

- **Parser fuzzer** (`Experimental.Fuzz` from `vibelang-runtime`, always with an explicit execution count). Target
  `parser` feeds mutated sampled programs and raw text (from `src/atoms.json`) to `parse`, `lower` and, for a
  code-bearing language, `lowerAsync` with scripted loaders, and checks that none throws, that every diagnostic and
  declaration offset is in range, that segments are ordered and do not overlap, and that the lowered text has the
  source's line count. Inputs use a string codec, so a saved failure replays as a value.
- **Scanner and structure property.** Target `structure` (twice the executions) puts sampled declarations, some
  without their optional body, some with a comment after or inside them, between host statements made by the scanner
  fuzz test's own generator (`vibelang-lang/scan-gen`: strings, comments, template literals with holes, regular
  expressions and division holding braces, quotes and the language's header line `<keyword> Fake9 {`). A statement
  that starts with a regular expression gets a `;` first: after `thought T "x"` a line starting with `/` divides, as
  it would in JavaScript.
  Every declaration's line and the class of every inserted character are known by construction; each sampled
  declaration is classified by `runs` on its own text (D26: the scanner is the only classifier). `runs` on the whole
  program and the parser must agree exactly, so the text around a declaration may not change how it is read.
- **Corpus.** Both targets keep what they learn in a file-backed `Fuzz.Store` under `test/corpus/fuzz/` of the
  language (one JSON file per entry), so failures stay as regression inputs.
- **Lower-then-typecheck.** Sampled programs (6, or `--programs <n>`), edited until every rule holds, are lowered; each
  lowering must parse with the published compiler's `--estree` (the fast parse oracle), and all of them are then
  type-checked together in one `checkVirtual` invocation, which must report nothing.
- **Format.** With `vibelang-lang-dev` installed, `formatProgram` is idempotent and keeps declarations and field
  states, on sampled and structured programs.
- **Position round trip.** `toLowered(toSource(p)) === p` for every lowered offset `p` in a segment whose lowered text
  is a verbatim copy of its source text. A source span emitted more than once (a declaration's name, as the constant
  and as its quoted `name` field) maps to its verbatim copy, the constant. In the other segments (an emitted key, a
  quoted name), `toSource(p)` lies inside the segment's source span.
- **Seeded defects** (`seededDefects`, also used by `explain` and `defects`), checked with the real `check`: each
  base reports nothing and each mutant reports only its expected code.
- **Replays.** With `vibelang-lang-dev` installed, every example that has a recording under `test/replay/` replays
  to its recorded stdout. When no example has a recording, `replays` is listed as not run rather than passing with
  nothing checked; record one with `vibe-lang replay <example> --record --live`.

## Seeded defects

`seededDefects(loaded)` is pure and synchronous. It reads each rule three-valued with the ontology checker's own
interpreter (`evaluatePredicate` of vibelang-lang-ontology, design 9.3), and edits sampled programs until a predicate comes out the way it needs: an edit sets a field's value
(an enum word, a number on the right side of a bound, a string or template literal of the definition's text, found
by `runs`, that matches a `matches` rule), removes optional statements, points an unset reference at a declaration
of its type, or adds a pattern record whose parts satisfy the predicate's leaves. A reference only ever names an
earlier declaration, because each one lowers to a `const`: when the only declaration of the type comes later, it is
moved up, provided its text names nothing declared from the referencing one on. For each rule code it finds a program where every rule
holds and the rule is exercised, then breaks exactly that rule. For each syntactic mutation kind it mutates a clean
program with `mutateProgram`. For each literal rule that can reject a token (a `unit` rule, or a `match` rule with a
hook), it adds one host line with a token the rule accepts, and one it rejects (`LK0110`).

`defects --write <dir>` writes one task per defect in the shape of an agent-eval task: `task.json` (`prompt`,
`test`, `files`, `reference`), the defective program, the reference program and a check script. The check runs
`check` with the project's own `vibelang-lang-cli`, else with a `vibe-lang` on `PATH`; with neither it says so and
exits 2, so a missing checker is not read as a failed repair.

## The agent eval

`evalFiles(loaded, { model })` returns `<name>.eval.vibe`, `<name>.eval.cases.json` and `<name>.eval.record.mjs`. The
eval file is an `Experimental.Eval.suite` whose cases are the seeded defects, whose target asks a `LanguageModel` for
the repaired program, and whose scorer gives 1 when the answer checks clean, with a gate of `min: 1`. It exports
`live = Experimental.Model.use("<seat>")`, the model `vibelang eval --live` asks (`--model <seat>`, default
`anthropic:claude-sonnet-5-5`), so a run against a model needs no edit. It imports its cases as JSON, so
`eval-file --write <dir>` also writes `<dir>/tsconfig.json` (extending the language's own, with `resolveJsonModule`,
including `*.eval.vibe`) when the directory has none.

`vibelang eval` replays the recording beside the eval file and calls no model, and fails without a baseline.
`eval-file --write <dir> --record` makes both with no model and no credentials: `<name>.eval.record.mjs` runs the
suite once under `Test.record` over a scripted `LanguageModel` that answers each case with its reference program
(every case scores 1; calls the recording already holds are replayed), then runs `vibelang eval --update`. A real
model's answers replace it through `vibelang eval --live`.

The package's own tests run that command on both fixtures, type-check the eval file with the published compiler,
check that `vibelang eval` exits 0, and that it exits 1 after one recorded answer is changed to the defective program.

## The fuzzer control

The tests aim the `structure` fuzzer at fucorytweetlang's hand-written lowerer (found at `LANG_KIT_TWEET_REPO`, else
`../../roninjin10/fucorytweetlang` from the repository root), which is read and never written. A finding is classed
by removing one kind of masked text and lowering again: braces inside strings (`brace-in-string`), comments
(`comment-context`), braces inside template text (`template-context`). Two builds are fuzzed: its
`dist/compiler/Lower.js` as it is on disk, and `src/compiler/Lower.vibe` at commit `4187840`, before its outer scanner
masked strings and comments, compiled in a scratch project by the published compiler's Node loader.

## API

`vibelang-lang-quality`: `seededDefects`, `runQuality`, `passed`, `bench`, `evalFiles`, `fuzzParser`, `fuzzStructure`,
`structured`, `fileStore`, and the sampler. `vibelang-lang-quality/sample` (browser-safe, imports only `vibelang-lang`):
`sampleProgram`, `mutateProgram`, `KINDS`, `rng`. A code-bearing form is sampled with fixed island text, the first
backticked example in each code field's `doc`; a reference inside such an example names a declaration sampled
earlier, and a form whose code field has no example is listed in `skipped`. Types are in `index.d.mts` and
`src/*.d.mts`.
