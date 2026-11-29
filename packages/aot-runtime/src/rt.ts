// Runtime ABI v1 for code compiled by `vibelang aot --target=bun`.
//
// The frozen contract lives in
// typescript/tsc/internal/vibelangaot/spec/runtime-abi.d.ts and contracts.go.
// Names and numeric values in this file mirror those two files exactly.
//
// This module holds the per-fiber execution context ($EffectRT), the Cause
// model, the cancellation token, and the bounded-stack trampoline. It imports
// no fiber runtime: a failure is a field write, not a thrown value.

import { $ScopeStack } from "./scope.ts";

export const $ABI_VERSION = 1 as const;

// SharedArrayBuffer control header: Int32Array[0..15], 64 bytes.
// Mirrors SABControlLayout in contracts.go.
export const $SAB_GEN = 0 as const;
export const $SAB_NEXT = 1 as const;
export const $SAB_TOTAL = 2 as const;
export const $SAB_CANCEL = 3 as const;
export const $SAB_DONE = 4 as const;
export const $SAB_KERNEL = 5 as const;
export const $SAB_READY = 6 as const;
export const $SAB_ERR_FLAG = 7 as const;
export const $SAB_ERR_TAG = 8 as const;
export const $SAB_PAYLOAD_BYTES = 9 as const;
export const $SAB_HEADER_BYTES = 64 as const;
export const $SAB_HEADER_WORDS = 16 as const;

// Long-form aliases named after the Go constants (SABWord*).
export const $SAB_WORD_GENERATION = $SAB_GEN;
export const $SAB_WORD_NEXT_TASK = $SAB_NEXT;
export const $SAB_WORD_TOTAL_TASKS = $SAB_TOTAL;
export const $SAB_WORD_CANCEL_FLAG = $SAB_CANCEL;
export const $SAB_WORD_COMPLETED_TASKS = $SAB_DONE;
export const $SAB_WORD_KERNEL_ID = $SAB_KERNEL;
export const $SAB_WORD_READY_WORKERS = $SAB_READY;
export const $SAB_WORD_ERROR_FLAG = $SAB_ERR_FLAG;
export const $SAB_WORD_ERROR_TAG = $SAB_ERR_TAG;
export const $SAB_WORD_PAYLOAD_BYTES = $SAB_PAYLOAD_BYTES;

/** Maximum synchronous direct-style recursion depth before heap trampolining. */
export const $MAX_SYNC_DEPTH = 256 as const;

/** `errTag` when the context has not failed. */
export const $ERR_NONE = 0 as const;
/** `errTag` when the dispatch reason is a defect. Typed catch never matches it. */
export const $ERR_TAG_DIE = -1 as const;
/** `errTag` when the dispatch reason is an interruption. Typed catch never matches it. */
export const $ERR_TAG_INTERRUPT = -2 as const;
/** `errTag` for a typed failure whose error object carries no numeric `$tag`. */
export const $ERR_TAG_UNTAGGED = 0x7fffffff as const;
/** `interruptorId` recorded when another thread set the shared cancel flag. */
export const $INTERRUPTOR_EXTERNAL = -1 as const;

export interface $TaggedError {
  readonly _tag: string;
  readonly $tag: number;
}

export type $CauseReason =
  | { readonly _tag: "Fail"; readonly error: unknown }
  | { readonly _tag: "Die"; readonly defect: unknown }
  | { readonly _tag: "Interrupt"; readonly fiberId: number };

export interface $Cause {
  readonly reasons: readonly $CauseReason[];
}

export type $Exit<A> =
  | { readonly _tag: "Success"; readonly value: A }
  | { readonly _tag: "Failure"; readonly cause: $Cause };

class $CauseImpl implements $Cause {
  readonly reasons: readonly $CauseReason[];
  constructor(reasons: readonly $CauseReason[]) {
    this.reasons = reasons;
  }
}

class $ExitSuccess<A> {
  readonly _tag = "Success" as const;
  readonly value: A;
  constructor(value: A) {
    this.value = value;
  }
}

class $ExitFailure {
  readonly _tag = "Failure" as const;
  readonly cause: $Cause;
  constructor(cause: $Cause) {
    this.cause = cause;
  }
}

const $EMPTY_REASONS: readonly $CauseReason[] = [];
const $EMPTY_CAUSE: $Cause = new $CauseImpl($EMPTY_REASONS);

export function $failReason(error: unknown): $CauseReason {
  return { _tag: "Fail", error };
}

export function $dieReason(defect: unknown): $CauseReason {
  return { _tag: "Die", defect };
}

export function $interruptReason(fiberId: number): $CauseReason {
  return { _tag: "Interrupt", fiberId };
}

export function $causeOf(reasons: readonly $CauseReason[]): $Cause {
  return reasons.length === 0 ? $EMPTY_CAUSE : new $CauseImpl(reasons.slice());
}

export function $exitSucceed<A>(value: A): $Exit<A> {
  return new $ExitSuccess(value);
}

