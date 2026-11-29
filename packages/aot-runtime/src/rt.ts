// Runtime ABI v1 for code compiled by `vibelang aot --target=bun`.
//
// The frozen contract lives in
// typescript/tsc/internal/vibelangaot/spec/runtime-abi.d.ts and contracts.go.
// Names and numeric values in this file mirror those two files exactly.
//
// This module holds the per-fiber execution context ($EffectRT) and re-exports
// the rest of the ABI: the constants (abi.ts), the Cause model (cause.ts), the
// cancellation token (cancel.ts) and the bounded-stack trampoline
// (trampoline.ts). It imports no fiber runtime: a failure is a field write,
// not a thrown value.

import { $ERR_NONE, $ERR_TAG_DIE, $ERR_TAG_INTERRUPT } from "./abi.ts";
import { $CancelToken } from "./cancel.ts";
import {
  $CauseImpl,
  $dieReason,
  $EMPTY_CAUSE,
  $EMPTY_REASONS,
  $ExitFailure,
  $ExitSuccess,
  $failReason,
  $hasInterrupt,
  $interruptReason,
  $tagOf,
} from "./cause.ts";
import type { $Cause, $CauseReason, $Exit } from "./cause.ts";
import { $ScopeStack } from "./scope.ts";
import { runTrampoline } from "./trampoline.ts";
import type { $TrampolineThunk } from "./trampoline.ts";

export * from "./abi.ts";
export { $CancelToken } from "./cancel.ts";
export type { $CancelListener } from "./cancel.ts";
export {
  $causeIsInterruptedOnly,
  $causeOf,
  $dieReason,
  $exitFailCause,
  $exitSucceed,
  $failReason,
  $interruptReason,
  $tagOf,
  mergeCauses,
} from "./cause.ts";
export type { $Cause, $CauseReason, $Exit, $TaggedError } from "./cause.ts";
export { $bounce, $cold, $ColdEffect, $TrampolineThunk, runTrampoline } from "./trampoline.ts";

let $fiberIdCounter = 0;

/** Allocates a process-unique fiber id. Ids start at 1. */
export function $allocFiberId(): number {
  $fiberIdCounter = ($fiberIdCounter + 1) | 0;
  return $fiberIdCounter;
}

/**
 * Snapshot of the error slot, taken before a nested catch or finalizer runs so
 * the inner work cannot clobber an outer failure (Theorem 1A).
 */
export class $SavedErrorState {
  readonly failed: number;
  readonly errTag: number;
  readonly errObj: unknown;
  readonly defects: readonly $CauseReason[];

  constructor(failed: number, errTag: number, errObj: unknown, defects: readonly $CauseReason[]) {
    this.failed = failed;
    this.errTag = errTag;
    this.errObj = errObj;
    this.defects = defects;
  }
}

const $NO_SAVED_ERROR = new $SavedErrorState(0, $ERR_NONE, undefined, $EMPTY_REASONS);

function $reasonsOf(failed: number, errObj: unknown, defects: readonly $CauseReason[]): readonly $CauseReason[] {
  if (failed === 0) return $EMPTY_REASONS;
  if (defects.length !== 0) return defects;
  return [$failReason(errObj)];
}

/** Converts a saved error state into its Cause. */
export function $causeOfSaved(saved: $SavedErrorState): $Cause {
  if (saved.failed === 0) return $EMPTY_CAUSE;
  return new $CauseImpl($reasonsOf(saved.failed, saved.errObj, saved.defects));
}

/** Per-fiber execution context contract (runtime-abi.d.ts `$EffectRTContract`). */
export interface $EffectRTContract {
  readonly fiberId: number;
  failed: number;
  errTag: number;
  errObj: unknown;
  defects: $CauseReason[];
  uninterruptible: number;
  syncDepth: number;
  readonly token: $CancelToken;
  readonly scopes: $ScopeStack;

  fail(tag: number, err: unknown): void;
  die(defect: unknown): void;
  interrupt(byFiberId: number): void;
  clear(): void;
  saveError(): $SavedErrorState;
  restoreError(saved: $SavedErrorState): void;
  mergeFailure(other: $SavedErrorState): void;
  isInterruptPending(): boolean;
  toExit<A>(value: A): $Exit<A>;
}

/**
 * Per-fiber, per-thread execution context passed to every compiled effect
 * function.
 *
 * Error slot representation:
 * - `failed === 0`: no failure. `errTag === 0` and `defects` is empty.
 * - `failed === 1` and `defects` is empty: one typed failure `errObj` with
 *   tag `errTag`. This is the hot path; `fail` allocates nothing.
 * - `failed === 1` and `defects` is non-empty: `defects` is the complete
 *   Cause in chronological order, typed failures included. `errTag` and
 *   `errObj` hold the primary reason: the first `Die`, otherwise the first
 *   `Interrupt`, otherwise the first `Fail`. So a typed `errTag` means every
 *   recorded reason is a typed failure, which is when a typed `catch` may
 *   run (docs/design/src/002-running.md: "only when the Cause holds no
 *   defect").
 *
 * `defects` is replaced, never mutated in place, so a `$SavedErrorState` can
 * share the array.
 */
