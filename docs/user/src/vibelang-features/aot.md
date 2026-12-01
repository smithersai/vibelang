# Ahead-of-time compilation (`vibelang aot`, experimental)

`vibelang aot` compiles a whole `.vibe` program, its entry and the local `.vibe` and `.ts` modules it imports, into one standalone Bun executable that does not run Effect's fiber runtime. Typed errors become a result slot instead of a `Cause`, a service read becomes a field load, `scoped` and `acquireRelease` become `try`/`finally`, and a `try.all` or `for concurrent` over a Sendable kernel runs on a pool of Worker threads.

The command is experimental. It is separate from `vibelang -p .`: a project that never calls `vibelang aot` compiles exactly as before, and `vibelang-runtime` does not import its runtime. A program that uses a form AOT's checks recognize as unlowered fails with a diagnostic and writes no output. The checks catch generated code that does not parse or reads a name it never defines, and declarations that shadow a lowered intrinsic. They cannot see a form the emitter translates into valid but different TypeScript; the differential oracle and the corpus below are the guard against that, so use AOT on the forms the table lists. `-o` never overwrites a source the program was loaded from.

```sh
vibelang aot app.vibe -o app            # standalone executable ./app
vibelang aot app.vibe --emit-only       # write app.aot.ts (and app.aot.worker.ts) instead
vibelang aot app.vibe --report          # also print the analysis: tiers, services, kernels
```

With a released Bun, `vibelang aot` builds with `bun build --compile`, and the Worker module is bundled as a second entry point. With a Bun AOT build that has the `bun compile` subcommand (pass it with `--bun` or `BUN_AOT_BIN`), it builds with `bun compile --trim`, and `--explain` passes through. `--threads N` sets the Worker pool size (default 8; 1 disables the pool). npm imports, such as `effect` for the EffectBridge, resolve from the `node_modules` of the entry's project.

## Supported subset