export function $exitFailCause<A = never>(cause: $Cause): $Exit<A> {
  return new $ExitFailure(cause);
}

/**
 * Concatenates two causes. Every reason of `primary` comes first, then every
 * reason of `secondary`, each side in its own order. No reason is dropped or
 * deduplicated (Theorem 1B).
 */
export function mergeCauses(primary: $Cause, secondary: $Cause): $Cause {
  if (secondary.reasons.length === 0) return primary;
  if (primary.reasons.length === 0) return secondary;
  return new $CauseImpl(primary.reasons.concat(secondary.reasons));
}

export function $causeIsInterruptedOnly(cause: $Cause): boolean {
  const reasons = cause.reasons;
  if (reasons.length === 0) return false;
  for (let i = 0; i < reasons.length; i++) {
    if (reasons[i]!._tag !== "Interrupt") return false;
  }
  return true;
}

function $hasInterrupt(reasons: readonly $CauseReason[]): boolean {
  for (let i = 0; i < reasons.length; i++) {
    if (reasons[i]!._tag === "Interrupt") return true;
  }
  return false;
}

/** Reads the numeric `$tag` of a tagged error, or `$ERR_TAG_UNTAGGED`. */
export function $tagOf(error: unknown): number {
  if (typeof error === "object" && error !== null && "$tag" in error) {
    const tag = error.$tag;
    if (typeof tag === "number") return tag;
  }
  return $ERR_TAG_UNTAGGED;
}

let $fiberIdCounter = 0;

/** Allocates a process-unique fiber id. Ids start at 1. */
export function $allocFiberId(): number {
  $fiberIdCounter = ($fiberIdCounter + 1) | 0;
  return $fiberIdCounter;
}

export type $CancelListener = (byFiberId: number) => void;

function $noop(): void {}

/**
 * Hierarchical cancellation token. Cancelling a token cancels every live
 * descendant. A token can also observe the shared `$SAB_CANCEL` word, which
 * lets a worker thread see a cancellation raised on another thread.
 */
export class $CancelToken {
  readonly id: number;
  readonly parent: $CancelToken | null;
  cancelled: number;
  interruptorId: number;
  shared: Int32Array | null;
  ownsShared: boolean;
  children: $CancelToken[];
  listeners: $CancelListener[];

  constructor(id: number, parent: $CancelToken | null) {
    this.id = id;
    this.parent = parent;
    this.cancelled = 0;
    this.interruptorId = 0;
    this.shared = null;
    this.ownsShared = false;
    this.children = [];
    this.listeners = [];
    if (parent !== null) {
      this.shared = parent.shared;
      if (parent.cancelled !== 0) {
        this.cancelled = 1;
        this.interruptorId = parent.interruptorId;
      } else {
        parent.children.push(this);
      }
    }
  }

  /**
   * Binds this token to a pool control header. `cancel` then also stores 1 in
   * `$SAB_CANCEL`, and `isCancelled` reads that word. Children created
   * afterwards read the same word but never write it.
   */
  attachShared(ctrl: Int32Array): void {
    this.shared = ctrl;
    this.ownsShared = true;
  }

  cancel(byFiberId: number): void {
    if (this.cancelled !== 0) return;
    this.cancelled = 1;
    this.interruptorId = byFiberId;
    if (this.ownsShared && this.shared !== null) {
      Atomics.store(this.shared, $SAB_CANCEL, 1);
      Atomics.notify(this.shared, $SAB_CANCEL);
    }
    const children = this.children;
    this.children = [];
    for (let i = 0; i < children.length; i++) {
      children[i]!.cancel(byFiberId);
    }
    const listeners = this.listeners;
    this.listeners = [];
    for (let i = 0; i < listeners.length; i++) {
      listeners[i]!(byFiberId);
    }
  }

  isCancelled(): boolean {
    if (this.cancelled !== 0) return true;
    const shared = this.shared;
    if (shared !== null && Atomics.load(shared, $SAB_CANCEL) !== 0) {
      this.cancel($INTERRUPTOR_EXTERNAL);
      return true;
    }
    return false;
  }

  child(fiberId: number): $CancelToken {
    return new $CancelToken(fiberId, this);
  }

  /**
   * Registers a listener that runs once, synchronously, when this token is
   * cancelled. Returns a cleanup function that removes the listener. If the
   * token is already cancelled the listener runs immediately.
   */
  onCancel(listener: $CancelListener): () => void {
    if (this.isCancelled()) {
      listener(this.interruptorId);
      return $noop;
    }
    this.listeners.push(listener);
    return () => {
      const at = this.listeners.indexOf(listener);
      if (at >= 0) this.listeners.splice(at, 1);
    };
  }

  /** Unlinks this token from its parent so a finished fiber is not retained. */
  detach(): void {
    const parent = this.parent;
    if (parent === null) return;
    const at = parent.children.indexOf(this);
    if (at >= 0) parent.children.splice(at, 1);
  }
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
 *   `errObj` hold the dispatch reason: the first `Fail`, otherwise the first
 *   `Die`, otherwise the interruption.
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

