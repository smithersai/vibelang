---
lifecycle: artifact
date: 2026-11-28
---

# Bun AOT Internals and Effect-Aware AOT Compilation for VibeLang

Research and working implementation for VibeLang, observed 2026-11-28. Machine: Apple Silicon ARM64 (`Darwin 25.2.0`). Software: `bun 1.4.6-canary.1+618c2546e` (tip of `oven-sh/bun` `main`, containing the rewritten November 2026 AOT compiler), `effect@4.1.6`, Apple `clang` (`-O3 -std=c17 -pthread`), and VibeLang `0.0.15` (`typescript/tsc` Go compiler). Benchmarks reproduce with [experiments/bench/aot/run.sh](../../experiments/bench/aot/run.sh); see [Ahead-of-time compilation](../user/src/vibelang-features/aot.md) for the numbers measured for the alpha.

## Summary

Bun's rewritten November 2026 Ahead-of-Time compiler (`bun compile` / `bun build --compile --aot`) no longer uses JavaScriptCore's B3 JIT backend from the earlier October 2026 PR #45631 prototype noted in [native-backend.md](native-backend.md). Instead, it pairs a brand-new Rust front end (`oven-sh/bun/src/aot/` + `bun_sema`) with a custom 6-stage C++ native backend in `oven-sh/WebKit/Source/JavaScriptCore/aot/` (`Scan -> Link -> Plan -> Walk -> Emit -> Image`) that performs whole-program points-to analysis, fixed struct layouts, escape analysis, scalar replacement, scalarized register returns, union switches, and direct ARM64/x86_64 codegen (`machine/`) into a JIT-less executable.

Yet **vanilla Effect 4 remains the worst-case workload for vanilla Bun AOT**:
- Importing `effect@4.1.6` pulls **257 modules** into the benchmark program (`bun build experiments/bench/aot/effect-baseline.ts`, reproduced with Bun 1.4.4), and `bun compile --explain` reports thousands of untyped causes in them (canary only, not reproduced).
- `yield* Users` (dynamic string-keyed `Context` lookup) is reported by the canary's `--explain` among the worst performance bottlenecks (not reproduced).
- Every `Effect.gen` / `Effect.fn` routes through the megamorphic `FiberImpl.runLoop` (`current["~effect/Effect/evaluate"](fiber)`), forcing every error, service result, and `acquireRelease` resource to escape into `effect/dist/internal/core.js` and defeating `AOTWalkEscapeAnalysis` and `AOTWalkScalarReplacement`.
- `effect/dist/Redactable.js:110` (`eval`/`new Function`) and `effect/dist/internal/effect.js:329` (dynamic `import`/`require`) poison Bun AOT's `--trim` pass (little is trimmed; canary only, not reproduced) and block `--disallow-code-generation-from-strings=strict`.
- `Effect.all(..., { concurrency: "unbounded" })` runs all fibers cooperatively on one JS thread.

Because VibeLang already parses and statically tracks `A!E!R` (`effect`, `try`, `throw`, `catch`, `error`, `service`, `provide`, `match`, `scoped`, `acquireRelease`, `try.all`, `for concurrent`), we implemented **`vibelang aot`** directly in the VibeLang Go compiler ([vibelangaot](../../typescript/tsc/internal/vibelangaot/model.go)) with two working backends:

1. **`vibelang aot --target=bun`**: Performs whole-program Effect tier analysis (`Pure`, `SyncFail`, `Async`), eliminates the Effect 4 fiber trampoline completely (no `effect` import unless the program bridges Effect 4 values), lowers `service` reads to fixed-offset `$AppEnv` loads, lowers `error`/`catch`/`match` to zero-allocation unboxed `$EffectRT` register slots + integer tag dispatch, lowers `scoped` + `acquireRelease` to native `try/finally` (enabling Bun AOT escape analysis to remove resource allocations), and automatically extracts Sendable parallel `try.all`/`for concurrent` kernels into a compiled `SharedArrayBuffer` + `Atomics` multi-core Worker pool bundled inside the same standalone Bun AOT binary.
2. **`vibelang aot --target=native --preview-native`** (preview, verified on the benchmark fixtures only): Compiles the `.vibe` program directly to typed C23 (`clang -O3 -pthread`) linked with a zero-allocation `VibeRT` error-union runtime and a cache-line-isolated M:N work-stealing `pthread` pool (`VibePool`) with Go-style spin-then-park wakeups and atomic structured cancellation.

### Measurements