Each row names the test that holds it. "Differential" means the [differential oracle](#how-it-is-verified) runs the same program under Effect 4 and under AOT and compares results, logs and exits.

| Form | Status | Evidence |
| --- | --- | --- |
| `effect function`, `try`, `throw` of a declared `error`, `catch`, `match` on error tags | Compiles | Differential (`nested-catches`, `match-*`, `catch-recovers-typed-failure`) |
| Evaluation order of `target op= try f()` and of the fields of `throw new E({ … })`; default and rest parameters of nested arrows | Compiles | `TestReviewAssignmentEvaluatesTargetFirst`, `TestReviewUnboxedErrorFieldsKeepSourceOrder`, `TestReviewNestedArrowKeepsDefaultAndRestParams` (expected output taken from the same program under Effect 4) |
| `is` pattern with a binding in an `if` condition | Compiles | `TestReviewIsPatternInIfCompiles` (not differential; other `is` homes are not verified) |
| `service`, `Layer.succeed`, `Layer.merge`, `provide` blocks, nested overrides | Compiles | Differential (`merged-services`), `TestNestedProvideOverride` |
| `scoped`, `acquireRelease` (LIFO release, finalizer failures), `uninterruptible` | Compiles | Differential (`scoped-*`, `second-acquire-failure`), `TestScopedLIFOCleanupAndMasks` |
| Deep and async recursion of effect functions | Compiles | Differential (`recursion-*`), `TestDeepRecursionTrampoline` |
| `try.all` and `for concurrent` over a Sendable kernel (numbers, booleans, numeric `data`/`schema`) | Compiles to the Worker pool | Differential (`sendable-parallel`), `TestSendableStructKernelRunsOnWorkerPool`, benchmark B5 |
| `try.all`, `for concurrent` over a kernel that is not Sendable | Compiles, runs on the calling thread | `TestNonSendableClosureFallsBackToSingleThread` |
| `fork`, `fork.scoped`, `fork.detached`, `join`, `try.race`, `try.any`, `try.allSettled` | Compiles | `TestForkJoinSuccessAndTypedError`, `TestTryRaceCancelsLoser`, `TestTryAnyAndAllSettled` (not differential) |
| `data` records and variants, `match` on their tags in plain functions | Compiles | `TestDataRecordAndVariantMatch` (not differential) |
| Effect 4 values from `import … from "effect"` run with `try` | Compiles through the EffectBridge | Differential (`catch-preserves-defect`, `-interrupt`, `-compound-cause`) |
| Local `.vibe` and `.ts` imports | Compiles into one module | `TestAOTE2EMultiModuleAndFixtures/multi-mod` |
| `runSync` and `runPromise` entry calls | Compiles | Differential (every scenario settles through them) |
| `.vibe` import of `@effect/*` or `vibelang-runtime` | Diagnostic `AOT001` | `TestVibeImportOfEffectPlatformIsRejected` |
| Effect modules used as values in `.vibe` (`Console`, `Schema`, `Equal`, …) | Diagnostic `AOT003` | `TestUnloweredEffectModuleIsLocatedInSource` |
| `effect` arrows and methods in object literals, `effect` methods in classes, `effect function*` producers, pipe `%` placeholders, effectful defaults in a `catch` handler's destructuring | Diagnostic `AOT002` | `TestEachUnloweredFormIsReported` (one program per form) |
| Generic `data` declarations | Diagnostic `AOT003` | `TestCorpusGapsBecomeDiagnostics/data-declaration` |
| A declaration named like a lowered intrinsic (`succeed`, `fail`, `sync`, `fork`, `join`, `provide`, `Effect`, …) in a program that calls that name | Diagnostic `AOT004` | `TestShadowedIntrinsicIsReported` |
| Import cycles, unresolved local imports, one top-level name declared in two modules | Error before analysis | `TestAOTE2ECorpusCoverage` (`module graph`) |

Over the acceptance corpus (`TestAOTE2ECorpusCoverage`, 1,051 cases with a `main.vibe` and an expected stdout), AOT compiles 625 cases and reports a diagnostic or module-graph error for 426. Of the compiled cases, the 5 whose expected stdout AOT can produce on its own match exactly; the other 620 compile cleanly but have no stdout oracle that runs without Effect, so they are checked statically only. The 625 compiled cases are pinned in `internal/vibelangaot/testdata/aot-corpus-emitted.txt`: the test fails when one of them stops compiling.

### Diagnostics

| Code | Meaning |
| --- | --- |
| `AOT001` | A `.vibe` file imports an Effect platform package or the VibeLang runtime. AOT lowers neither their runners nor their services. |
| `AOT002` | The generated TypeScript does not parse: AOT has no lowering for a VibeLang form and copied it. |
| `AOT003` | The generated program reads a name it never defines, usually an Effect module such as `Console`. The diagnostic points at the first identifier with that name in the `.vibe` source, skipping comments and strings, when it finds one. |
| `AOT004` | A declaration shadows a prelude name the backends lower as an Effect intrinsic, so a call to it would compile to the intrinsic. Rename the declaration. |

Compile such a program with `vibelang` instead.

## Native target (preview)

`--target=native --preview-native` compiles to C and builds with `clang`, or `cc` when `clang` is missing. It first runs the same checks as the Bun target. It has no differential oracle, and it is verified only on `experiments/bench/aot/hello.vibe`, `bench_suite.vibe` (identical checksums to Effect 4) and `TestNativeEmitAndExecuteE2E`. Template strings allocate their result on the heap and never free it. `Number(s)` follows JavaScript for strings that hold an integer and stops the program with a message for any other string. Outside that shape it can emit C that does not compile, so it needs the explicit flag.

## Performance

Median time per operation of 3 runs of `experiments/bench/aot/bench_suite.vibe` (AOT) and its Effect 4.1.6 twin `effect-baseline.ts`, measured on 2026-12-01 with Bun 1.4.4 (released; no `bun compile`, so no `--trim`) on a 4-core x86_64 Linux container, 8 Worker threads, `cc` (gcc) for the native preview. `effect-jit` is `bun run`; `effect-compiled` is `bun build --compile`. All four runners printed identical samples and checksums for every benchmark, and the script fails if they do not.

| Benchmark | effect-jit | effect-compiled | aot-bun | aot-native | aot-bun vs effect-jit | aot-bun vs effect-compiled |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| B1b req happy (200k) | 3.0 µs | 2.5 µs | 103.8 ns | 173.4 ns | 29.1x | 23.9x |
| B1c req error 404 (200k) | 3.0 µs | 3.0 µs | 36.5 ns | 25.7 ns | 83.3x | 82.4x |
| B1d req error 401 (200k) | 2.6 µs | 2.5 µs | 18.9 ns | 3.6 ns | 136.2x | 133.3x |
| B2 deepChain(16..23 200k) | 11.2 µs | 10.0 µs | 90.3 ns | 6.7 ns | 124.5x | 110.2x |
| B3 errorLoop(96..103 50k) | 117.0 µs | 109.9 µs | 193.0 ns | 42.9 ns | 606.1x | 569.3x |
| B4 scopedOp (200k) | 5.0 µs | 4.7 µs | 16.2 ns | 1.6 ns | 309.9x | 290.5x |
| B5a parallelCpu(8x50k) | 3.40 ms | 3.26 ms | 1.14 ms | 3.00 ms | 3.0x | 2.9x |
| B5b parallelCpu(8x250k) | 14.76 ms | 15.78 ms | 5.26 ms | 13.23 ms | 2.8x | 3.0x |

Reproduce from the repository root after building `typescript/built/local/tsc` and installing `experiments/node_modules`:

```sh
bash experiments/bench/aot/run.sh 3
```

The single-thread rows measure removing the fiber runtime: typed failures, service reads and scopes cost nanoseconds instead of microseconds. The B5 rows measure the Worker pool on 4 cores. Numbers vary with the machine; the speedup columns are the claim, not the absolute times.

## How it is verified

| Suite | Command (from `typescript/tsc` unless noted) |
| --- | --- |
| Analyzer, emitters, checks, CLI, corpus | `go test ./internal/vibelangaot/...` |
| Differential oracle (Effect 4 versus AOT) | `VIBELANG_FUZZ_REQUIRE=1 EFFECT_NODE_MODULES=$PWD/../../experiments/node_modules go test -short ./internal/vibelangfuzz/ -run AOT` |
| Runtime package | `bun test` in `packages/aot-runtime` |
| Benchmarks | `bash experiments/bench/aot/run.sh` from the repository root |

The Z3 and Dafny proofs in `internal/vibelangaot/proofs` run when `z3` and `dafny` are on `PATH`; without them the tests check the proof files' structure only. On 2026-12-01 the Z3 obligations and their mutation checks passed with Z3 5.4.1; the Dafny proofs were checked structurally only. The typed-access and `--trim` gates (`TestAOTExplainAndTrimGate`) need a Bun AOT build and skip on a released Bun.
