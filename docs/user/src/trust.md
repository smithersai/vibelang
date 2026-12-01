# Why we trust Vibe works

Vibe is TypeScript for agents: it compiles `.vibe` files to plain TypeScript that runs on Effect. This page lists the evidence that the compiler does what the specification says: 4,177 acceptance cases, 3,727 Go test functions, 936 fuzz targets, formal models of ten properties, comparisons against stock TypeScript and Effect, package tests, a release rehearsal on three operating systems, 17 example projects, and four open-source projects whose Effect code was converted to Vibe. It also lists what the evidence does not cover.

Each count that was measured in the repository has the command that produced it. Each command runs from the repository root unless it says otherwise. A result that this page quotes from a migration record, an issue, or a CI run is labelled as quoted and names its source.

The counts and results were measured on December 1, 2026, at commit `49a44436bb26`, the tree prepared for the alpha release, on a Linux x64 machine with 4 CPUs and 12 GB of memory. The compiler at that commit reports version 0.0.15. Some suites fail at this commit. This page reports the failures as measured.

## Evidence at a glance

The following table summarizes each kind of evidence. "Result" is the outcome of the run on the measurement machine, unless the row names another source.

| Evidence | Size | What one item checks | Result |
| --- | --- | --- | --- |
| [Acceptance cases](#acceptance-cases) | 4,177 cases | One program: its diagnostics, its output, or its emitted files | 4,144 pass, 12 fail, 21 are pending (expected failures with a named reason) |
| [Go tests](#go-tests) | 3,727 test functions in 8 packages | One compiler behavior, from Go | Without `vibelangfuzz`: 1,865 pass, 9 fail, 11 skipped. `vibelangfuzz` is in the next row. |
| [Fuzz targets](#fuzz-targets) | 936 targets, 24,757 saved inputs | One property over generated programs | @@FUZZ_SUMMARY@@ |
| [Formal models](#formal-models) | 10 models: 6 of open proposals, 4 of the ahead-of-time compiler | One property of a model, proved by a solver or a proof checker | All checked: Z3 answers `unsat` to all 44 queries, Lean accepts the 6 files, and the 4 compiler theorems pass Z3 and Dafny |
| [Comparisons with stock TypeScript and Effect](#comparisons-with-stock-typescript-and-effect) | 429 declaration twins, 198 cases with a stock runner | The same program written both ways gives the same types and the same result | @@CMP_SUMMARY@@ |
| [Package tests](#package-tests) | 645 test files in 8 packages | One behavior of an npm package | @@PKG_SUMMARY@@ |
| [Release rehearsal](#release-rehearsal) | 3 operating systems | Install from packed tarballs, then build, start, test, lint, and format a new project | Quoted: the newest GitHub Actions run on `main`, on November 30, 2026, succeeded on all 3 |
| [Example projects](#example-projects) | 17 projects | Each project passes the checks that the example script lists for it | 17 of 17 pass their listed checks. 15 run a Vitest suite, 7 also make a production build, and 8 compare program output with a fixture |
| [Migrated projects](#migrated-projects) | 4 projects, 13,743 `.vibe` and `.vibex` files | The project's own tests pass on the converted code | @@MIG_SUMMARY@@ |
| [Specification review](#specification-review) | 4 reviewers | Each reviewer grades the whole specification A- or better | Quoted: passed October 29, 2026 |

## Acceptance cases

An acceptance case is a directory under `typescript/vibelang/cases/` that holds a `tsconfig.json` and one small Vibe project. The harness `typescript/vibelang/harness.mjs` compiles each case with the compiler built from the checkout, and decides the case's kind from its sources.

| Kind | Cases | The case passes when |
| --- | --- | --- |
| Failing | 1,696 | The first line of a source is `// expect: <codes>`, and the error codes that the compiler reports are exactly the listed codes. The harness does not run the program. |
| Runner | 1,152 | The case has a `run.mjs`. The harness runs it, the script exits with code 0, and what it prints equals `expected/stdout.txt`. |
| Runnable | 1,122 | A source has a line `// expect-result: <json>` and exports `main()`. The harness runs `main()` under Node.js, and the JSON of its success value equals `<json>`. |
| Output only | 92 | The compiled `out/main.js` prints exactly `expected/stdout.txt`. |
| Twin only | 57 | The case has a `typescript/` twin and nothing to run. The declarations of the two versions are identical. |
| Clean only | 58 | The first line of a source is `// expect-clean`, and the case compiles without errors. |

Each case is counted once, in the first row that applies, which is the order in which the harness reaches the checks. 27 of the runner cases also have an `// expect-result` line. The harness runs their `run.mjs`, and compares the result when the case has no `expected/stdout.txt`. Every case that is not a failing case must compile without errors, and a runner must exit with code 0 even when its output matches.

The harness reads the kind from the sources, not from the directory name. 1,731 case directories end in `.fail`, and 1,680 of them are failing cases. The other 51 test a rejection that is not a compile error of the case itself: 26 are runner cases whose `run.mjs` compiles rejected programs or runs a command that must fail, 16 are clean-only cases that pin a warning in `expected/diagnostics.txt`, 8 are output-only cases, and 1 is a runnable case. 16 failing cases have no `.fail` suffix.

A case can add the following assertions:

- `expected/diagnostics.txt` (549 cases) lists every diagnostic with its file, line, column, and code, in the compiler's order. The case passes only when the compiler reports exactly that list.
- `expected/messages.txt` (256 cases) lists text that must appear in the compiler's messages.
- Any other file under `expected/` (158 cases) must equal the file at the same path in the compiler's output. These files hold the emitted JavaScript or declarations.
- A `typescript/` directory (429 cases) holds the Effect TypeScript that the `.vibe` sources replace. See [Comparisons with stock TypeScript and Effect](#comparisons-with-stock-typescript-and-effect).

A case with a `pending` file (21 cases) names a rule that the compiler does not enforce or a feature that it lacks. The harness runs the case and reports a failed expectation as `pending` instead of `FAIL`. A pending case that passes is reported as `XPASS` and fails the run, so a `pending` file cannot outlive the fix.

### Example of a failing case

The case `vip74-schema-data-exhaustive.fail` checks that a `match` over a `schema data` type must handle every variant. Its whole source is:

```text
// expect: EK4701
export schema data Shape {
  Empty
  Circle { readonly radius: number }
  Rect { width: number; height: number }
}

export function area(s: Shape): number {
  return match (s) {
    when { _tag: "Empty" }: 0;
    when { _tag: "Circle", let radius }: 3 * radius * radius;
  }
}
```

The `match` has no arm for `Rect`. The case passes only when the compiler reports `EK4701` and no other error code.

### Example of a runner case

The case `cov-ch002b-running-native-generator` holds the same program twice: `main.vibe` in Vibe, and `typescript/main.ts` in Effect TypeScript. Its `run.mjs` runs both and compares them:

```text
const observe=async f=>JSON.parse(JSON.stringify(await Effect.runPromiseExit(f())))
assert.deepEqual(await observe(main),await observe(native))
assert.deepEqual(await Effect.runPromise(main()),["native"])
```

The first assertion requires the two programs to end with the same Effect `Exit`. The second requires the Vibe program to produce `["native"]`.

### What the cases cover

Case names start with the feature that they test. The following table lists the ten largest name groups. The groups `cov`, `cov2`, `coverage`, and `cov900` hold cases written from individual sentences of the specification.

| Name prefix | Cases |
| --- | --- |
| `cov` | 307 |
| `match` | 239 |
| `effect` | 157 |
| `cov2` | 148 |
| `service` | 141 |
| `schema` | 126 |
| `do` | 117 |
| `experimental` | 85 |
| `coverage` | 81 |
| `declaration` | 80 |

A case source can cite the rule that it tests in a comment. 566 cases cite one of 34 proposals (VIPs) by file name, and 462 case names start with a VIP number. The proposals with the most citing cases are VIP-7 `match` (59 cases), VIP-40 `module` declarations (56), VIP-1 `effect` and `async` functions (48), VIP-39 `.vibex` (48), and VIP-5 `try` (41). The citations are comments. No tool checks that every rule has a case, so these counts show where the cases are, not that coverage is complete.

### Result

A full run at the measured commit printed the following summary line:

```text
4177 cases: 4137 ok, 19 FAIL, 21 pending, 0 XPASS
```

Seven of the 19 failures had one cause: the machine lacked files that the steps under [Reproduce it yourself](#reproduce-it-yourself) install (the formatter plugin file, stock TypeScript 7.1.0-beta, the dependencies of the bundler packages, and one shared copy of Effect). After those steps, a second run of the same 19 cases printed `19 cases: 7 ok, 12 FAIL, 0 pending, 0 XPASS`. With every prerequisite installed, the result is therefore 4,144 passing cases, 12 failing cases, and 21 pending cases. No single run printed that line: the 4,137 cases that passed the first run were not run again.

In the 12 failing cases, the case and the compiler disagree at this commit. This page does not decide which side is wrong.

| Cases | How the case fails |
| --- | --- |
| `tooling-diag-severity-keys` and its `-options`, `-ownership`, and `-values` variants (4 cases) | The case source writes a type that ends in `!`. The compiler rejects that form with `TS17019`, so the case's own program does not compile. |
| `plain-catch-result-try`, `smithers-flow-binding-nested-handler`, `tooling-config-prelude-off-imports`, `vip4-trusted-predicate-input` (4 cases) | The compiler reports `EK0401` for a call that can throw, such as `JSON.stringify` or `Effect.runSync`, in code that the case expects to compile without that error. |
| `never-stored.fail` | The case expects five `EK1012` errors and three `EK4834` warnings. The compiler reports one `TS17019` error for a trailing `!` in the source and stops. |
| `vip79-defer-sync-throws.fail` | The case expects two `EK7903` errors and two `EK0403` errors. The compiler reports only the two `EK0403` errors. |
| `match-and-not-cover-nothing.fail` | The compiler reports the five expected `EK4701` errors. It reports the sixth diagnostic, `TS2367`, at column 10 where the case expects column 50. |
| `experimental-test-record` | The program fails at run time: `Test.record` reports that its `fixtures` directory does not exist. |

The 21 pending cases are expected failures with a named reason. Most of them name a retired form that the compiler still accepts where the specification requires an error, such as a bare `fork { }` block (`EK1707`) or a `mutable` marker on an ordinary type member (`EK3410`). `grep '^pending' <log>` on the output of the harness lists each case with its reason.

```sh
# The 12 failing cases, alone (run from typescript/, after the setup steps)
EFFECT_NODE_MODULES=$PWD/../experiments/node_modules VIBELANG_RUNTIME=$PWD/../packages/runtime \
  node vibelang/harness.mjs --verbose tooling-diag-severity-keys plain-catch-result-try \
  smithers-flow-binding-nested-handler tooling-config-prelude-off-imports vip4-trusted-predicate-input \
  never-stored.fail vip79-defer-sync-throws.fail match-and-not-cover-nothing.fail experimental-test-record
```

### Commands

```sh
# Cases: directories with a tsconfig.json (4,177)
ls -d typescript/vibelang/cases/*/tsconfig.json | wc -l

# Cases per kind, and cases per added assertion. The script reads each case as the harness does.
node docs/tools/trust-counts.mjs cases

# Name groups
ls -d typescript/vibelang/cases/*/tsconfig.json | cut -d/ -f4 \
  | sed -E 's/\.fail$//; s/^([a-z]+[0-9]*).*/\1/' | sort | uniq -c | sort -rn | head

# Cases that cite each VIP. Run from typescript/vibelang/cases.
grep -oE 'docs/design/vips/[0-9]{4}' */*.vibe */*.vibex */*.ts \
  | sed -E 's#^([^/]+)/[^:]+:docs/design/vips/#\1 #' | sort -u \
  | awk '{print $2}' | sort | uniq -c
```

`trust-counts.mjs cases` prints one JSON object. Its `kinds` field holds the six rows of the first table. `runnerWithExpectResult` is 27, `diagnostics` is 549, `messages` is 256, `emitted` is 158, `twins` is 429, `pending` is 21, `vipNamed` is 462, and `failNamed`, `failNamedByKind`, and `failingNotFailNamed` hold the `.fail` counts. The script's tests are in `docs/tools/trust-counts.test.mjs`.

## Go tests

The compiler is a Go program in `typescript/tsc`. Its Vibe packages hold 3,727 `Test` functions.

| Package | `Test` functions | What the tests cover |
| --- | --- | --- |
| `vibelang` | 1,215 | The compiler: parsing, checking, inference of each function's Effect type, lowering to code that calls Effect, declaration output, diagnostics, and the `vibelang` commands |
| `vibelangfuzz` | 1,841 | 1,001 tests each check that the specification still contains the sentence that a fuzz oracle enforces. 321 tests check which syntax forms the grammar admits. The others test the oracles and the program generators on fixed inputs. |
| `vibelangmapper` | 350 | The mapper that lets stock `tsc` and the TypeScript 7 language server check `.vibe` files |
| `vibelangfmt` | 103 | The formatter |
| `vibelangaot` | 83 | The experimental ahead-of-time compiler (`vibelang aot`): its program analysis, its two code generators, and the proofs described in [Formal models](#formal-models) |
| `vibelangestree` | 64 | The syntax tree that ESLint rules read |
| `vibelangprotocol` | 64 | The identifiers that the compiler and the runtime share |
| `vibelangwasm` | 7 | The in-memory compiler behind the browser playground |

For example, `TestDeclarationEmitInParallel` in `vibelang/declarations_test.go` compiles a project of many files and emits their declarations in parallel. Run with Go's race detector, it fails when two declaration transforms read and write the checker's maps at the same time.

On the measurement machine, `go test` ran every package. The following table lists what each run reported. The `vibelangfuzz` row is in [Fuzz targets](#fuzz-targets).

| Package | Passed | Failed | Skipped | Notes |
| --- | --- | --- | --- | --- |
| `vibelang` | 1,213 | 1 | 1 | `go test` stopped the package at a 90-minute limit with 117 functions unfinished. A second run of those 117 passed all of them in 7 minutes. The counts add the two runs. |
| `vibelangmapper` | 341 | 7 | 1 | |
| `vibelangfmt` | 102 | 1 | 0 | With `VIBELANG_DPRINT` set to a dprint binary. Without it, 17 tests skip. |
| `vibelangaot` | 74 | 0 | 9 | The 9 skipped tests need a Bun build with ahead-of-time compilation (`BUN_AOT_BIN`), which the machine did not have. |
| `vibelangestree` | 64 | 0 | 0 | |
| `vibelangprotocol` | 64 | 0 | 0 | |
| `vibelangwasm` | 7 | 0 | 0 | |

In total, 1,865 test functions passed, 9 failed, and 11 were skipped. The two tests that run under the race detector, `TestDeclarationEmitInParallel` and `TestLoweringInParallel`, passed.

The 9 failures are the following:

- `vibelang`, `TestServiceRejectedContractIndependentControls`: one subtest expects three error codes for a rejected `service` contract and the compiler reports two.
- `vibelangmapper`, `TestNativeEffectValuePrelude` and `TestStockProjectionGoldens`: stock TypeScript reports `TS2304` for three names that the generated `prelude.d.ts` uses and does not declare.
- `vibelangfmt`, `TestFormatDocsCorpus`: the formatter's parser rejects the first code block of the guide page `123-building-agents.md`.
- `vibelangmapper`, `TestFormDiagnosticsMatchesProjection`: for another code block of the same page, the mapper's two paths disagree. The projection reports diagnostic 9006 and the editor path reports nothing.
- `vibelangmapper`, `TestCorpusPlans`: the mapper produces overlapping edits for the acceptance case `vip78-ek7801-malformed-path.fail`.
- `vibelangmapper`, `TestEmbeddedTableHeader`: a generated table was built from version 0.0.14 of the runtime's declarations, and the test requires 0.0.15.
- `vibelangmapper`, `TestStockTypeScriptPinHasOneSource`: a guide page writes a TypeScript version number that the test allows in one file only.
- `vibelangmapper`, `TestProjectionScalesNearLinearly`: a timing test. Doubling the input took 2.82 times as long, and the limit is 2.5. The other tests ran on the same 4 CPUs at the same time.

```sh
# Test functions per package
cd typescript/tsc/internal
for p in vibelang*; do
  echo "$p $(grep -rhE '^func Test[A-Za-z0-9_]*\(' --include='*_test.go' $p | wc -l)"
done

# Specification-sentence tests (1,001) and grammar tests (321) in vibelangfuzz
grep -rhoE '^func Test[A-Za-z0-9_]*' --include='*_test.go' vibelangfuzz | grep -c 'Quoted'
grep -rhoE '^func Test[A-Za-z0-9_]*' --include='*_test.go' vibelangfuzz | grep -c '^func TestGrammar'
```

## Fuzz targets

A fuzz target is a Go `Fuzz` function. It states a property, and Go's fuzzer generates and mutates programs to find one that breaks the property. The packages hold 936 targets, 907 of them in `vibelangfuzz`. Each target also runs as an ordinary test over its saved inputs: 24,757 files in 835 directories under `vibelangfuzz/testdata/fuzz`, plus inputs that the targets take from the acceptance cases.

Shared helpers apply the following checks to the programs that a target compiles. Not every target applies every check.

- **Diagnostics.** Every `EK` code is registered in the specification's diagnostic appendix, is not retired, and has its documented severity. Every diagnostic's span lies inside its file.
- **Determinism.** Compiling the project again, with the files queried in a different order or with output requested before diagnostics, gives the same diagnostics and the same output files.
- **Output.** A program without errors writes the JavaScript, declarations, and source maps that its configuration asks for. The JavaScript parses and imports only allowed modules. Every runtime helper that it reads is exported by the runtime. Source-map segments point inside the `.vibe` source.
- **Declarations.** A generated TypeScript file that calls every export of the program type-checks against the emitted declarations, under this compiler and under stock TypeScript 7.1.0-beta.
- **Formatter.** Formatting does not change the program or its diagnostics, keeps every comment, and gives the same text when it runs twice.
- **Incremental edits.** After each edit, the language server reports the same diagnostics as a fresh compilation.

Some targets compare against a second implementation:

- `FuzzVIPDifferential` generates a program, prints it once as Vibe and once as hand-written Effect JavaScript, compiles the Vibe version, and runs both under Node.js with a test clock. The target requires the same `Exit` (success, failure, defect, or interruption), the same failure reasons and payloads, and the same ordered event log. It also requires that calling `main()` runs nothing until the returned Effect runs.
- `FuzzTypeScriptParity` compiles ordinary TypeScript projects with this compiler and with stock TypeScript 7.1.0-beta, and requires the same diagnostics and the same emitted JavaScript, declarations, and source maps. This target checks that the fork did not change how TypeScript files compile.
- `FuzzDeclarationIdentity` compiles a TypeScript project with stock TypeScript and the same sources as `.vibe` files with this compiler, and requires the same exported names, types, and JSDoc.

A known disagreement between the compiler and the specification is recorded as a pending entry: 737 entries in 35 files under `vibelangfuzz/testdata/pending`. A target that finds only pending disagreements is skipped instead of failed. A pending entry that no longer reproduces fails the run. The 737 entries are known gaps: compiler defects and rules that the compiler does not implement. One gap can appear in more than one entry.

@@FUZZ_RESULT@@

```sh
F=typescript/tsc/internal/vibelangfuzz

# Targets in vibelangfuzz (907) and in all Vibe packages (936)
grep -hoE '^func Fuzz[A-Za-z0-9_]*' $F/*_test.go $F/*/*_test.go | wc -l
grep -rhoE '^func Fuzz[A-Za-z0-9_]*' --include='*_test.go' typescript/tsc/internal/vibelang* | wc -l

# Saved inputs (24,757 files, 835 directories)
find $F/testdata/fuzz -type f | wc -l
ls $F/testdata/fuzz | wc -l

# Pending entries (737) and files (35)
cat $F/testdata/pending/*.txt | grep -vE '^\s*(#|$)' | wc -l
ls $F/testdata/pending/*.txt | wc -l

# Stock TypeScript version that the targets compare against
node -p 'require("./packages/ts-mapper/package.json").devDependencies.typescript'
```

## Formal models

The repository holds two groups of machine-checked models. Each model is a small, finite description of one rule, written by hand. A proof shows that the model has the property. It does not show that the compiler implements the model.

**Models of six open proposals.** `docs/design/formal/` holds one SMT-LIB file and one Lean 4 file for each of VIP-76 to VIP-81. Each SMT-LIB file asks the Z3 solver for a counterexample to each theorem, and the theorem holds in the model when Z3 answers `unsat`. Each Lean file states theorems that Lean's kernel checks. All six proposals have the status `open`: Will Cory has not accepted them, and they are not part of the supported alpha.

| Proposal | What the model covers | SMT-LIB queries | Lean theorems |
| --- | --- | --- | --- |
| VIP-76, typed JSX | Service requirements of child elements reach the parent; a handler's message type matches its component; void elements reject children | 7 | 10 |
| VIP-77, `schema` brands with `where` | Two brands of one base type are not interchangeable; an unbranded value is not accepted as a brand; a `where` range rejects values outside it and runs before the brand applies | 7 | 12 |
| VIP-78, `api` declarations | A route's path parameters match the lowered schema one-to-one; `GET` and `HEAD` carry no request body; routes are unique; status codes lie in the allowed ranges | 8 | 10 |
| VIP-79, `defer` | Finalizers run last-in, first-out on every exit path and cannot fail | 7 | 13 |
| VIP-80, checked `sql` templates | An interpolated value becomes a query parameter and never query text; an outer join makes the optional side's columns nullable; column types and brands are preserved | 7 | 14 |
| VIP-81, native FFI | C struct layout (alignment, padding, fields that do not overlap); slice bounds; a read-only buffer is not accepted as a mutable one; the FFI capability can be denied | 8 | 14 |

**Models of the ahead-of-time compiler.** `typescript/tsc/internal/vibelangaot/proofs/` holds four theorems about the runtime interface of the experimental `vibelang aot` command: error-slot isolation, last-in, first-out scope unwinding, sendability between workers, and a bound on native stack depth. Each theorem has an SMT-LIB file and a Dafny file. Go tests in the same directory run Z3 and Dafny on them, check each model exhaustively up to a small size, and mutate each SMT-LIB file to confirm that a broken model is refuted.

On the measurement machine, with Z3 5.4.1 and Dafny 4.11.0 installed:

- **Z3, open proposals.** All 44 queries in the six SMT-LIB files answered `unsat`. The six test scripts that run Z3 passed.
- **Ahead-of-time compiler.** `go test ./internal/vibelangaot/proofs/` passed in 71 seconds with `VIBELANG_AOT_REQUIRE_Z3=1`, which makes a missing solver a failure instead of a skip. Its tests include `TestZ3ProvesAllObligations`, `TestDafnyVerifies`, the four exhaustive model checks, and `TestMutatedModelsAreRefuted`.
- **Lean, open proposals.** `lean` 4.36.0 exited with code 0 for each of the six files.

```sh
# Models (6 + 6 in docs/design/formal, 4 + 4 in the proofs directory)
ls docs/design/formal/*.smt2 docs/design/formal/*.lean | wc -l
ls typescript/tsc/internal/vibelangaot/proofs/*.smt2 typescript/tsc/internal/vibelangaot/proofs/*.dfy | wc -l

# Z3 answers per file, and Lean theorems per file
for f in docs/design/formal/*.smt2; do echo "$f $(z3 $f | grep -c '^unsat$') unsat $(z3 $f | grep -cE '^(sat|unknown)$') other"; done
grep -cE '^(theorem|lemma) ' docs/design/formal/*.lean

# Check the models: Z3 through the test scripts, Lean directly, then the ahead-of-time proofs
node --test scripts/verify-formal-vip7*.test.mjs scripts/verify-formal-vip8*.test.mjs
for f in docs/design/formal/*.lean; do lean $f || echo "FAILED $f"; done
(cd typescript/tsc && VIBELANG_AOT_REQUIRE_Z3=1 go test -count=1 -timeout 60m ./internal/vibelangaot/proofs/)

# Status of the six proposals
grep -m1 '^\*\*Status:\*\*' docs/design/vips/007[6-9]-*.md docs/design/vips/008[01]-*.md
```

## Comparisons with stock TypeScript and Effect

A Vibe program has an Effect TypeScript equivalent that the specification spells out. Two groups of acceptance cases and three fuzz targets compare a program with its equivalent.

**Declaration twins (429 cases).** A case with a `typescript/` directory holds the Effect TypeScript that its `.vibe` sources replace. The harness compiles both and requires each module to export the same names, the same types (checked in both directions), and the same JSDoc. Both sides compile with this compiler, so this check does not involve stock TypeScript. The fuzz targets `FuzzTypeScriptParity` and `FuzzDeclarationIdentity` take these twins as inputs and compare against stock TypeScript.

**Stock runners (198 cases).** A runner imports a shared helper that compares the Vibe output with the Effect TypeScript twin as compiled by unmodified TypeScript 5.9.3 against Effect 4.1.6. The versions are pinned in `typescript/vibelang/cases/reference-install/package.json`. In 175 cases the helper runs stock TypeScript during the test. In 23 cases it compares against results that were recorded from stock TypeScript and checked in.

| Helper in `typescript/vibelang/test/` | Cases | Comparison |
| --- | --- | --- |
| `cov-ch004-twin.mjs` | 53 | Exported names, types, and JSDoc of the Vibe output and of the stock output |
| `vip7-reference.mjs` | 42 | `match` behavior against the twin compiled by stock TypeScript |
| `assert-coverage-twin.mjs` | 35 | Parameter types and return types |
| `coverage-stock-twins.mjs` | 23 | Types and `Exit` against the recorded files `stock-exit.json` and `stock-types.txt` |
| `cov900-twin.mjs` | 21 | Inferred success, error, and requirement types, and the serialized `Exit` |
| `coverage-twin.mjs` | 17 | Success, error, and requirement types, and the full `Exit` |
| `chapter007-twin.mjs` | 8 | Type evidence and the `Exit` |

One case uses two helpers, so the rows add up to 199.

**Fuzz targets.** `FuzzVIPDifferential`, `FuzzTypeScriptParity`, and `FuzzDeclarationIdentity` are described in [Fuzz targets](#fuzz-targets).

@@CMP_RESULT@@

```sh
# Declaration twins (429)
ls -d typescript/vibelang/cases/*/typescript/tsconfig.json | wc -l

# Cases per helper, then distinct cases (198)
for t in cov-ch004-twin vip7-reference assert-coverage-twin coverage-stock-twins \
         cov900-twin coverage-twin chapter007-twin; do
  echo "$t $(grep -l "test/$t" typescript/vibelang/cases/*/run.mjs | wc -l)"
done
grep -lE 'test/(cov-ch004-twin|vip7-reference|assert-coverage-twin|coverage-stock-twins|cov900-twin|coverage-twin|chapter007-twin)' \
  typescript/vibelang/cases/*/run.mjs | wc -l

# Pinned stock versions
cat typescript/vibelang/cases/reference-install/package.json
```

## Package tests

The eight npm packages under `packages/` hold 645 test files.

| Package | Test files | What the tests cover |
| --- | --- | --- |
| `compiler` | 293 | The `vibelang` command, the formatter and ESLint integrations, Bun and Node.js loaders, and generated declaration files |
| `runtime` | 221 | The `vibelang-runtime` helpers that compiled code imports, and the `Experimental` modules |
| `unplugin` | 44 | Bundling fixtures with webpack, Rspack, Rollup, Rolldown, esbuild, Bun, and Vite |
| `vite` | 43 | The Vite and Vitest plugin |
| `typescript-shim` | 17 | The shim that lets tools that call `tsc` compile mixed TypeScript and Vibe projects |
| `create-vibelang` | 11 | The project starter: scaffolding and the development server |
| `ts-mapper` | 10 | The mapper package for stock TypeScript tools |
| `aot-runtime` | 6 | The runtime that code from the experimental `vibelang aot` command imports |

For example, `packages/runtime/tests/trusted.test.ts` tests `trusted`, the helper that marks a TypeScript function with the error classes that it can throw. One test wraps a function that throws, and requires that a Vibe call to it fails with the thrown value when its class is listed (`Exit.fail`) and dies with it when the class is not listed (`Exit.die`).

@@PKG_RESULT@@

```sh
for p in compiler runtime unplugin vite typescript-shim create-vibelang ts-mapper aot-runtime; do
  echo "$p $(find packages/$p -name '*.test.*' -not -path '*/node_modules/*' | wc -l)"
done
```

## Release rehearsal

The workflow `.github/workflows/rehearse-matrix.yml` rehearses a release on three runners: `ubuntu-latest` (Linux x64), `macos-15` (macOS arm64), and `windows-latest` (Windows x64). On each runner, the workflow builds the native compiler and runs `scripts/release/rehearse-native.mjs`. The script packs the npm tarballs, creates a project with `create-vibelang`, installs the project from the tarballs, checks that the installed compiler is the binary that the workflow built, and then builds, starts, tests, lints, and formats the project.

The rehearsal runs on each push to `main`, on each version tag, on pull requests that change release files, and each Monday. A second script, `scripts/release/rehearse.sh`, runs on Linux before each release: it publishes the tarballs to a local registry and installs a new project from that registry with npm, Bun, and pnpm.

The release builds compiler binaries for six platforms: macOS, Linux, and Windows, each on arm64 and x64. The rehearsal runs three of the six. The Linux arm64, macOS x64, and Windows arm64 binaries are built and not rehearsed.

The rehearsal needs the three hosted runners, so this page quotes GitHub Actions. The newest run on `main` is [run 46450503117](https://github.com/smithersai/vibelang/actions/runs/46450503117), started by the schedule on November 30, 2026, at commit `c590935b679c`. Its three jobs, `linux-x64`, `darwin-arm64`, and `win32-x64`, each concluded `success`. The run rehearsed `main`. The workflow has no run at the commit that this page measures.

```sh
grep -E '^\s+- os:|platform:' .github/workflows/rehearse-matrix.yml
grep -oE '(darwin|linux|win32)-(arm64|x64)' scripts/release/build-binaries.sh | sort -u

# Newest rehearsal on main, and its jobs
gh api 'repos/smithersai/vibelang/actions/workflows/rehearse-matrix.yml/runs?branch=main&per_page=1' \
  --jq '.workflow_runs[0] | [.id, .event, .conclusion, .head_sha, .created_at]'
gh api repos/smithersai/vibelang/actions/runs/46450503117/jobs --jq '.jobs[] | [.name, .conclusion]'
```

## Example projects

The `examples/` directory holds 17 projects. The script `scripts/check-examples.sh` copies each project, installs its dependencies, and checks it with the compiler from the checkout. The script fails a project when the compiler prints a warning.

| Projects | Check |
| --- | --- |
| `react-vite`, `vue-vite`, `svelte-vite`, `effect-ui-domains`, `effect-ui-uploads`, `effect-ui-snake` (6) | The project's `test` script: a type check with the compiler, the project's Vitest suite, and a production build with Vite |
| `foldkit-app` (1) | The same three steps. The Vitest suite runs against the Vibe version and the Effect TypeScript original. |
| `alchemy-stack` (1) | A type check with the compiler, then one Vitest suite against both versions. Nothing is deployed. |
| `hello`, `users`, `file-tree`, `resilience`, `pipeline`, `agent-loop` (6) | The project compiles, its Vitest suite passes, and the compiled program prints exactly `expected-output.txt` |
| `agent-workflow`, `approval` (2) | The project compiles. A test script starts the compiled program, stops the process, and starts it again to check that the durable run resumes. The program's output equals `expected-output.txt`. |
| `http-api` (1) | The project compiles and its Vitest suite passes. The suite calls the routes without opening a socket. The check does not start the server. |

On the measurement machine, `scripts/check-examples.sh` printed `OK` for all 17 projects and exited with code 0, with the compiler built from the checkout. `examples/frameworks-check.sh`, which checks `react-vite`, `vue-vite`, and `svelte-vite` against the published packages that they pin, also printed `OK` for all three.

```sh
ls -d examples/*/ | wc -l
VIBELANG=$PWD/typescript/built/local/tsc VIBELANG_BINARY=$PWD/typescript/built/local/tsc \
  sh scripts/check-examples.sh
sh examples/frameworks-check.sh
```

## Migrated projects

We converted the Effect code of four open-source projects to Vibe. Each conversion lives on the `vibe-alpha` branch of a public fork. The following table counts each branch at the commit that was its head on December 1, 2026, at 05:40 UTC. The branches were still receiving commits on that day.

| Project | Fork and commit | Upstream base | `.vibe` and `.vibex` files | Lines | TypeScript files converted | TypeScript files deleted and not converted | Effect TypeScript sources that remain |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Alchemy | `smithersai/alchemy` at `bbfc1a4912d7` | `d1aeaed9b02e` | 10,310 | 1,359,680 | 10,252 | 0 | 604 |
| t3code | `smithersai/t3code` at `fa9c0ee7ef8c` | `68495b641b3e` | 1,735 | 634,955 | 1,682 | 1 | 177 |
| opencode | `smithersai/opencode` at `78661e8c9ee2` | `891a020bcc93` | 961 | 175,176 | 925 | 0 | 115 |
| Foldkit | `smithersai/foldkit` at `c1d4d3ee0929` | `b702a5efbb74` | 737 | 148,547 | 727 | 0 | 34 |

The columns mean the following:

- **Upstream base** is the newest commit that the branch shares with the fork's copy of the upstream default branch.
- **TypeScript files converted** counts matched pairs: the base holds `<path>.ts` or `<path>.tsx`, the branch holds `<path>.vibe` or `<path>.vibex`, and the branch no longer holds the TypeScript file.
- **TypeScript files deleted and not converted** counts base TypeScript files that the branch removed with no Vibe file at the same path. They are not evidence of a conversion.
- **Effect TypeScript sources that remain** counts `.ts` and `.tsx` files, outside test files and test directories, in which the TypeScript parser finds an import of `effect`, `effect/...`, or an `@effect/` package.

A converted file shows how much code moved. It does not show that the code behaves like the original. Only the project's tests show that.

### Project tests on the converted code

Each migration has a record: a page that the migration's authors wrote, with the commands that they ran. The records are on branches of this repository that had not merged into the measured commit, so this page names the commit that holds each record. The Foldkit, t3code, and Alchemy rows quote those records. This page did not rerun their tests. The opencode row is a run made for this page.

| Project | Source of the result | Converted code under test | Compiler | Suites that ran | Result |
| --- | --- | --- | --- | --- | --- |
| Foldkit | Quoted: record at `392251d5ed8a` | Fork commit `c1d4d3ee0929`, the commit counted above | Vibe 0.0.15 built from `21ea99419129`, with Effect 4.1.6 | The `test` script of every workspace package: 45 suites | All 45 suites exit with code 0. 427 Vitest files ran: 7,412 tests passed, 0 failed, and 10 were skipped. 3 `node --test` tests passed. The type check of every package exits with code 0. |
| t3code | Quoted: record at `e104b952dd7b` | The record names the branch and not a commit. It was committed at 03:19 UTC on December 1, 2026, when the branch head was `517e7fd520a1`, 8 commits before the commit counted above. | Vibe 0.0.15 built from `21ea99419129`, with Effect 4.1.1 | The `test` script of 18 of the workspace's packages | In the 18 packages, 253 Vitest files ran: 2,391 tests passed, 0 failed, and 2 were skipped. The type check of each of the 18 packages exits with code 0. |
| Alchemy | Quoted: record at `6be6964522fa` | Fork commit `215a4569a3a7`, 4 commits before the commit counted above | The fork's earlier pin, the prerelease `0.0.14-pre.56c503966164`. This is not the release compiler. | The suite of the main package, `packages/alchemy` (`bun alchemy-test`) | In 108 test files, 2,019 tests passed, 20 failed, and 12 were skipped. The record attributes the 20 failures to the test machine: 14 need `docker buildx`, 5 need `lsof`, and 1 expects `chmod 000` to stop the root user from reading a file. `packages/alchemy` type-checks. |
@@MIG_OPENCODE@@

The tests assert the projects' own behavior, and they were written by the projects' authors for the TypeScript code:

- **Foldkit.** The runtime loop (update, commands, subscriptions), HTML attributes and events, hydration and server rendering, routing, the update and view of each of 64 UI component test files, each lint rule on valid and invalid fixtures, the Vite plugin's development server and production builds, and the update logic of 33 example apps.
- **t3code.** Wire schemas and their decoding, shared logic such as semver and JWT handling, the Agent Client Protocol client and transport, model-provider packages, pull-request and diff logic, SSH commands, and a Cloudflare Worker cache.
- **Alchemy.** The 108 test files of `packages/alchemy/test`: most are in the directories `Cli` (30 files), `Local` (20), `Command` (18), `Util` (12), `Bundle` (9), `State` (8), and `Auth` (8).

The Foldkit record also audits the tests themselves. No upstream test file was deleted or renamed, and the 35 lines that skip or restrict a test are identical before and after the conversion. The earlier conversion modified 303 test files. In 294 of them, the only removed lines are import lines. The record's authors read the other 9 in full and did not read the 66 added test files line by line. The t3code record states that no upstream test was changed, skipped, or deleted, and gives no command that checks this.

```sh
# Read a record (the same form works for t3code.md at e104b952dd7b and alchemy.md at 6be6964522fa)
git fetch origin alpha/mig-foldkit
git show 392251d5ed8a:docs/user/migrations/foldkit.md

# Head of a fork branch when a record was committed, and commits since then
git log -1 --format=%h --before=2026-12-01T03:19:03Z origin/vibe-alpha
git rev-list --count 517e7fd520a1..fa9c0ee7ef8c

# Alchemy's test files by directory
git ls-files packages/alchemy/test | sed -E 's#packages/alchemy/test/([^/]+).*#\1#' | sort | uniq -c | sort -rn
```

### What the migrations do not show

- **Not every package was tested.** The Foldkit result covers every workspace package. The t3code result covers 18 packages and leaves out the server, the web, desktop, and mobile apps, and the source-control packages for five hosts. When the record was written, those packages did not type-check with Vibe 0.0.15. Later fork commits say that the server, relay, web, desktop, and mobile packages type-check. No record reports their tests. The Alchemy result covers one package of the monorepo.
- **The Alchemy result predates the release compiler.** It was measured with a prerelease of 0.0.14. The branch has since moved to a 0.0.15 toolchain, and no test result exists for the commit counted above.
- **Tests stay in TypeScript.** In all four projects the tests are the upstream TypeScript tests. They import the converted `.vibe` modules.
- **The conversions needed hand repairs to build with Vibe 0.0.15.** The first conversions used earlier compilers. Version 0.0.15 rejects code that those compilers accepted: a trailing `!` in a type, and calls that can throw from code that does not declare it. The Foldkit record counts 134 errors in one package before its repairs.
- **Part of each project remains TypeScript.** The table's last column counts Effect sources that were not converted. The Foldkit record lists a published test API of 8 files and 6,706 lines, and 15 of 18 repository scripts.
- **No fork has continuous integration on the counted commit.** For each of the four commits in the table, GitHub reports 0 check runs, 0 commit statuses, and 0 workflow runs, and each fork has 0 workflow runs on its `vibe-alpha` branch. The results above come from runs on a developer machine or a container, not from a service that a reader can inspect.
- **Browser tests were not run.** The Foldkit record states that the Playwright suite and the lint and dead-code steps of the project's `check` script were not run.
- **The tracking issues record more abandoned work than finished work for two projects.** Each project has a tracking issue in `smithersai/vibelang` whose sub-issues are blockers and bugs found during the conversion. On December 1, 2026, all sub-issues were closed. Alchemy (issue 16): 21 completed, 39 closed as not planned. Foldkit (issue 17): 11 completed, 3 not planned. opencode (issue 18): 19 completed, 10 not planned. t3code (issue 19): 38 completed, 45 not planned. An issue closed as not planned was not fixed.
- **The conversions are forks.** Each lives in a repository of the `smithersai` organization. This page does not claim that an upstream project uses Vibe.

### Migrations in this repository

Two examples hold a small converted program beside its Effect TypeScript original, and one test suite runs against both versions:

- `examples/foldkit-app`: a Foldkit counter and todo list with one HTTP command. `src/main.vibe` is the Vibe version and `ts/main.ts` is the original.
- `examples/alchemy-stack`: an Alchemy stack with a Cloudflare Worker over an R2 bucket. `src/` is the Vibe version and `ts/` is the original. The tests use an in-memory bucket and deploy nothing.

In the run described under [Example projects](#example-projects), both suites passed: 10 tests for `foldkit-app` and 4 tests for `alchemy-stack`.

The migrate flow, the tool that converted the four projects, has a test corpus of 429 files in `.smithers/flows/migrate/test/corpus`. Each file records one situation that a conversion met, such as a bundler alias or a source-extension allowlist, and a test of the flow replays it. The files are named for the project that they came from: 122 from opencode, 96 from t3code, 67 from Alchemy, 66 from Foldkit, and 59 from Smithers. The corpus tests the conversion tool. It does not test the converted projects, and this page did not run the flow's tests.

### Commands

```sh
# Counts of one fork. Run in sh or bash, in a clone of the fork, with the table's commit checked out.
# VIBELANG is a checkout of this repository in which `bun install --frozen-lockfile` ran in docs/tools.
git checkout bbfc1a4912d7
git ls-tree -r --name-only "$(git merge-base origin/main HEAD)" > /tmp/base.txt   # origin/dev in opencode
node "$VIBELANG/docs/tools/trust-counts.mjs" fork . --base-files /tmp/base.txt

# Check runs, commit statuses, and workflow runs of a fork commit
# (the Actions filter needs the full 40-character SHA, which `git rev-parse` prints)
sha=$(git rev-parse HEAD)
gh api "repos/smithersai/alchemy/commits/$sha/check-runs" --jq .total_count
gh api "repos/smithersai/alchemy/commits/$sha/status" --jq .total_count
gh api "repos/smithersai/alchemy/actions/runs?head_sha=$sha" --jq .total_count
gh api 'repos/smithersai/alchemy/actions/runs?branch=vibe-alpha' --jq .total_count

# Sub-issues of a tracking issue, by how they were closed (16 Alchemy, 17 Foldkit, 18 opencode, 19 t3code)
gh api repos/smithersai/vibelang/issues/16/sub_issues --paginate --jq '.[] | .state + " " + .state_reason' | sort | uniq -c

# In this repository: corpus entries (429), and entries per project
find . -maxdepth 6 -path '*/flows/migrate/test/corpus/*' -not -path './node_modules/*' | wc -l
find . -maxdepth 6 -path '*/flows/migrate/test/corpus/*' -not -path './node_modules/*' \
  | sed -E 's#.*/##; s/-.*//' | sort | uniq -c | sort -rn | head -5
```

`trust-counts.mjs fork` prints one JSON object: `vibeFiles`, `vibeLines`, `converted`, `deletedWithoutVibe`, and `effectTypeScriptSources` are the table's columns. It skips `node_modules`, `.repos`, `repos`, `submodules`, and `.vibelang-toolchain` directories.

## Specification review

The language is defined by proposals (VIPs) in `docs/design/vips/` and by the specification in `docs/design/src/`. The directory holds 74 proposals: 59 accepted, 7 denied, 6 open, and 2 requests for proposals (status `RFP`). Will Cory approves each proposal. Automated review never accepts one.

The specification as a whole has a separate gate: four independent reviewers each read the same revision and answer with a verdict and a grade, and the gate passes when all four answer LGTM with a grade of A- or better. `docs/design/vips/README.md` records that the specification passed on October 29, 2026, with grades A, A, A-, and A- on revision `2d7d13086e6d`, and that three later panels passed with the same grades.

The repository holds the outcome and not the reviewers' answers, so a reader cannot check the grades from the checkout.

```sh
ls docs/design/vips/0*.md | wc -l
grep -h -m1 '^\*\*Status:\*\*' docs/design/vips/0*.md \
  | sed -E 's/^\*\*Status:\*\* *([A-Za-z]+).*/\1/' | sort | uniq -c
grep -n 'passed this gate' docs/design/vips/README.md
```

## What is not yet proven

@@LIMITS@@

## Reproduce it yourself

The steps below are the ones that produced the results on this page. They need Git, Go 1.26, Node.js 24, Bun 1.4, and npm on Linux or macOS, in `sh` or `bash`. The acceptance run took 71 minutes on the measurement machine. It copies the runtime package into each case directory: after the first 927 cases, the case directories held 6.4 GB. The measurement run deleted `typescript/vibelang/cases/*/node_modules` as cases finished.

```sh
git clone https://github.com/smithersai/vibelang
cd vibelang
git checkout 49a44436bb26

# 1. Build the compiler and the runtime
(cd experiments && bun install --frozen-lockfile)
(cd packages/runtime && bun install --frozen-lockfile)
(cd typescript/tsc && go build -trimpath -o ../built/local/tsc ./cmd/tsc)
ln -sfn "$PWD/experiments/node_modules/effect" packages/runtime/node_modules/effect
typescript/built/local/tsc -p packages/runtime/tsconfig.json

# 2. Install what the cases and package tests read: package dependencies, stock TypeScript 7,
#    the native compiler package, the formatter plugin file, and stock TypeScript 5.9.3 with Effect 4.1.6
sh scripts/ci.sh --prepare-only
mkdir -p packages/compiler/native
cp typescript/built/local/tsc packages/compiler/native/vibelang
packages/compiler/native/vibelang --write-dprint-plugin packages/compiler
R=typescript/vibelang/.cache/stock-reference
mkdir -p $R && cp typescript/vibelang/cases/reference-install/package*.json $R/
(cd $R && npm ci --ignore-scripts --no-audit --no-fund)

# 3. Acceptance cases. Expected last line, from the two runs described under "Acceptance cases":
#    4177 cases: 4144 ok, 12 FAIL, 21 pending, 0 XPASS
(cd typescript && EFFECT_NODE_MODULES=$PWD/../experiments/node_modules VIBELANG_RUNTIME=$PWD/../packages/runtime \
  node vibelang/harness.mjs)

# 4. Go tests, one package at a time. Step 5 covers vibelangfuzz.
(cd typescript/tsc && for p in vibelangprotocol vibelangwasm vibelangestree vibelangfmt vibelangmapper vibelang vibelangaot; do
  go test -count=1 -timeout 90m ./internal/$p/...
done)

# 5. Fuzz targets over their saved inputs, and the tests of the fuzz package
(cd typescript/tsc && CGO_ENABLED=0 VIBELANG_FUZZ_REQUIRE=1 VIBELANG_FUZZ_HANG=120s \
  EFFECT_NODE_MODULES=$PWD/../../experiments/node_modules go test -short -count=1 -timeout 240m ./internal/vibelangfuzz/...)

# 6. Example projects
VIBELANG=$PWD/typescript/built/local/tsc VIBELANG_BINARY=$PWD/typescript/built/local/tsc sh scripts/check-examples.sh
```

Step 2 copies the compiler by hand because `scripts/build-vibelang.sh`, the script that normally builds it, stops at this commit: its first step is a Go test, `TestTableAccountsForEveryHook`, which fails. See [What is not yet proven](#what-is-not-yet-proven).

To run one acceptance case, pass a part of its name: `node vibelang/harness.mjs --verbose vip74-schema-data-exhaustive`. To let the fuzzer generate new programs for one target instead of replaying saved inputs, run `go test ./internal/vibelangfuzz/ -run '^$' -fuzz '^FuzzVIPDifferential$' -fuzztime 60s` from `typescript/tsc`.