The speedup, binary-size, startup and RSS tables first published here were measured on 2026-11-28 on Apple Silicon with an unreleased Bun canary that has the `bun compile` AOT subcommand. They could not be reproduced for the alpha (released Bun 1.4.4 has no `bun compile`, and the verification machine is x86_64 Linux), so they were removed. The reproduced numbers, with the command that produces them, are in [Ahead-of-time compilation](../user/src/vibelang-features/aot.md#performance).

---

## 1. How Bun's Rewritten AOT Compiler Works (`oven-sh/bun` + `oven-sh/WebKit`)

Verified directly from `oven-sh/bun` (`src/aot/`, 801 Rust files) and `oven-sh/WebKit` (`Source/JavaScriptCore/aot/`):

1. **Front End in Rust (`oven-sh/bun/src/aot/` + `bun_sema`):**
   - Resolves the module graph from entrypoints and static `new Worker(...)` URLs (`src/aot/compile/guessed_workers.rs`, `WorkerEntryRecord`).
   - Runs Bun's custom Rust TypeScript checker (`bun_sema` / `bun_sema_driver`). Type errors fail the build; TypeScript types are lowered as *speculations* (never blindly trusted for memory safety because of `any`/`as`/`JSON.parse`).
   - Computes reachable builtins and removable runtime features (`--trim`). Any reachable `eval()`/`new Function()` or dynamic `import()` forces `--trim` to keep unused APIs.
   - Serializes the whole program into binary **BTIR** (`Magic = 0x52495442`, schema shared via `Source/JavaScriptCore/aot/ir/AOTSchema.def`) and invokes the C++ engine through `Bun__AOT__*` FFI (`src/aot/engine.rs`).

2. **Six-Stage Native Engine in C++ (`Source/JavaScriptCore/aot/`):**
   - **Stage 1 — Scan (`facts/AOTScan.cpp`):** Parallel per-function thin summaries (`AOTThinSummary.h`) capturing allocations, accesses, calls, exceptions, and environment captures without retaining local IR.
   - **Stage 2 — Link (`facts/AOTLink.cpp`):** Whole-program points-to analysis, call graph construction, union tagged maker discovery (`AOTLinkUnionTaggedMakers.cpp`), field/result type propagation, and coroutine linking.
   - **Stage 3 — Plan (`plan/`):**
     - Assigns fixed struct layouts (`AOTFieldsStorage`, `AOTSlotPlan`, `AOTShapeTest`) and unboxed representations (`Int32`, `Int64`, `Double`, `OptionalInt64`, `OptionalDouble`, `Cell`, `Cell32` compressed 32-bit pointers under the 32 GB per-thread heap limit).
     - Plans custom direct calling conventions (`AOTCallingConventions`), **scalarized multi-word return values** (`AOTScalarizedResults` — returning small structs in registers without heap allocation), **promoted environments** (`AOTPromotedEnvironments`), **tail calls** (`AOTTailCallPlan`), and **non-suspending coroutines** (`AOTCoroutinePlan`).
   - **Stage 4 — Walk (`walk/`):** Callers-before-callees optimization pass building `Code`: inlining (`AOTWalkInlining`), escape analysis (`AOTWalkEscapeAnalysis` — `SlimInFrame`/`ObjectInFrame`), scalar replacement (`AOTWalkScalarReplacement`), discriminated union switches (`AOTWalkUnionSwitches`), coroutine promise elision (`AOTWalkCoroutineCalls`, `AOTWalkCoroutinePromiseAll`), and dead-code sweep (`AOTSweep`).
   - **Stage 5 — Emit (`codegen/`, `machine/`):** Custom native backend (not LLVM, not B3/Air for JS!) doing block ordering, linear/graph register allocation (`AOTMachineAllocator`), instruction fusion, ARM64/x86_64 encoding (`AOTMachineEncoder*`), and optional pointer authentication (`ENABLE_RETURN_ADDRESS_SIGNING`).
   - **Stage 6 — Image (`image/`):** Links machine code, string tables, layout descriptors, coroutine `SavedFrame` maps, and optional `--aot-order` PGO layout into a JIT-less Bun executable retaining JSC's GC, strings, arrays, and runtime helpers (`runtime/`, `object/`, `stubs/`).

3. **Why Vanilla Bun AOT Cannot Multi-Thread JS Fibers Automatically:**
   - Each JSC `VM` / `Heap` is strictly single-threaded. `Worker` threads compile into the same AOT executable, but each `Worker` runs an isolated `VM` + `Heap` and shares memory only through `SharedArrayBuffer` + `Atomics` (or structured cloning).
   - Effect's type system (`A!E!R`) solves the soundness problem that blocks JS auto-parallelization: a pure/Sendable `effect` function with `R = never` (or Sendable services) and value-type parameters can be proven safe to execute across OS threads simultaneously.

---

## 2. Architecture of `vibelang aot`

Implemented in four modular Go packages under `typescript/tsc/internal/vibelangaot/`:
- [vibelangaot](../../typescript/tsc/internal/vibelangaot/analyze.go) (`model.go`, `ast_match.go`, `analyze.go`, `analyze_flow.go`): Parses `.vibe` via VibeLang's TypeScript 7 parser, registers `error`/`service`/`Layer.succeed`/`effect function`/`plain function` declarations, runs a fixed-point call graph pass computing `CanFail`, `UsesRT`, `NeedsEnv`, `CanSuspend`, `UsesScope`, `EffectTier`, and extracts Sendable `ParallelKernel`s from `try.all` and `for concurrent`.
- [bunemit](../../typescript/tsc/internal/vibelangaot/bunemit/emit.go) (`emit.go`, `runtime.go`, `stmt.go`, `expr.go`, `worker.go`): Emits zero-`effect`-import, 100%-monomorphic TypeScript + compiled `SharedArrayBuffer`/`Atomics` Worker file and invokes `bun compile --trim --disallow-code-generation-from-strings=strict`.
- [nativeemit](../../typescript/tsc/internal/vibelangaot/nativeemit/emit.go) (`emit.go`, `runtime.go`, `stmt.go`, `expr.go`): Emits typed C23 + stack-allocated tagged `VibeError` union + cache-line-isolated (`_Alignas(128)`) M:N work-stealing `pthread` pool (`VibePool`) with `memory_order_seq_cst` spin-then-park wakeups and invokes `clang -O3 -std=c17 -pthread`.
- [cli](../../typescript/tsc/internal/vibelangaot/cli/command.go): Wires `vibelang aot <entry.vibe> [--target=bun|native] [--threads N] [--report] [--explain] [-o out]` into `cmd/tsc/main.go`.

## 3. Blueprint: Extending Bun's Own AOT Engine Directly (`oven-sh/bun` + `oven-sh/WebKit`)

While `vibelang aot --target=bun` already removes the Effect fiber runtime without maintaining a fork of Bun or WebKit, extending Bun's own `bun_aot` + `JavaScriptCore/aot` directly would push even further for mixed `.ts` + `.vibe` programs that still interop heavily with upstream Effect 4 libraries:

1. **BTIR Effect Opcodes (`ir/schema/language-operations.def`):** Add `EffectFail(tag, payload)`, `EffectCheckFailed`, `EffectEnvLoad(slot)`, and `EffectScopePush`/`Pop` so the C++ `Walk` stage can keep the failure flag in a dedicated callee-saved CPU register (eliminating even the `$rt` struct load!) and scalarize `(value, tag, payload)` directly across `AOTCallingConventions`.
2. **Closed-World Service Evidence in `AOTLink`:** Recognize `Context.Service` keys in `facts/AOTLink.cpp` and promote statically provided `Layer.succeed` maps into fixed-layout `AOTLayout` slots (fixing the #1 `--explain` bottleneck for unmodified Effect TS too).
3. **Immutable Shared-Heap Subspace for Multi-Core Fibers:** Add a read-only / refcounted `SharedImmutableCell` subspace in JSC (`object/`) so Sendable `data`/`error`/`schema` structs can be passed zero-copy across `Worker` OS threads without `SharedArrayBuffer` packing — giving Bun AOT true Go-like shared-memory goroutines while preserving JS thread safety for mutable objects.

---

## 4. Production Implementation, Sendability Rules, and 5-Layer Verification (`aot-1-spec..aot-12-docs`)

The prototype was hardened into a stacked, production-verified `--target=bun` implementation across 14 linear commits (`aot-1-spec` through `aot-12-docs`):

### Architecture & ABI Contracts
- **Frozen ABI (`internal/vibelangaot/contracts.go`, `spec/runtime-abi.d.ts`, `spec/proof-obligations.md`):** Fixes Runtime ABI v1 (`$EffectRT`, `$ScopeStack`, `$Fiber`, `$CancelToken`, `$ColdEffect`, `$EffectBridge`, `SharedArrayBuffer` header words `0..9`, `MAX_SYNC_DEPTH = 256`, `ComputeWireLayout`, `DiffOracleResult`, `ExplainGateResult`).
- **Standalone Zero-Effect Runtime (`packages/aot-runtime/`):** Implements `@vibelang/aot-runtime` (`rt.ts`, `cause.ts`, `cancel.ts`, `trampoline.ts`, `scope.ts`, `fiber.ts`, `codec.ts`, `utf8.ts`, `pool.ts`, `pool-layout.ts`, `pool-worker.ts`, `bridge.ts`), every file `<= 476` lines, zero `any`, zero `@ts-ignore`, zero static `"effect"` imports.
- **Multi-Module Analyzer (`internal/vibelangaot/`):** Transitive local `.vibe`/`.ts` import resolution (`LoadAndAnalyze`), `data`/`schema` + `WireLayout` extraction, `Layer.effect`/`Layer.scoped`/`Layer.mergeAll`, `ColdEscapeSite` analysis, fixed-point `CanFail` & `CanSuspend` propagation, and lexical **Sendability** checking.
- **Full `.vibe` Lowering & Concurrency (`internal/vibelangaot/bunemit/` + `bunemit/rtlib/`):** Lowers `data`, `schema`, general `match`, nested `provide`, `scoped`/`acquireRelease` (async-capable LIFO), `uninterruptible`/`restore`/`interruptible`, Theorem 4 bounded-stack trampolines (with `.throw()` parent `finally` unwinding + async recursion yield guards), `$ColdEffect` lazy thunks, `$EffectBridge` interop with `AbortSignal` cancellation, structured concurrency (`fork`, `fork.scoped`, `fork.detached`, `join`, `try.race`, `try.any`, `try.allSettled`, `for concurrent(N)`), and multi-core `SharedArrayBuffer` Worker pools for Sendable numeric and `data`/`schema` struct kernels.

### Sendability Rules (Theorem 3)
A parallel kernel (`try.all` / `for concurrent`) is eligible for multi-core OS `Worker` dispatch only when `ClassifySendability` proves all of the following:
1. **No mutable outer captures:** Lexical scope analysis rejects reads or writes of outer `let` bindings, closures, `globalThis`, `process`, or module-level non-inlined bindings.
2. **No parameter mutation:** Writes through parameters (`p.x = ...`, `p[i] = ...`) are rejected so copy-in/copy-out marshaling never diverges from single-thread reference semantics.
3. **Sendable wire types only:** Arguments and returns must be `SendablePure` (`number`/`boolean`) or `SendableValue` (`data`/`schema` records with fixed-stride `ComputeWireLayout` and no string fields in inline pools, or bounded disjoint per-task arenas in `packages/aot-runtime/src/pool.ts`).
4. **No non-sendable resources or services:** Kernels referencing `Scope`, `$Fiber`, foreign `Effect`, `Promise`, or non-sendable `service` reads automatically fall back to structured `$Fiber` concurrency on the calling thread.
5. **Unconditional loop promotion:** `for concurrent` promotes to the Worker pool only when the kernel call is the unconditional first effect with side-effect-free item/literal arguments and no early `return`.

### 5-Layer Verification & Independent Astra + Fable Audit
- **Layer 1 — Formal Verification (`internal/vibelangaot/proofs/`):** 4 Z3 `.smt2` scripts and 4 Dafny `.dfy` specs state Theorems 1–4 (error-slot isolation, async LIFO `Scope`/mask unwinding, `SAB_GEN`/cancel/cursor safety, and the trampoline stack bound `MAX_SYNC_DEPTH + 3`), and Go model checks in `proofs/model_*_test.go` explore each model. The solvers run only when `z3` and `dafny` are on `PATH`; the alpha verification machine had neither, so the solver results are not reproduced there.
- **Layer 2 — Runtime, Pool & Effect 4.1.6 Interop Tests:** 183 Bun tests (1,065 `expect()` calls, `bun test` in `packages/aot-runtime`) covering `$EffectRT`, `$ScopeStack`, `$Fiber`, `$SABCodec` (conforming UTF-8 + disjoint worker output arenas), `$ThreadPool` crash/liveness faults, and bidirectional Effect 4.1.6 interop (`Effect.gen`, `Effect.sleep` cancellation <100 ms, `Stream`, `Layer.effect`, `Context`).
- **Layer 3 — Compiler Unit, E2E Corpus & CI Perf Gates:** All 6 `internal/vibelangaot/...` packages pass; `TestAOTE2ECorpusCoverage` scans 1,051 `typescript/vibelang/cases/` entries with `crashes=0`; `TestAOTExplainAndTrimGate` enforces typed-access, untyped-cause and `--trim` floors for `hello` and `bench_suite` when a Bun AOT canary is available (it skips on released Bun).
- **Layer 4 — Differential Fuzzing (`internal/vibelangfuzz/aot_*.go`):** Public `runSync`/`runPromise` settlement oracle comparing Effect 4.1.6 vs. VibeLang AOT across 23 matrix scenarios + 41 seeds + live `FuzzAOTDifferential` runs with zero divergences.
- **Layer 5 — Independent Adversarial Review:** Fresh read-only **Astra (`gpt-6.2-astra`)** and **Fable (`--model fable`)** audits caught P0/P1 issues across root runners, `CanFail` propagation, typed `catch` vs. `Die`/interrupts, short-circuit `try`, scope fast-path leaks, trampoline `.throw()` unwinding, async cold forces, `for concurrent` promotion, SAB pool arenas/liveness, and proof/impl drift; all P0s and core P1s were fixed in commits `aot-11b-fix-bunemit`, `aot-11c-fix-analyzer-oracle`, and `aot-11d-fix-runtime-proofs` with dedicated regression tests.
