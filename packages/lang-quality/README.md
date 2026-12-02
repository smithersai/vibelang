# vibelang-lang-quality

The generated quality suite of the VibeLang language kit. Everything is derived from a language's definition; nothing
is written by hand per language.

This package is private (version 0.0.1) and is not published yet. It is one of the twelve packages of the language
kit; see `packages/lang-cli` for the `vibe-lang` command. License: Apache-2.0.

## Commands

The commands come from `vibelang-lang-quality/ext`, each equal to its row of the kit's command table:

```sh
vibe-lang quality [--seed <n>] [--executions <n>] [--json]   # fuzzing, properties, seeded defects, replays; exit 1 on any failure
vibe-lang bench [--rounds <n>] [--json]                      # best of N rounds of parse, lower and check over examples/ and corpus/
vibe-lang defects [--write <dir>]                            # one seeded defect per rule code, mutation kind and literal rule
vibe-lang eval-file [--write <dir>]                          # the generated agent eval and its cases
```

With this package installed, `vibe-lang explain <rule code>` also prints a failing and a passing program for the rule.

## What `quality` runs

- **Parser fuzzer** (`Experimental.Fuzz` from `vibelang-runtime`, always with an explicit execution count). Target
  `parser` feeds mutated sampled programs and raw text (from `src/atoms.json`) to `parse`, `lower` and, for a
  code-bearing language, `lowerAsync` with scripted loaders, and checks that none throws, that every diagnostic and
  declaration offset is in range, that segments are ordered and do not overlap, and that the lowered text has the
  source's line count. Inputs use a string codec, so a saved failure replays as a value.
- **Scanner and structure property.** Target `structure` (twice the executions) builds programs from tagged atoms
  (strings, comments, template literals, regular expressions and division holding braces, quotes and header-like
  text) around sampled declarations, some without their optional body, some with a comment after or inside them.
  Every declaration's line and the class of every inserted character are known by construction; each sampled
  declaration is classified by `runs` on its own text (D26: the scanner is the only classifier). `runs` on the whole
  program and the parser must agree exactly, so the text around a declaration may not change how it is read.
- **Corpus.** Both targets keep what they learn in a file-backed `Fuzz.Store` under `test/corpus/fuzz/` of the
  language (one JSON file per entry), so failures stay as regression inputs.
- **Lower-then-typecheck.** Sampled programs, edited until every rule holds, are lowered and type-checked together in
  one `checkVirtual` invocation, which must report nothing (a lowering the compiler cannot parse shows up there as
  TS1xxx diagnostics).
- **Format.** With `vibelang-lang-dev` installed, `formatProgram` is idempotent and keeps declarations and field
  states, on sampled and structured programs.
- **Position round trip.** For every lowered offset in a segment whose two sides have equal length, mapping to the
  source, back to the lowered text and to the source again returns the same source offset. (Mapping a lowered offset
  out and back can land on another copy of the same source text: the kit emits a declaration's name twice, as the
  constant and as its `name` field, and both map to the name in the source.)
- **Seeded defects** (`seededDefects`, also used by `explain` and `defects`), checked with the real `check`: each
  base reports nothing and each mutant reports only its expected code.
- **Replays.** With `vibelang-lang-dev` installed, every example that has a recording under `test/replay/` replays
  to its recorded stdout.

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
`test`, `files`, `reference`), the defective program, the reference program and a check script.

## The agent eval

`evalFiles(loaded)` returns `<name>.eval.vibe` and `<name>.eval.cases.json`. The eval file is an
`Experimental.Eval.suite` whose cases are the seeded defects, whose target asks a `LanguageModel` for the repaired
program, and whose scorer gives 1 when the answer checks clean, with a gate of `min: 1`. It imports its cases as JSON,
so the project that type-checks it needs `resolveJsonModule`. `vibelang eval` replays the recording beside it and
calls no model; recording against a model needs a `live` export.

The package's own tests exercise it without a model: the eval file type-checks with the published compiler, a
recording is made with `Test.record` over a scripted `LanguageModel` that answers each case with its reference
program, `vibelang eval --update` writes the baseline from that replay, `vibelang eval` exits 0, and after one
recorded answer is changed to the defective program it exits 1.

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
