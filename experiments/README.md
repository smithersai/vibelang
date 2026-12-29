# VibeLang experiments

The [reference machine](reference-machine/README.md) and the Effect behavior
probes run independently of the VibeLang compiler. Both lockfiles pin Effect
4.2.1. From `experiments/`, run the following commands with Bun.

```sh
bun install --frozen-lockfile
bun run test:effect
cd reference-machine
bun install --frozen-lockfile
bun test --timeout 60000
```

Expect 15 passing probes (F1–F9, F10a and F11a–F11e) and 20 passing
reference-machine tests. The timeout allows the longer continuation tests to
finish on slower machines.

## Earlier kernel experiments

The design distinguishes Effect behavior (`F*`) from proposed kernel laws
(`T*`, `K*`). Several historical tests and benchmarks below import
`../packages/runtime/src/kernel/`. The current compiler checkout omits that
prototype. `bun run test` still discovers all suites and reports the missing
kernel as an error. Use `bun run test:effect` to check the installed Effect
runtime in this checkout. Replaying the prototype requires a historical checkout
with the matching runtime and dependencies.

The `F9` probe measures the host's recursion limit. It checks the result
returned at the deepest successful depth during the search. The JIT can
change the size of a stack frame between calls, so the reported depth is
an observation for that run.

The `F10a` wake-up-chain probe uses a tracer with a logical stack budget of
`64` nested primitive evaluations. It raises one `RangeError` at that budget,
leaving native stack space for Effect's error handling, and still checks that
the chain stops early with exactly one defect. Exhausting the host stack itself
can strand the runtime inside its error handler; JIT state and host stack size
made that probe intermittently hang during documentation generation.

A watchdog (`scripts/test-watchdog.ts`, preloaded by `bunfig.toml`) ends a run when one test runs past `KERNEL_TEST_STALL_SECONDS` (120 by default, `0` turns it off) and prints the file, the test's position in it and its probable name. bun's per-test timeout can't stop a test that spins in synchronous code.

| Path | Contents |
| --- | --- |
| `../packages/runtime/src/kernel/kernel.ts` | The continuation kernel: operations, evidence, `handle`, `perform`, `resume`, `resumeWith`, `abandon`, `transfer`, root `suspend` with bounded wake-ups, `handoff` |
| `../packages/runtime/src/kernel/internals.ts` | Structural access to `FiberImpl` fields; the historical prototype checked for Effect 4.1.1 |
| `../packages/runtime/src/kernel/trace.ts` | Names compiled-function frames and prints machine state |
| `tests/trace.test.ts` | T1: nested suspension and resumption through Context and Scope |
| `tests/kernel.test.ts` | One-shot ownership, handler semantics, interop, stack safety, producers, retry |
| `tests/kernel-edges.test.ts` | Resume-site state, masking, fiber affinity, foreign frames, finalizer failure |
| `tests/effect-facts.test.ts` | Probes of the installed Effect runtime |
| `tests/wakeup-chain.test.ts` | F10a, Effect's unbounded wake-up chain |
| `tests/defect-precedence.test.ts` | F11a–F11e, failure, defect and interruption precedence |
| `tests/kernel-wakeups.test.ts` | K10a and K10b, the kernel's wake-up budget and cancellation |
| `bench/perform.ts` | In-place versus capturing operation cost by segment depth |
| `bench/deep-capture.ts` | Capture at every level of a deep recursion: the quadratic copy cost |
| `tests/context-bridges.test.ts` | Tracing spans and `AsyncLocalStorage` across a prompt capture |
| `tests/handoff.test.ts` | Handoff for producers with asynchronous shutdown |
| `tests/kernel-regressions.test.ts` | K11-K15: regressions for the 2026-10-16 review findings |
| `KERNEL-CHANGES.md` | The 2026-10-16 kernel fixes, their laws, and the lowerings the compiler must emit for tail resume and source `catch` |
| `scripts/v3-wakeup-chain.mjs` | The F10 wake-up chain on `effect@3.22.3`, showing the Effect 4 regression |
| `reference-machine/` | Strategy B: an explicit-frame machine over public APIs, written independently by Codex (GPT-6.1 Sol) |
| `scripts/runtime-facts/` | Scripts behind `docs/research/effect4-runtime.md` |

The kernel reaches undocumented `FiberImpl` fields (`_stack`, `interruptible`, `_interruptedCause`). It is a prototype of an Effect runtime extension, not a supported integration.
