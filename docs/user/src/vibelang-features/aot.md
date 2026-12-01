# Ahead-of-time compilation (`vibelang aot`, experimental)

`vibelang aot` compiles a whole `.vibe` program, its entry and the local `.vibe` and `.ts` modules it imports, into one standalone Bun executable that does not run Effect's fiber runtime. Typed errors become a result slot instead of a `Cause`, a service read becomes a field load, `scoped` and `acquireRelease` become `try`/`finally`, and a `try.all` or `for concurrent` over a Sendable kernel runs on a pool of Worker threads.

The command is experimental. It is separate from `vibelang -p .`: a project that never calls `vibelang aot` compiles exactly as before, and `vibelang-runtime` does not import its runtime. A program that uses a form AOT cannot lower fails with a diagnostic and no output; AOT never writes a program it could not lower.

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
| `is` patterns, `effect` arrows and methods in object literals and classes, `effect function*` producers, pipe `%` placeholders, defaults in `catch` bindings | Diagnostic `AOT002` or `AOT003` | `TestUnloweredSyntaxIsReported`, `TestCorpusGapsBecomeDiagnostics` |
| Import cycles, unresolved local imports, one top-level name declared in two modules | Error before analysis | `TestAOTE2ECorpusCoverage` (`module graph`) |

Over the acceptance corpus (`TestAOTE2ECorpusCoverage`, 1,051 cases with a `main.vibe` and an expected stdout), AOT compiles 645 cases and reports a diagnostic or module-graph error for 406. Of the compiled cases, the 5 whose expected stdout AOT can produce on its own match exactly; the other 640 compile cleanly but have no stdout oracle that runs without Effect, so they are checked statically only.

### Diagnostics

| Code | Meaning |
| --- | --- |
| `AOT001` | A `.vibe` file imports an Effect platform package or the VibeLang runtime. AOT lowers neither their runners nor their services. |
| `AOT002` | The generated TypeScript does not parse: AOT has no lowering for a VibeLang form and copied it. |
| `AOT003` | The generated program reads a name it never defines, usually an Effect module such as `Console`. The diagnostic points at the first use in the `.vibe` source when it finds one. |

Compile such a program with `vibelang` instead.

## Native target (preview)

`--target=native --preview-native` compiles to C and builds with `clang`, or `cc` when `clang` is missing. It first runs the same checks as the Bun target. It has no differential oracle, and it is verified only on `experiments/bench/aot/hello.vibe`, `bench_suite.vibe` (identical checksums to Effect 4) and `TestNativeEmitAndExecuteE2E`. Outside that shape it can emit C that does not compile, so it needs the explicit flag.

## Performance

Median time per operation of 3 runs of `experiments/bench/aot/bench_suite.vibe` (AOT) and its Effect 4.1.6 twin `effect-baseline.ts`, measured on 2026-12-01 with Bun 1.4.4 (released; no `bun compile`, so no `--trim`) on a 4-core x86_64 Linux container, 8 Worker threads, `cc` (gcc) for the native preview. `effect-jit` is `bun run`; `effect-compiled` is `bun build --compile`. All four runners printed identical samples and checksums for every benchmark, and the script fails if they do not.

| Benchmark | effect-jit | effect-compiled | aot-bun | aot-native | aot-bun vs effect-jit | aot-bun vs effect-compiled |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| B1b req happy (200k) | 10.4 µs | 9.3 µs | 364.2 ns | 61.5 ns | 28.7x | 25.5x |
| B1c req error 404 (200k) | 13.2 µs | 15.7 µs | 105.8 ns | 17.3 ns | 125.1x | 148.1x |
| B1d req error 401 (200k) | 13.6 µs | 16.2 µs | 62.6 ns | 12.6 ns | 217.3x | 259.4x |
| B2 deepChain(16..23 200k) | 50.4 µs | 63.6 µs | 227.2 ns | 17.4 ns | 221.9x | 280.1x |
| B3 errorLoop(96..103 50k) | 649.6 µs | 693.5 µs | 874.3 ns | 178.5 ns | 743.0x | 793.2x |
| B4 scopedOp (200k) | 25.4 µs | 27.4 µs | 31.9 ns | 2.4 ns | 795.1x | 858.3x |
| B5a parallelCpu(8x50k) | 8.79 ms | 11.21 ms | 5.32 ms | 7.17 ms | 1.7x | 2.1x |
| B5b parallelCpu(8x250k) | 52.47 ms | 50.83 ms | 18.77 ms | 19.71 ms | 2.8x | 2.7x |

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

The Z3 and Dafny proofs in `internal/vibelangaot/proofs` run when `z3` and `dafny` are on `PATH`; without them the tests check the proof files' structure only. The typed-access and `--trim` gates (`TestAOTExplainAndTrimGate`) need a Bun AOT build and skip on a released Bun.