export class $EffectRT implements $EffectRTContract {
  readonly fiberId: number;
  failed: number;
  errTag: number;
  errObj: unknown;
  defects: $CauseReason[];
  uninterruptible: number;
  pendingInterrupt: boolean;
  pendingInterruptor: number;
  syncDepth: number;
  readonly token: $CancelToken;
  readonly scopes: $ScopeStack;

  constructor(fiberId: number, token: $CancelToken) {
    this.fiberId = fiberId;
    this.failed = 0;
    this.errTag = $ERR_NONE;
    this.errObj = undefined;
    this.defects = [];
    this.uninterruptible = 0;
    this.pendingInterrupt = false;
    this.pendingInterruptor = 0;
    this.syncDepth = 0;
    this.token = token;
    this.scopes = new $ScopeStack();
  }

  /**
   * Records a typed failure. A later failure appends to the Cause and never
   * replaces the primary reason.
   */
  fail(tag: number, err: unknown): void {
    if (this.failed === 0) {
      this.failed = 1;
      this.errTag = tag;
      this.errObj = err;
      return;
    }
    this.defects = this.reasons().concat($failReason(err));
  }

  /** Records a defect. Typed catch does not match a defect. */
  die(defect: unknown): void {
    const reason = $dieReason(defect);
    if (this.failed === 0) {
      this.failed = 1;
      this.errTag = $ERR_TAG_DIE;
      this.errObj = defect;
      this.defects = [reason];
      return;
    }
    this.defects = this.reasons().concat(reason);
    if (this.errTag !== $ERR_TAG_DIE) {
      this.errTag = $ERR_TAG_DIE;
      this.errObj = defect;
    }
  }

  /**
   * Signals an interruption of this fiber. While `uninterruptible > 0` the
   * signal is deferred: it sets `pendingInterrupt` and leaves the error slot
   * untouched. It is delivered when the mask returns to 0 (Theorem 2C).
   */
  interrupt(byFiberId: number): void {
    if (this.uninterruptible > 0) {
      if (!this.pendingInterrupt) {
        this.pendingInterrupt = true;
        this.pendingInterruptor = byFiberId;
      }
      return;
    }
    this.pendingInterrupt = false;
    this.raiseInterrupt(byFiberId);
  }

  /** Writes an Interrupt reason into the error slot, ignoring the mask. */
  raiseInterrupt(byFiberId: number): void {
    const reason = $interruptReason(byFiberId);
    if (this.failed === 0) {
      this.failed = 1;
      this.errTag = $ERR_TAG_INTERRUPT;
      this.errObj = undefined;
      this.defects = [reason];
      return;
    }
    this.defects = this.reasons().concat(reason);
    if (this.errTag !== $ERR_TAG_DIE && this.errTag !== $ERR_TAG_INTERRUPT) {
      this.errTag = $ERR_TAG_INTERRUPT;
      this.errObj = undefined;
    }
  }

  clear(): void {
    this.failed = 0;
    this.errTag = $ERR_NONE;
    this.errObj = undefined;
    if (this.defects.length !== 0) this.defects = [];
  }

  clearError(): void {
    this.clear();
  }

  saveError(): $SavedErrorState {
    if (this.failed === 0) return $NO_SAVED_ERROR;
    return new $SavedErrorState(this.failed, this.errTag, this.errObj, this.defects);
  }

  restoreError(saved: $SavedErrorState): void {
    this.failed = saved.failed;
    this.errTag = saved.errTag;
    this.errObj = saved.errObj;
    const defects = saved.defects;
    if (defects.length === 0) {
      if (this.defects.length !== 0) this.defects = [];
    } else {
      this.defects = defects.slice();
    }
  }

  /**
   * Merges an earlier failure into the current one. `other` happened first:
   * the result is every reason of `other`, then every reason of the current
   * state (Theorem 1B). The primary reason follows the class rule: first
   * `Die`, otherwise first `Interrupt`, otherwise first `Fail`. A later
   * `Fail` never outranks an earlier `Die`.
   */
  mergeFailure(other: $SavedErrorState): void {
    if (other.failed === 0) return;
    if (this.failed === 0) {
      this.restoreError(other);
      return;
    }
    const earlier = $reasonsOf(other.failed, other.errObj, other.defects);
    const merged = earlier.concat(this.reasons());
    const otherTag = other.errTag;
    const thisTag = this.errTag;
    const thisTyped = thisTag !== $ERR_TAG_DIE && thisTag !== $ERR_TAG_INTERRUPT;
    if (otherTag === $ERR_TAG_DIE || thisTyped || (otherTag === $ERR_TAG_INTERRUPT && thisTag !== $ERR_TAG_DIE)) {
      this.errTag = otherTag;
      this.errObj = other.errObj;
    }
    this.defects = merged;
  }

