# Local verification

On Linux, the TypeScript core workflow builds the pinned Lean models and compares compiler, source map and starter results against them. The macOS and Windows jobs run the Node suites without Lean.

Use the Node version declared in `packages/compiler/package.json` and install the Lean toolchain in `verify/lean/lean-toolchain` through elan. From the repository root run

```sh
npm ci --prefix packages/compiler
npm ci --prefix packages/create-vibelang
npm run verify
```

This builds all default Lake targets, checks the playground, release-note publication, the proposal generator and editor activation, runs both Node package suites with their Lean comparisons enabled, benchmarks source map lookup and exercises the packed consumer. The benchmark checks projection counts and coordinate checksums while reporting median timings. A missing tool, failed proof or disagreement between a model trace and an observed result fails the command. The compiler and starter keep their normal Node-only test commands.

To repeat just one comparison suite, use `VIBELANG_CHECK_PROJECT_PROOF=1 npm test` or `VIBELANG_CHECK_STARTER_PROOF=1 npm test --prefix packages/create-vibelang`.

## What the comparisons establish

* `Playground.lean` proves recovery of declaration keywords for the eight playground roles, assuming the parser correctly identifies declaration boundaries. The comparison checks 128 generated sources with repeated names, comments, strings and regular expressions, then checks a multi-file project through the development CLI. It shares the compiler’s TypeScript dependency and does not require a site installation.
* `Archives.lean` proves that reordering a set of distinct file names does not change their canonical offsets. It checks directory accounting, the requirement for exactly one archive per pack report and the effect of the latest platform selection. `node --test verify/current/archives.test.mjs` compares the model with 128 generated extension archives and 64 platform subsets. On POSIX systems, it runs real offline `npm pack` and the repack CLI for three report formats. A temporary wrapper changes only the report shape. This checks the archive bytes and platform manifests without a registry or a second npm installation. The model assumes correctly parsed lengths and names. The separate `node --test scripts/release/repack.test.mjs scripts/release/zip-times.test.mjs` suites need the starter dependencies and the `tar` and `unzip` commands.
* `Prepare.lean` proves rollback is idempotent and preserves later edits or deletions when journal entries identify complete file contents. It also checks how a root workspace follows each manifest section and which alpha notice advances. `node --test verify/current/prepare.test.mjs` compares 405 recovery schedules, 256 dependency combinations and 64 notices with Lean. A write count checks for repeated edits in one release. Five child processes exit between writes, then the CLI recovers on disposable checkouts. The proof assumes atomic file replacement. A POSIX test observes rollback through an open file descriptor. No test attempts a system power loss.
* `Release.lean` models a claimed change entry, a later save to its original path and successful or interrupted publication. The filesystem comparison exercises all 64 outcomes for five entries and retries the fold. It interrupts before the write, so the proof does not address crashes during a write. A CLI check compares the preview with the published notes, including generated MDX when the temporary directory supports the site tool’s POSIX imports.
* `Labels.lean` proves a round trip for inline labels containing backticks or table separators, assuming no literal backslash in the original text. `node --test verify/current/*.test.mjs` runs the VIP-80 example and 128 seeded labels through the current site generator. The checks compare the sidebar, MDX title and exported Markdown title without building the site or installing its dependencies.
* `Discovery.lean` models a single recovery claim per missing-server episode and TypeScript ownership after an editor handoff. The editor test loads the original extension in a simulated VS Code host. It runs all 24 combinations of mode, built-in extension, editor and Tsgo preference. The POSIX recovery test starts the selected compiler over stdio and verifies a diagnostic while the simulated install prompt is pending. The host fixture does not run VS Code itself.
* `Project.lean` checks a model of diagnostic identity, publication of complete builds, independent import and require bindings, extension rules, project reference redirects, import observation and case-sensitive ownership. The Node fixtures compare counts, output revisions, loaded values, diagnostic codes, dependency reloads and file ownership to model traces.
* `SourceMap.lean` proves that projections in either direction stay in bounds and preserve order at a fixed bias for any sequence of in-bounds single replacements. Offsets strictly outside each replaced range round-trip. At offset zero, an edit has no copied span to its left, so a range end follows the first replacement. The compiler tests compare both directions and biases at every UTF-16 offset over 81 single replacement sizes and 975 pairs of edits. The pairs start from three code units, use every valid range at each stage and insert zero to two units per edit. A separate seeded test compares multi-edit stages with a linear lookup oracle. Packed CommonJS and ESM consumers also type-check and execute a plugin.
* `Starter.lean` checks a model of directory handling, escaping, naming, metadata and installation steps. The kernel also checks the text of the starter README. The Node suite compares the projected decisions to the same expectations used for real CLI runs.