  /** Records a typed failure. A second failure appends to the Cause. */
  fail(tag: number, err: unknown): void {
    if (this.failed === 0) {
      this.failed = 1;
      this.errTag = tag;
      this.errObj = err;
      return;
    }
    const before = this.errTag;
    this.defects = this.reasons().concat($failReason(err));
    if (before === $ERR_TAG_DIE || before === $ERR_TAG_INTERRUPT) {
      this.errTag = tag;
      this.errObj = err;
    }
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
    if (this.errTag === $ERR_TAG_INTERRUPT) {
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
   * state (Theorem 1B). The dispatch reason follows the class rule: first
   * `Fail`, otherwise first `Die`, otherwise `Interrupt`.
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
    const otherTyped = otherTag !== $ERR_TAG_DIE && otherTag !== $ERR_TAG_INTERRUPT;
    const thisTyped = thisTag !== $ERR_TAG_DIE && thisTag !== $ERR_TAG_INTERRUPT;
    if (otherTyped || (!thisTyped && (otherTag === $ERR_TAG_DIE || thisTag === $ERR_TAG_INTERRUPT))) {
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

type $ErasedStep = (rt: $EffectRT) => unknown;
type $ErasedCont = (value: unknown, rt: $EffectRT) => unknown;

/**
 * A suspended direct-style call. A compiled function returns one instead of
 * recursing when `rt.syncDepth` has reached `$MAX_SYNC_DEPTH`:
 *
 *     function count(rt: $EffectRT, n: number): number | $TrampolineThunk<number> {
 *       if (n === 0) return 0;
 *       if (rt.syncDepth >= $MAX_SYNC_DEPTH) return $bounce((rt) => count(rt, n));
 *       rt.syncDepth++;
 *       const r = count(rt, n - 1);
 *       rt.syncDepth--;
 *       if (r instanceof $TrampolineThunk) return r.andThen((v) => v + 1);
 *       return r + 1;
 *     }
 *
 * Each caller that receives a thunk appends the rest of its body with
 * `andThen`. `runTrampoline` drives the chain from the heap.
 */
export class $TrampolineThunk<A> {
  readonly _tag = "Bounce" as const;
  readonly step: $ErasedStep;
  conts: $ErasedCont[];

  constructor(step: (rt: $EffectRT) => A | $TrampolineThunk<A>) {
    this.step = step;
    this.conts = [];
  }

  /**
   * Appends a continuation and returns this thunk, retyped. The continuation
   * also runs when the step failed, exactly like the code after a direct call:
   * it must check `rt.failed` itself.
   */
  andThen<B>(k: (value: A, rt: $EffectRT) => B | $TrampolineThunk<B>): $TrampolineThunk<B> {
    this.conts.push((value, rt) => k(value as A, rt));
    return this as unknown as $TrampolineThunk<B>;
  }
}

export function $bounce<A>(step: (rt: $EffectRT) => A | $TrampolineThunk<A>): $TrampolineThunk<A> {
  return new $TrampolineThunk(step);
}

/**
 * Runs a value-or-thunk to completion. Every step and continuation starts with
 * `rt.syncDepth === 0`, so the native stack never grows past
 * `$MAX_SYNC_DEPTH + 1` frames above this function (Theorem 4A). The result and
 * the error slot equal those of unbounded direct recursion (Theorem 4B).
 */
export function runTrampoline<A>(rt: $EffectRT, first: A | $TrampolineThunk<A>): A {
  if (!(first instanceof $TrampolineThunk)) return first;
  const entryDepth = rt.syncDepth;
  const stack: $ErasedCont[] = [];
  let current: unknown = first;
  try {
    while (true) {
      if (current instanceof $TrampolineThunk) {
        const conts = current.conts;
        for (let i = conts.length - 1; i >= 0; i--) stack.push(conts[i]!);
        rt.syncDepth = 0;
        current = current.step(rt);
        continue;
      }
      const k = stack.pop();
      if (k === undefined) return current as A;
      rt.syncDepth = 0;
      current = k(current, rt);
    }
  } finally {
    rt.syncDepth = entryDepth;
  }
}

/**
 * Cold effect thunk, emitted when an effect value escapes without `try`.
 * Nothing runs until `run` is called, and every `run` call re-executes the
 * body, which preserves Effect's cold, re-runnable semantics.
 */
export class $ColdEffect<A, Env = unknown> {
  readonly _tag = "$ColdEffect" as const;
  readonly body: (rt: $EffectRT, env: Env) => A | Promise<A>;

  constructor(body: (rt: $EffectRT, env: Env) => A | Promise<A>) {
    this.body = body;
  }

  run(rt: $EffectRT, env: Env): A | Promise<A> {
    return this.body(rt, env);
  }
}

export function $cold<A, Env = unknown>(body: (rt: $EffectRT, env: Env) => A | Promise<A>): $ColdEffect<A, Env> {
  return new $ColdEffect(body);
}
