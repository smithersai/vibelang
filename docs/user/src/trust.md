# Why we trust VibeLang works

VibeLang compiles `.vibe` files to JavaScript that runs on Effect, and to TypeScript declarations. This page lists the evidence that the compiler does what the specification says: 4,030 acceptance cases, 3,604 Go test functions, 932 fuzz targets, comparisons against stock TypeScript and Effect, package tests, a release rehearsal on three operating systems, 15 example projects, and four open-source projects whose Effect code was converted to VibeLang. It also lists what the evidence does not cover. Every number on this page has the command that produced it. Each command runs from the repository root unless it says otherwise.

The counts and results were measured on December 1, 2026, at commit `21ea99419129` of the `vibe` branch, on a Linux x64 machine with 4 CPUs. The `vibe` branch holds work that has not reached `main`, so it can contain failing cases. This page reports those failures as measured.

## Evidence at a glance

The following table summarizes each kind of evidence. "Result" is the outcome of the run on the measurement machine. "Not run" means that the suite exists and the page makes no claim about its outcome.

| Evidence | Size | What one item checks | Result |
| --- | --- | --- | --- |
| [Acceptance cases](#acceptance-cases) | 4,030 cases | One program: its diagnostics, its output, or its emitted files | Run not finished when this revision was written |
| [Go tests](#go-tests) | 3,604 test functions in 7 packages | One compiler behavior, from Go | Not run |
| [Fuzz targets](#fuzz-targets) | 932 targets, 24,757 saved inputs | One property over generated programs | Not run |
| [Comparisons with stock TypeScript and Effect](#comparisons-with-stock-typescript-and-effect) | 425 declaration twins, 198 cases with a stock runner | The same program written both ways gives the same types and the same result | Included in the acceptance run |
| [Package tests](#package-tests) | 612 test files in 7 packages | One behavior of a published npm package | Not run |
| [Release rehearsal](#release-rehearsal) | 3 operating systems | Install from packed tarballs, then build, start, test, lint, and format a new project | Not run (runs in GitHub Actions) |
| [Example projects](#example-projects) | 15 projects | The project compiles, and its tests and production build pass | 15 of 15 passed |
| [Migrated projects](#migrated-projects) | 4 projects, 13,742 `.vibe` files | A real Effect codebase compiles as VibeLang | Counted, tests not run |
| [Specification review](#specification-review) | 4 reviewers | Each reviewer grades the whole specification A- or better | Passed October 29, 2026 (recorded, not re-run) |

## Acceptance cases

An acceptance case is a directory under `typescript/vibelang/cases/` that holds a `tsconfig.json` and one small VibeLang project. The harness `typescript/vibelang/harness.mjs` compiles each case with the compiler built from the checkout, and decides the case's kind from its sources.

| Kind | Cases | The case passes when |
| --- | --- | --- |
| Failing | 1,596 | The first line of a source is `// expect: EK4701`, and the error codes that the compiler reports are exactly the listed codes. The harness does not run the program. |
| Runnable | 1,120 | A source has a line `// expect-result: <json>` and exports `main()`. The harness runs `main()` under Node.js, and the JSON of its success value equals `<json>`. |
| Runner | 1,116 | The case has a `run.mjs`. The harness runs it, the script exits with code 0, and what it prints equals `expected/stdout.txt`. |
| Output only | 91 | The compiled `out/main.js` prints exactly `expected/stdout.txt`. |
| Twin only | 57 | The case has a `typescript/` twin and nothing to run. The declarations of the two versions are identical. |
| Clean only | 50 | The first line of a source is `// expect-clean`, and the case compiles without errors. |

Each case is counted once, in the first row that applies. 27 of the runnable cases also have a `run.mjs`, so 1,143 cases have one. Every case that is not a failing case must compile without errors, and a runner must exit with code 0 even when its output matches. A case can add the following assertions:

- `expected/diagnostics.txt` (481 cases) lists every diagnostic with its file, line, column, and code, in the compiler's order. The case passes only when the compiler reports exactly that list.
- `expected/messages.txt` (249 cases) lists text that must appear in the compiler's messages.
- Any other file under `expected/` (153 cases) must equal the file at the same path in the compiler's output. These files hold the emitted JavaScript or declarations.
- A `typescript/` directory (425 cases) holds the Effect TypeScript that the `.vibe` sources replace. See [Comparisons with stock TypeScript and Effect](#comparisons-with-stock-typescript-and-effect).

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

The case `cov-ch002b-running-native-generator` holds the same program twice: `main.vibe` in VibeLang, and `typescript/main.ts` in Effect TypeScript. Its `run.mjs` runs both and compares them:

```text
const observe=async f=>JSON.parse(JSON.stringify(await Effect.runPromiseExit(f())))
assert.deepEqual(await observe(main),await observe(native))
assert.deepEqual(await Effect.runPromise(main()),["native"])
```

The first assertion requires the two programs to end with the same Effect `Exit`. The second requires the VibeLang program to produce `["native"]`.

### What the cases cover

Case names start with the feature that they test. The following table lists the ten largest name groups. The groups `cov`, `cov2`, `coverage`, and `cov900` hold cases written from individual sentences of the specification.

| Name prefix | Cases |
| --- | --- |
| `cov` | 305 |
| `match` | 235 |
| `effect` | 157 |
| `cov2` | 148 |
| `service` | 141 |
| `schema` | 126 |
| `do` | 117 |
| `experimental` | 83 |
| `coverage` | 81 |
| `declaration` | 80 |

A case source can cite the rule that it tests in a comment. 566 cases cite one of 34 proposals (VIPs) by file name, and 325 case names start with a VIP number. The proposals with the most citing cases are VIP-7 `match` (59 cases), VIP-40 `module` declarations (56), VIP-1 `effect` and `async` functions (48), VIP-39 `.vibex` (48), and VIP-5 `try` (41). The citations are comments. No tool checks that every rule has a case, so these counts show where the cases are, not that coverage is complete.

### Result

On the measurement machine, the whole suite reported:

```text
Run not finished when this revision was written.
```

The run was in progress when this revision was written.

### Commands

```sh
# Cases: directories with a tsconfig.json (4,030)
ls -d typescript/vibelang/cases/*/tsconfig.json | wc -l

# Failing cases: first line is "// expect:" (1,596). Run from typescript/vibelang/cases.
awk 'FNR==1 && /^\/\/ expect:/ {split(FILENAME,p,"/"); print p[1]}' \
  */*.vibe */*.vibex */*.ts */*.mts */*.cts | sort -u | wc -l

# Cases with a runner, a diagnostics list, a twin, a pending file (1,143, 481, 425, 21)
ls typescript/vibelang/cases/*/run.mjs | wc -l
ls typescript/vibelang/cases/*/expected/diagnostics.txt | wc -l
ls -d typescript/vibelang/cases/*/typescript/tsconfig.json | wc -l
ls typescript/vibelang/cases/*/pending | wc -l

# Name groups
ls -d typescript/vibelang/cases/*/tsconfig.json | cut -d/ -f4 \
  | sed -E 's/\.fail$//; s/^([a-z]+[0-9]*).*/\1/' | sort | uniq -c | sort -rn | head

# Cases that cite each VIP. Run from typescript/vibelang/cases.
grep -oE 'docs/design/vips/[0-9]{4}' */*.vibe */*.vibex */*.ts \
  | sed -E 's#^([^/]+)/[^:]+:docs/design/vips/#\1 #' | sort -u \
  | awk '{print $2}' | sort | uniq -c
```

The counts of runnable, output-only, twin-only, and clean-only cases, and of the cases with other files under `expected/`, come from a script that reads each case the way `readHeaders` in `harness.mjs` does. No one-line command produces them.

## Go tests

The compiler is a Go program in `typescript/tsc`. Its VibeLang packages hold 3,604 `Test` functions.

| Package | `Test` functions | What the tests cover |
| --- | --- | --- |
| `vibelang` | 1,185 | The compiler: parsing, checking, inference of each function's Effect type, lowering to Effect TypeScript, declaration output, diagnostics, and the `vibelang` commands |
| `vibelangfuzz` | 1,839 | The fuzz oracles, the program generators, and fixed inputs that once failed |
| `vibelangmapper` | 350 | The mapper that lets stock `tsc` and the TypeScript 7 language server check `.vibe` files |
| `vibelangfmt` | 95 | The formatter |
| `vibelangestree` | 64 | The syntax tree that ESLint rules read |
| `vibelangprotocol` | 64 | The identifiers that the compiler and the runtime share |
| `vibelangwasm` | 7 | The in-memory compiler behind the browser playground |

For example, `TestDeclarationEmitInParallel` in `vibelang/declarations_test.go` compiles a project of many files and emits their declarations in parallel. Run with Go's race detector, it fails when two declaration transforms read and write the checker's maps at the same time.

The Go tests were not run for this revision.

```sh
# Test functions per package
cd typescript/tsc/internal
for p in vibelang*; do
  echo "$p $(grep -rhE '^func Test[A-Za-z0-9_]*\(' --include='*_test.go' $p | wc -l)"
done
```

## Fuzz targets

A fuzz target is a Go `Fuzz` function. It states a property, and Go's fuzzer generates and mutates programs to find one that breaks the property. The packages hold 932 targets, 905 of them in `vibelangfuzz`. Each target also runs as an ordinary test over its saved inputs: 24,757 files in 835 directories under `vibelangfuzz/testdata/fuzz`, plus inputs that the targets take from the acceptance cases.

The targets check the following properties on every program they compile:

- **Diagnostics.** Every `EK` code is registered in the specification's diagnostic appendix, is not retired, and has its documented severity. Every diagnostic's span lies inside its file.
- **Determinism.** Compiling the project again, with the files queried in a different order or with output requested before diagnostics, gives the same diagnostics and the same output files.
- **Output.** A program without errors writes the JavaScript, declarations, and source maps that its configuration asks for. The JavaScript parses and imports only allowed modules. Every runtime helper that it reads is exported by the runtime. Source-map segments point inside the `.vibe` source.
- **Declarations.** A generated TypeScript file that calls every export of the program type-checks against the emitted declarations, under this compiler and under stock TypeScript 7.1.0-beta.
- **Formatter.** Formatting does not change the program or its diagnostics, keeps every comment, and gives the same text when it runs twice.
- **Incremental edits.** After each edit, the language server reports the same diagnostics as a fresh compilation.

Some targets compare against a second implementation:

- `FuzzVIPDifferential` generates a program, prints it once as VibeLang and once as hand-written Effect JavaScript, compiles the VibeLang, and runs both under Node.js with a test clock. The target requires the same `Exit` (success, failure, defect, or interruption), the same failure reasons and payloads, and the same ordered event log. It also requires that calling `main()` runs nothing until the returned Effect runs.
- `FuzzTypeScriptParity` compiles ordinary TypeScript projects with this compiler and with stock TypeScript 7.1.0-beta, and requires the same diagnostics and the same emitted JavaScript, declarations, and source maps. This target checks that the fork did not change how TypeScript files compile.
- `FuzzDeclarationIdentity` compiles a TypeScript project with stock TypeScript and the same sources as `.vibe` files with this compiler, and requires the same exported names, types, and JSDoc.

A known disagreement between the compiler and the specification is recorded as a pending entry: 737 entries in 35 files under `vibelangfuzz/testdata/pending`. A target that finds only pending disagreements is skipped instead of failed. A pending entry that no longer reproduces fails the run. Each entry is a known gap, so 737 is a count of open compiler defects and unimplemented rules that the fuzz targets found.

The fuzz targets were not run for this revision.

```sh
F=typescript/tsc/internal/vibelangfuzz

# Targets in vibelangfuzz (905) and in all VibeLang packages (932)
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

## Comparisons with stock TypeScript and Effect

A VibeLang program has an Effect TypeScript equivalent that the specification spells out. Two groups of acceptance cases and one fuzz target compare a program with its equivalent.

**Declaration twins (425 cases).** A case with a `typescript/` directory holds the Effect TypeScript that its `.vibe` sources replace. The harness compiles both and requires each module to export the same names, the same types (checked in both directions), and the same JSDoc. Both sides compile with this compiler. The comparison against stock TypeScript runs in the `FuzzTypeScriptParity` and `FuzzDeclarationIdentity` fuzz targets, which take these twins as inputs.

**Stock runners (198 cases).** A runner imports a shared helper that compiles the Effect TypeScript twin with unmodified TypeScript 5.9.3 against Effect 4.1.6, installed from `typescript/vibelang/cases/reference-install/package.json`. The helpers differ in what they compare:

| Helper in `typescript/vibelang/test/` | Cases | Comparison |
| --- | --- | --- |
| `cov-ch004-twin.mjs` | 53 | Exported names, types, and JSDoc of the VibeLang output and of the stock output |
| `vip7-reference.mjs` | 42 | `match` behavior against the twin compiled by stock TypeScript |
| `assert-coverage-twin.mjs` | 35 | Parameter types and return types |
| `coverage-stock-twins.mjs` | 23 | Types and `Exit` against results recorded from stock TypeScript and Effect |
| `cov900-twin.mjs` | 21 | Inferred success, error, and requirement types, and the serialized `Exit` |
| `coverage-twin.mjs` | 17 | Success, error, and requirement types, and the full `Exit` |
| `chapter007-twin.mjs` | 8 | Type evidence and the `Exit` |

The 23 `coverage-stock-twins.mjs` cases compare against files that are checked in (`stock-exit.json`, `stock-types.txt`). They do not run stock TypeScript during the test.

**Exit comparisons in fuzzing.** `FuzzVIPDifferential`, described in [Fuzz targets](#fuzz-targets), compares generated programs with hand-written Effect JavaScript.

```sh
# Declaration twins (425)
ls -d typescript/vibelang/cases/*/typescript/tsconfig.json | wc -l

# Cases per helper; one case uses two helpers, so 198 distinct cases
for t in cov-ch004-twin vip7-reference assert-coverage-twin coverage-stock-twins \
         cov900-twin coverage-twin chapter007-twin; do
  echo "$t $(grep -l "test/$t" typescript/vibelang/cases/*/run.mjs | wc -l)"
done

# Pinned stock versions
cat typescript/vibelang/cases/reference-install/package.json
```

## Package tests

The seven npm packages under `packages/` hold 612 test files.

| Package | Test files | What the tests cover |
| --- | --- | --- |
| `compiler` | 292 | The `vibelang` command, the formatter and ESLint integrations, Bun and Node.js loaders, and generated declaration files |
| `runtime` | 195 | The `vibelang-runtime` helpers that compiled code imports, and the `Experimental` modules |
| `unplugin` | 44 | Bundling fixtures with webpack, Rspack, Rollup, Rolldown, esbuild, Bun, and Vite |
| `vite` | 43 | The Vite and Vitest plugin |
| `typescript-shim` | 17 | The shim that lets tools that call `tsc` compile mixed TypeScript and VibeLang projects |
| `create-vibelang` | 11 | The project starter: scaffolding and the development server |
| `ts-mapper` | 10 | The mapper package for stock TypeScript tools |

These suites were not run for this page.

```sh
for p in compiler runtime unplugin vite typescript-shim create-vibelang ts-mapper; do
  echo "$p $(find packages/$p -name '*.test.*' -not -path '*/node_modules/*' | wc -l)"
done
```

## Release rehearsal

The workflow `.github/workflows/rehearse-matrix.yml` rehearses a release on three runners: `ubuntu-latest` (Linux x64), `macos-15` (macOS arm64), and `windows-latest` (Windows x64). On each runner, the workflow builds the native compiler and runs `scripts/release/rehearse-native.mjs`. The script packs the npm tarballs, creates a project with `create-vibelang`, installs the project from the tarballs, checks that the installed compiler is the binary that the workflow built, and then builds, starts, tests, lints, and formats the project.

The rehearsal runs on each push to `main`, on each version tag, on pull requests that change release files, and each Monday. A second script, `scripts/release/rehearse.sh`, runs on Linux before each release: it publishes the tarballs to a local registry and installs a new project from that registry with npm, Bun, and pnpm.

The release builds compiler binaries for six platforms: macOS, Linux, and Windows, each on arm64 and x64. The rehearsal runs three of the six. The Linux arm64, macOS x64, and Windows arm64 binaries are built and not rehearsed.

The rehearsal was not run for this page. It needs the three hosted runners.

```sh
grep -E '^\s+- os:|platform:' .github/workflows/rehearse-matrix.yml
grep -n 'darwin-arm64' scripts/release/build-binaries.sh
```

## Example projects

The `examples/` directory holds 15 projects. The script `scripts/check-examples.sh` copies each project, installs its dependencies, and checks it with the compiler from the checkout.

| Projects | Check |
| --- | --- |
| `hello`, `users`, `file-tree`, `resilience`, `approval`, `pipeline` | The project compiles, and the program's output equals a saved fixture |
| `http-api` | The project compiles. The script does not start the server. |
| `react-vite`, `vue-vite`, `svelte-vite`, `effect-ui-domains`, `effect-ui-uploads`, `effect-ui-snake` | Type check, Vitest tests, and a production build |
| `foldkit-app`, `alchemy-stack` | One test suite runs against the VibeLang version and against the Effect TypeScript original |

On the measurement machine, the script reported `OK` for all 15 projects. A second script, `examples/frameworks-check.sh`, checks `react-vite`, `vue-vite`, and `svelte-vite` with the published npm packages instead of the checkout. It also reported `OK` for all three.

```sh
ls -d examples/*/ | wc -l
VIBELANG=$PWD/typescript/built/local/tsc VIBELANG_BINARY=$PWD/typescript/built/local/tsc \
  sh scripts/check-examples.sh
sh examples/frameworks-check.sh
```

## Migrated projects

We converted the Effect code of four open-source projects to VibeLang. Each conversion lives on the `vibe` branch of a public fork. The following table counts each branch as it stood on December 1, 2026.

| Project | Fork and commit | `.vibe` and `.vibex` files | Lines | TypeScript files replaced | Effect TypeScript sources that remain |
| --- | --- | --- | --- | --- | --- |
| Alchemy | `smithersai/alchemy` at `32e354834411` | 10,309 | 1,359,501 | 10,252 | 603 |
| t3code | `smithersai/t3code` at `84405e5671bd` | 1,735 | 632,252 | 1,683 | 182 |
| opencode | `smithersai/opencode` at `c2967db287cc` | 961 | 174,315 | 927 | 117 |
| Foldkit | `smithersai/foldkit` at `df0566bb7e6e` | 737 | 148,407 | 727 | 22 |

"TypeScript files replaced" counts the `.ts` and `.tsx` files that exist on the fork's upstream base and that the `vibe` branch deleted or renamed to `.vibe`. "Effect TypeScript sources that remain" counts `.ts` and `.tsx` files outside test directories that still import `effect` or an `@effect/` package. Each project's own tests stay in TypeScript and import the converted modules. In Foldkit's core package, 99 of 114 test files import a `.vibe` module.

### What the migrations do not show

- **The projects' tests were not run for this page.** Each fork installs a pre-release VibeLang toolchain from tarballs that are not in the fork, so the measurement machine cannot install the forks. The table counts files. It does not show that the converted code passes the projects' tests.
- **The forks have no passing CI run on these commits.** The public check results for the four branch heads show no completed run: Alchemy's six checks were cancelled or skipped, and the other three forks have none.
- **For t3code, a file on the branch is not a verified file.** The tracking issue [smithersai/vibelang#19](https://github.com/smithersai/vibelang/issues/19) counts a module only after the project's original tests and exported types match. Its last published count, from November 4, 2026, is 490 verified modules of 1,748, with 5,136 of 5,138 original tests passing. The two others are one failure that the original code also has and one skipped test. The remaining files on the branch are converted and not verified.
- **The trackers are open.** The tracking issues record 45 open of 60 sub-issues for Alchemy, 16 open of 29 for opencode, and 4 open of 14 for Foldkit, as of November 23, 2026. The numbers in this list come from the issue tracker, not from a command on this page.

### Migrations in this repository

Two examples hold a small converted program beside its Effect TypeScript original, and one test suite runs against both versions:

- `examples/foldkit-app`: a Foldkit counter and todo list with one HTTP command. `src/main.vibe` is the VibeLang version and `ts/main.ts` is the original.
- `examples/alchemy-stack`: an Alchemy stack with a Cloudflare Worker over an R2 bucket. `src/` is the VibeLang version and `ts/` is the original. The tests use an in-memory bucket and deploy nothing.

Both passed in the example run described in [Example projects](#example-projects).

The tool that converts Effect TypeScript to VibeLang has a regression corpus of 429 entries. Each entry is a small project reduced from a pattern in a real repository: 122 from opencode, 96 from t3code, 67 from Alchemy, and 66 from Foldkit. The other 78 entries come from a fifth project and from the tool's own setup. The tool's tests load the entries as fixed inputs. These tests were not run for this page.

```sh
# In a clone of a fork, with the vibe branch checked out:
find . -name node_modules -prune -o \( -name '*.vibe' -o -name '*.vibex' \) -type f -print | wc -l
find . -name node_modules -prune -o \( -name '*.vibe' -o -name '*.vibex' \) -type f -print0 \
  | xargs -0 cat | wc -l

# In this repository: corpus entries (429), and entries per project
find . -maxdepth 6 -path '*/flows/migrate/test/corpus/*' -not -path './node_modules/*' | wc -l
find . -maxdepth 6 -path '*/flows/migrate/test/corpus/*' -not -path './node_modules/*' \
  | sed -E 's#.*/##; s/-.*//' | sort | uniq -c | sort -rn | head -5
```

## Specification review

The language is defined by proposals (VIPs) in `docs/design/vips/` and by the specification in `docs/design/src/`. The directory holds 67 proposals: 58 accepted, 7 denied, and 2 open requests for proposals (status `RFP`). Will Cory approves each proposal. Automated review never accepts one.

The specification as a whole has a separate gate: four independent reviewers each read the same revision and answer with a verdict and a grade, and the gate passes when all four answer LGTM with a grade of A- or better. `docs/design/vips/README.md` records that the specification passed on October 29, 2026, with grades A, A, A-, and A- on revision `2d7d13086e6d`, and that three later panels passed with the same grades.

The repository holds the outcome and not the reviewers' answers, so a reader cannot check the grades from the checkout.

```sh
ls docs/design/vips/0*.md | wc -l
grep -h -m1 '^\*\*Status:\*\*' docs/design/vips/0*.md \
  | sed -E 's/^\*\*Status:\*\* *([A-Za-z]+).*/\1/' | sort | uniq -c
grep -n 'passed this gate' docs/design/vips/README.md
```

## What is not yet proven

- **No formal proof.** The repository holds no machine-checked model of the language: no Lean, SMT-LIB, or Dafny model of VibeLang's semantics. The evidence on this page is tests. VIP-43 adds `theorem` declarations that let you prove properties of your own programs with Dafny. The four acceptance cases that run `vibelang prove` use a stand-in for the prover, not Dafny.
- **The acceptance suite is not fully passing on this commit.** See the [result](#result) for the failed and pending cases.
- **737 pending fuzz entries.** Each one is a known disagreement between the compiler and the specification.
- **Most Go tests, all package tests, and the release rehearsal were not run for this page.** The page reports their size and what they check.
- **The migrated projects' own tests were not run for this page,** and the forks have no passing CI run on the counted commits.
- **Three of six release platforms are not rehearsed:** Linux arm64, macOS x64, and Windows arm64.
- **Coverage is not measured against the specification.** Case names and citations show which rules have cases. No tool on this page shows that every rule has one.
- **The specification review is recorded, not reproducible.** The reviewers' answers are not in the repository.
- **VibeLang is in early alpha.** [What is in the alpha](setup/alpha.md) lists the supported proposals and the open caveats.

The following commands show the two counts in the first item:

```sh
find . -name node_modules -prune -o \( -name '*.lean' -o -name '*.smt2' -o -name '*.dfy' \) -print | wc -l
grep -l '_vip43-prove' typescript/vibelang/cases/*/run.mjs | wc -l
```

## Reproduce it yourself

You need Go, Node.js, Bun, and npm. From the repository root, build the compiler and the runtime, and install the pinned stock TypeScript and Effect:

```sh
(cd experiments && bun install --frozen-lockfile)
(cd packages/runtime && bun install --frozen-lockfile)
(cd typescript/tsc && go build -trimpath -o ../built/local/tsc ./cmd/tsc)
ln -sfn "$PWD/experiments/node_modules/effect" packages/runtime/node_modules/effect
typescript/built/local/tsc -p packages/runtime/tsconfig.json

mkdir -p typescript/vibelang/.cache/stock-reference
cp typescript/vibelang/cases/reference-install/package*.json typescript/vibelang/.cache/stock-reference/
(cd typescript/vibelang/.cache/stock-reference && npm ci --ignore-scripts --no-audit --no-fund)
```

Run the acceptance cases. To run a subset, add a case name or a part of one as the last argument:

```sh
cd typescript
R=$PWD/vibelang/.cache/stock-reference
EFFECT_NODE_MODULES=$PWD/../experiments/node_modules \
VIBELANG_RUNTIME=$PWD/../packages/runtime \
VIP7_REFERENCE_CACHE=$R \
EFFECT_TWIN_NODE_MODULES=$R/node_modules \
VIBELANG_MATCH_REFERENCE_NODE_MODULES=$R/node_modules \
  node vibelang/harness.mjs --jobs 4
```

Run the Go tests of one package, and the saved inputs of one fuzz target:

```sh
cd typescript/tsc
go test ./internal/vibelangprotocol/ ./internal/vibelangestree/
VIBELANG_FUZZ_REQUIRE=1 EFFECT_NODE_MODULES=$PWD/../../experiments/node_modules \
  go test -short ./internal/vibelangfuzz/ -run 'FuzzVIPDifferential'
```

Check the example projects:

```sh
VIBELANG=$PWD/typescript/built/local/tsc VIBELANG_BINARY=$PWD/typescript/built/local/tsc \
  sh scripts/check-examples.sh
```