  /**
   * Sets the error slot to `primary` followed by `secondary`, in that order.
   * Use it after a finalizer fails: `primary` is the body failure and
   * `secondary` is the finalizer failure.
   */
  mergeFinalizerFailure(primary: $SavedErrorState, secondary: $SavedErrorState): void {
    this.restoreError(secondary);
    this.mergeFailure(primary);
  }

  /**
   * Appends a later failure to the current one: every current reason first,
   * then every reason of `later`. Unlike `failCause`, the numeric tag of a
   * typed failure is carried over exactly.
   */
  appendFailure(later: $SavedErrorState): void {
    if (later.failed === 0) return;
    const earlier = this.saveError();
    this.restoreError(later);
    this.mergeFailure(earlier);
  }

  /**
   * Appends every reason of `cause` to the error slot, in order. A `Fail`
   * reason takes its tag from the error's numeric `$tag`, or
   * `$ERR_TAG_UNTAGGED` when it has none.
   */
  failCause(cause: $Cause): void {
    const reasons = cause.reasons;
    for (let i = 0; i < reasons.length; i++) {
      const reason = reasons[i]!;
      if (reason._tag === "Fail") this.fail($tagOf(reason.error), reason.error);
      else if (reason._tag === "Die") this.die(reason.defect);
      else this.raiseInterrupt(reason.fiberId);
    }
  }

  /** The current Cause, or null when the context has not failed. */
  cause(): $Cause | null {
    if (this.failed === 0) return null;
    return new $CauseImpl(this.reasons());
  }

  /** Current reasons in chronological order. The result is a fresh or shared array; do not mutate it. */
  reasons(): $CauseReason[] {
    if (this.failed === 0) return [];
    if (this.defects.length !== 0) return this.defects;
    return [$failReason(this.errObj)];
  }

  /** True when an interruption has arrived, whether or not the mask allows delivery. */
  isInterruptPending(): boolean {
    return this.pendingInterrupt || this.token.isCancelled();
  }

  /**
   * Interruption poll point. Returns true and sets the interrupt state only
   * when `uninterruptible === 0` and an interruption is pending. Calling it
   * again after delivery returns true without adding a second reason.
   */
  checkInterrupt(): boolean {
    if (this.uninterruptible !== 0) return false;
    if (this.pendingInterrupt) {
      this.pendingInterrupt = false;
      this.deliverInterrupt(this.pendingInterruptor);
      return true;
    }
    if (this.token.isCancelled()) {
      this.deliverInterrupt(this.token.interruptorId);
      return true;
    }
    return false;
  }

  deliverInterrupt(byFiberId: number): void {
    if (this.failed !== 0 && (this.errTag === $ERR_TAG_INTERRUPT || $hasInterrupt(this.defects))) return;
    this.raiseInterrupt(byFiberId);
  }

  /** Enters an uninterruptible region. Returns the previous mask depth. */
  enterUninterruptible(): number {
    const prev = this.uninterruptible;
    this.uninterruptible = prev + 1;
    return prev;
  }

  /**
   * Leaves an uninterruptible region. When the mask reaches 0, a deferred
   * interruption is delivered immediately. Returns true when it was delivered.
   */
  exitUninterruptible(): boolean {
    const next = this.uninterruptible - 1;
    this.uninterruptible = next < 0 ? 0 : next;
    if (next > 0) return false;
    return this.checkInterrupt();
  }

  /**
   * Sets the mask depth to `prev`, as captured by `enterUninterruptible` or
   * by reading `uninterruptible`. When `prev` is 0, a deferred interruption
   * is delivered immediately. Returns true when it was delivered.
   */
  restoreMask(prev: number): boolean {
    this.uninterruptible = prev;
    if (prev !== 0) return false;
    return this.checkInterrupt();
  }

  toExit<A>(value: A): $Exit<A> {
    if (this.failed === 0) return new $ExitSuccess(value);
    return new $ExitFailure(new $CauseImpl(this.reasons()));
  }

  runTrampoline<A>(first: A | $TrampolineThunk<A>): A {
    return runTrampoline(this, first);
  }
}

/** Creates a root context with a fresh fiber id and a parentless token. */
export function $makeRootRT(): $EffectRT {
  const id = $allocFiberId();
  return new $EffectRT(id, new $CancelToken(id, null));
}