Each proof applies to its model under the stated assumptions. The comparisons are sampled checks of the JavaScript implementation.

## Homepage and clipboard in Chromium

Run `npm run verify:browser` with Chromium and the site's Playwright, React, React DOM, MDX and esbuild packages available. To use an isolated installation, point `VIBELANG_BROWSER_MODULES` at the directory containing `playwright@1.66.1`, `react@19.2.9`, `react-dom@19.2.9`, `@mdx-js/mdx@3.1.1` and `esbuild@0.28.2`. Set `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` to use an existing Chrome executable.

This suite serves the homepage MDX, CSS and checked-in fonts to a local browser context with external requests blocked. It checks 64 viewport widths with 24 px gutters. It bundles the React copy controls with unrelated chapter navigation omitted and supplies a controlled clipboard to test delayed completions, rejected writes, mobile announcements, button sizes and light and dark contrast. `Layout.lean` proves width bounds and monotonicity in the test host and that an older completion cannot replace a newer result. Each of the two buttons is the latest request for all four success and failure pairs in both completion orders. The browser checks complement the built-site tests in `site/scripts`.

## Pre-extraction regressions

Run `npm run verify:history` from a checkout containing commits `1ac0a8445f6577b0d679a575c30fc0e1915e9347` and `64790727a2941506497f87882a9dfa5f84f585d6` with the same prerequisites. This command reads a fixed list of helpers from the final tree before the TypeScript extraction and, for the retired `--fix` refusal protocol, the final tree before its removal. It requires historical Git objects, so it runs separately from `npm run verify`. It writes only disposable fixtures and never checks out an old branch.

The suite exercises migration planning, forced Bun checks, TSX and Vibex platform splitting, module lookup and the match cache. Project builds use the current TypeScript compiler package. The isolated cache test transpiles the historical cache module and supplies an empty module for its unrelated Effect version check. It measures captured Map allocations instead of setting a machine-dependent latency threshold.

`History.lean` models dependency closure, flag preservation, sibling naming, lookup order and repeated observations. The tests compare actual planning and lookup results with Lean for 256 graph changes and all 16,384 file-presence combinations.

The loader fixtures also cover long directive lines, virtual IDs, warning isolation, source listing costs, JSX output selection, authoritative source maps, live exports and shared AST locations. The Lean comparison checks all 16 nonempty diagnostic-path visibility combinations and twelve explicit versus inferred source choices.

Archived declaration tests exercise inherited JSONC, declaration redirects, imported source roots and cleanup. Lean checks 16 project ownership and inheritance combinations and 32 cleanup cases, including overlapping targets. A work-count test cleans 256 declarations under an explicit root without constructing a TypeScript program, then confirms an inferred root does construct one.

The archived import checks compare 4,096 source and index combinations and 48 test runner binding cases with Lean. They also run a rewritten module through the current compiler and count resolver probes and TypeScript parser loads.

Archived diagnostic gates compare 88 severity and ownership combinations, 256 completion and crash scenarios, and 256 baseline multiplicity pairs against Lean. A real compiler failure supplies the baseline diagnostics. The old protocol tests read the diagnostic text and refusal records without executing an obsolete compiler.

The receipt checks exercise failed writes, hard-linked snapshots, compiler progress, split UTF-8 output and formatter commands near the byte limit. The byte-bound proof assumes each escaped argument fits alone alongside the prefix. Tests invoking the old Bash helper or directory fsync run on POSIX hosts. They create only disposable files, including a child script used to capture arguments.

The package fixtures invoke offline `npm pack --ignore-scripts` and execute a local consumer from the materialized bytes. The tests extract only the indicated top-level packing declarations and Node imports from the archive, avoiding the full migration workflow. Lean checks 128 single-file publication decisions and 32 companion exclusions. npm 11 may also pack the historical nested `.npmignore` and `.gitignore` under `.vibelang/js/`. The suite reports those separately and still checks for unexpected code, declarations, caches and receipts.

## Native compiler before extraction

For the retired pattern-matching syntax use the official 0.0.16 native VibeLang compiler, `vibelang-runtime@0.0.16` and `effect@4.1.6`. Supply absolute paths to the trusted executable and package directories. The checks use temporary projects and do not install packages or replace the current compiler.

```sh
export VIBELANG_ARCHIVED_COMPILER=/path/to/vibelang
export VIBELANG_ARCHIVED_RUNTIME=/path/to/node_modules/vibelang-runtime
export VIBELANG_ARCHIVED_EFFECT=/path/to/node_modules/effect
npm run verify:native
```

