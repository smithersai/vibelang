# Formal Proof Obligations for VibeLang Effect-Aware AOT (`vibelang aot`)

Frozen in Commit #1 (`spec(aot)`). Mechanically verified in Commit #2 (`proof(aot)`) via both Dafny (`.dfy`, VIP-43 convention) and Z3 SMT-LIB2 (`z3` executed inside `go test`).

## Theorem 1 — Error-Slot Isolation & Non-Clobbering
- **State:** `rt = (failed: Bool, errTag: Int, errVal: Int, defects: Seq<Reason>)`.
- **Operations:** `saveError(rt)`, `clear(rt)`, `fail(rt, t, v)`, `restoreError(rt, saved)`, `mergeFailure(rt, saved)`.
- **Obligation 1A (Nested Catch Preservation):** If an outer operation fails with `(t1, v1)`, enters a finalizer or inner `catch` that saves state, runs an inner operation that fails with `(t2, v2)` and catches it, then restores state, the outer failure `(t1, v1)` is preserved identically.
- **Obligation 1B (Cause Merge Completeness):** If a body fails with reason `r1` and its finalizer fails/dies with reason `r2`, `mergeFailure` retains both `r1` and `r2` in chronological order (`[r1, r2]`) with zero dropped reasons.

## Theorem 2 — LIFO Scope Unwinding & Uninterruptible Mask Restoration
- **State:** `rt = (uninterruptible: Nat, interrupted: Bool, scopes: Seq<Finalizer>)`.
- **Obligation 2A (Strict LIFO):** Closing scope from `len` down to `mark <= len` invokes finalizers in exact reverse order `len-1, len-2, ..., mark` and leaves `|scopes| == mark`.
- **Obligation 2B (Uninterruptible Cleanup):** During every finalizer invocation, `uninterruptible >= 1` (so pending interrupts cannot abort cleanup), and after `closeTo` returns, `uninterruptible` equals its pre-close depth.
- **Obligation 2C (Deferred Interrupt Delivery):** An interrupt arriving while `uninterruptible > 0` sets `interrupted = true` without aborting, and becomes deliverable immediately upon the mask returning to `uninterruptible == 0`.

## Theorem 3 — Sendability & Multi-Core Worker Isolation
- **Model:** A program graph of bindings `B`, mutability predicate `Mutable(b)`, service predicate `Service(b)`, and task closure capture sets `Captures(t1)`, `Captures(t2)` for concurrent worker tasks `t1 != t2`.
- **Obligation 3A (Data-Race Freedom):** If the Sendability checker accepts task `t`, then for all `b in Captures(t)`, `!Mutable(b)` and `!Service(b)` (or `SendableService(b)`). Therefore no two concurrent OS worker threads share a mutable non-atomic memory cell.
- **Obligation 3B (Structured Cancellation Monotonicity):** The shared `SABWordCancelFlag` transitions only `0 -> 1` within a batch generation; once set by a parent interrupt or fail-fast sibling, every worker polling `SABWordCancelFlag` observes cancellation and skips remaining work.

## Theorem 4 — Bounded Native Stack Trampoline Safety
- **Model:** Direct-style recursive `SyncFail` calls increment `syncDepth` up to `MAX_SYNC_DEPTH = 256`.
- **Obligation 4A (Stack Bound):** For any recursion depth `N >= 0`, native JS call stack depth never exceeds `MAX_SYNC_DEPTH + 3 (256+1 direct frames + trampoline driver + 1 active generator frame)`: whenever `syncDepth == MAX_SYNC_DEPTH`, the call suspends into a heap trampoline step and resets `syncDepth` on resumption.
- **Obligation 4B (Result Preservation):** Trampolining produces the exact same `(value, failed, errTag)` result as unbounded direct recursion.