The release tested locally was built at `f4bf2ff93ee5fa0592457e5be91696a7b57e5865`. It includes #689, #690 and #691, and predates the compiler-side inline-cache change for #692. The tests check actual diagnostics, parse emitted JavaScript even on recovery and execute valid match arms with the release runtime. `Match.lean` models nested presence checks, arm recovery, and typo precedence. Compiler diagnostics are compared with its finite predictions.

The same native command exercises loader publication after failed builds (#330), three recompiles with genuine Vibex type errors (#347), ten direct and index imports (#348), and file names, source maps and declaration maps under three JSX modes (#349). The suffix check compares the release against a TypeScript TSX twin and executes the React-mode output. `Outputs.lean` models replacement, source selection, affected imports and output suffixes.

For Bun preload regressions use the same environment plus `VIBELANG_ARCHIVED_PACKAGE` pointing to the installed `vibelang@0.0.16` package directory containing `bun.mjs`. Put Bun on PATH (verified with 1.4.1) and run `npm run verify:preload`. The suite disables automatic installation and puts runtime and compiler caches inside temporary projects. It compares seven Vibex import forms against native TSX before and after edits (#350), checks encoded and literal file identity, exercises cached source moves, and passes build definitions to Vibe modules. The Lean comparison models independently selected targets after resolution.

The native bridge checks cover inline catch identity (#331), module-body extension choices (#333), and plain Effect.fn callbacks and immediate callable arguments (#334). The released compiler accepts the installed Effect identity, so the negative control uses a mapper explicitly annotated as throwing. The tests compare successful values and defect identity, emitted TypeScript-twin declarations and 48 traces from zero to four executions. `Bridges.lean` models the nonthrowing identity, extension policy and repeated callback phases. This release no longer has `--fix`. These fixtures exercise the resulting code contracts and do not test that retired rewriter's refusal counts or its generated text.

## Wiki planning

Run `npm run verify:wiki` with Bun, the three `verify:native` variables and the repository tools' installed packages. The last group defaults to `.smithers/node_modules`. To use an isolated install, point `VIBELANG_WIKI_MODULES` at a directory with `@smthrs/targets`, `vibelang` and their dependencies at the versions in `.smithers/package.json`. No publisher or hosted build service is called.

The test loads all three package declarations with Bun, uses the real Smithers target metadata and filegroup expansion, and requires a synchronous compiler result. It compares 64 generated wiki paths with the Lean predictions, removes a referenced note, checks that the CLI reports the broken link and restores the note. `Wiki.lean` proves the anchor and path-list properties assuming workspace-relative declarations. The runtime checks cover actual glob expansion and the compiler peer.

## Retired fix command

Use a clone containing the pre-removal tree listed under historical verification, including its source fixtures. The official 0.0.12 release still implements the command. Set paths to the trusted native executable and to the package directories for `vibelang-runtime@0.0.12` and `effect@4.1.1`.

```sh
export VIBELANG_FIX_COMPILER=/path/to/0.0.12/vibelang
export VIBELANG_FIX_RUNTIME=/path/to/0.0.12/node_modules/vibelang-runtime
export VIBELANG_FIX_EFFECT=/path/to/0.0.12/node_modules/effect
npm run verify:rewrites
```

The suite replays the original #331 and #334 source fixtures in temporary projects. It checks exact fixed text, diagnostics, a second pass, runtime calls and declaration equivalence. For #334 it compares the precise refused source spans before and after the redundant import is removed. The model in `Bridges.lean` proves that invoking a wrapper any number of times adds no new refusal and that scoped rewrites skip these refusals. The comparisons cover direct and named callbacks, immediate callable arguments, a builder without a callback and both scoped modes. The proofs cover the model and leave the actual parser, rewriting algorithm and span calculation to the executable checks.

## Archived compiler corpus

Use the same environment as `verify:native` and a clone containing tree `f4bf2ff93ee5fa0592457e5be91696a7b57e5865`. Run `npm run verify:corpus`. The command uses Git to read pinned files into temporary projects and runs 3,858 no-emit builds and one independent emit check. It takes several minutes. No archived scripts, package hooks or generated programs run.

The suite reads 1,853 single-source fixtures and 76 additional projects with all sibling inputs explicitly listed. Of these, 385 include references to the pinned Effect or VibeLang runtime. The suite excludes pending cases, stubs, unresolved dependencies, long inputs and projects requiring external declaration checking. A clean or result header checks that the compiler accepts the source. An error header supplies the expected set of error codes, following the historical harness. Each project compiles separately using `--build --noEmit` so a syntax error in one project cannot hide another's semantic errors.

The separate emit check exercises an output collision between `App.vibe` and `App.vibex`. It requires TS5056 and confirms that the compiler leaves the conflicting JavaScript file unwritten.

Each no-emit build must produce a build record naming all its source roots, even when no errors occur. For 350 fixtures, archived snapshots provide exact positions, severity, order and repeated diagnostics. For another comparison, 192 fixtures supply 491 message fragments. Each fragment must appear in its own project’s output before and after padding. Embedded references to source lines move along with the diagnostic.

For nine projects without historical snapshots, `corpus/locations.tsv` records the ordered locations, severities and codes of 54 diagnostics from a separate 0.0.16 replay. These projects showed count changes between archived runs with identical error code sets. Some inputs changed between releases. This file pins the release behavior, without attributing a change to the compiler alone.

For 969 negative fixtures without a snapshot, the checks also count each error code. The historical headers specify sets, so repeated occurrences in a header are only a starting point for this separate regression check. `multiplicities.tsv` records all 288 differences between the header counts and observed 0.0.16 counts. For example, `EK0403x3` means three errors with that code. The other 681 fixtures must match their header counts exactly. These observations describe one release. They do not establish the intended number of errors. If a count changes, inspect the individual locations before updating the recorded difference.

A seeded second pass inserts one to seven lines of blank space or Unicode comments after each header. `Corpus.lean` proves that shifting source locations this way is reversible, preserves the ordered code sequence including repetitions and composes across edits. Node passes the original traces to this model and checks every shifted file, row, column, severity and code against the new compiler output. Lean also counts errors separately from warnings and proves that dropping a leading error reduces its count by one. Configuration and sibling locations must stay fixed. This is a location model. The header checks provide independent evidence about the actual diagnostic policy.

One release discrepancy remains visible in every run. In `vip79-defer-sync-throws.fail`, both `--build` and a standalone `-p` compile report EK0403 and omit the header's EK7903. The suite records that exact difference and fails if the set of differences changes.

## Editor bundle

To exercise the actual editor build script on generated packages without modifying the extension, point `VIBELANG_ESBUILD` at an installed copy of the esbuild package pinned in `editors/vscode/package.json`, then run `npm run verify:bundle`. Use an installation with the matching native esbuild binary available.

The test bundles 16 combinations of four transitive dependencies using a fixture language client with its own minimatch entry and a conflicting root dependency. It executes each generated CommonJS bundle and checks dependency names, exact notice counts, additional notice files and the exclusion of removed code. An empty notice must stop the build. `Notices.lean` proves that the owner model includes each contributing package exactly once. These checks complement the real VSIX packaging tests in `editors/vscode`.

## Retired Vite plugin

In a clone with the historical compiler tree, provide installed package directories with their own dependencies available. These checks use Vite 8 (tested on 8.3.4) and the plugin's archived dependency versions.

```sh
export VIBELANG_VITE=/path/to/node_modules/vite
export VIBELANG_MAGIC_STRING=/path/to/node_modules/magic-string  # 1.4.3
export VIBELANG_REMAPPING=/path/to/node_modules/@jridgewell/remapping  # 2.3.5
npm run verify:vite
```

A real Vite build checks 42 asset queries with same-stem Vibe modules. Additional hook checks exercise Vitest defaults, delegated resolver options, aliases after edits, virtual modules and custom queries. An instrumented compiler backend supplies repeated diagnostics and a shared source map to test warning limits, consumer mutations, generated-file invalidation, watch inputs and close behavior. `Vite.lean` models asset preference, the cap on fresh warnings and suppression accounting. The 10,000-warning probe measures formatting work and output counts.

For the native backend comparison, set the same variables as above and the four `VIBELANG_ARCHIVED_*` paths for the compiler, runtime, Effect and package from the native and Bun checks. Run `npm run verify:vite-native`. This check uses Node and the native compiler, without requiring Bun.

The native comparison drives both dependency scanner hooks through 16 combinations of compiler-inserted imports and checks generated Vibex module bodies. It also builds a JSX library with Vite and executes the resulting module. Simulated Vite graphs exercise 32 real contract edits, including cycles, followed by deletion and recreation of a dependency. `Vite.lean` proves the selection rules for required imports and hot-update roots given the feature bits, direct changes, compiler outputs and error status. The comparison tests these predictions against the hooks. It does not model the dev server or the compiler internals.
