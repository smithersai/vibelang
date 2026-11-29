// LIFO finalizer stack for `scoped`, `acquireRelease`, `ensuring` and `onExit`.
//
// A finalizer reports failure in one of three ways: it writes the error slot of
// the context it closes over (`rt.fail`, `rt.die`), it throws, or it returns a
// promise that rejects. A throw or rejection becomes a `Die` reason.

import type { $EffectRT, $Exit, $SavedErrorState } from "./rt.ts";

export type $Finalizer = (exit: $Exit<unknown>) => void | Promise<void>;

export class $ScopeStack {
  finalizers: $Finalizer[];

  constructor() {
    this.finalizers = [];
  }

  /** Current stack height. Pass it to `closeTo` to close everything pushed after it. */
  mark(): number {
    return this.finalizers.length;
  }

  push(finalizer: $Finalizer): void {
    this.finalizers.push(finalizer);
  }

  /** Registers a finalizer that ignores the exit. */
  addFinalizer(finalizer: () => void | Promise<void>): void {
    this.finalizers.push(finalizer);
  }

  /** Registers a finalizer that receives the exit of the scope. */
  addFinalizerExit(finalizer: $Finalizer): void {
    this.finalizers.push(finalizer);
  }

  /** Closes the whole stack with the context's current exit. */
  close(rt: $EffectRT): void | Promise<void> {
    if (this.finalizers.length === 0) return;
    return this.closeTo(rt, 0, rt.toExit(undefined));
  }

  /**
   * Runs the finalizers above `mark` in strict reverse registration order and
   * leaves the stack at height `mark` (Theorem 2A).
   *
   * The whole close runs with `uninterruptible >= 1`, and the mask returns to
   * its pre-close depth afterwards (Theorem 2B). An interruption that arrives
   * during the close is delivered when the mask returns to 0 (Theorem 2C).
   *
   * The error slot on entry is the primary failure. Each finalizer starts with
   * a clear slot. After the close the slot holds the primary failure followed
   * by every finalizer failure in execution order (Theorem 1).
   *
   * Returns a promise only when a finalizer returned one.
   */
  closeTo(rt: $EffectRT, mark: number, exit: $Exit<unknown>): void | Promise<void> {
    const finalizers = this.finalizers;
    if (finalizers.length <= mark) return;
    let acc = rt.saveError();
    rt.enterUninterruptible();
    while (finalizers.length > mark) {
      const finalizer = finalizers.pop()!;
      rt.clear();
      let pending: void | Promise<void> = undefined;
      try {
        pending = finalizer(exit);
      } catch (defect) {
        rt.die(defect);
      }
      if (pending !== undefined) {
        return this.closeAsync(rt, mark, exit, acc, pending);
      }
      acc = $settle(rt, acc);
    }
    rt.exitUninterruptible();
  }

  async closeAsync(
    rt: $EffectRT,
    mark: number,
    exit: $Exit<unknown>,
    saved: $SavedErrorState,
    first: Promise<void>,
  ): Promise<void> {
    const finalizers = this.finalizers;
    let acc = saved;
    let pending: void | Promise<void> = first;
    while (true) {
      if (pending !== undefined) {
        try {
          await pending;
        } catch (defect) {
          rt.die(defect);
        }
      }
      acc = $settle(rt, acc);
      if (finalizers.length <= mark) break;
      const finalizer = finalizers.pop()!;
      rt.clear();
      pending = undefined;
      try {
        pending = finalizer(exit);
      } catch (defect) {
        rt.die(defect);
      }
    }
    rt.exitUninterruptible();
  }
}

/**
 * Folds one finalizer's outcome into the accumulated failure. Afterwards the
 * error slot holds `acc` followed by whatever the finalizer recorded.
 */
function $settle(rt: $EffectRT, acc: $SavedErrorState): $SavedErrorState {
  if (rt.failed === 0) {
    rt.restoreError(acc);
    return acc;
  }
  rt.mergeFailure(acc);
  return rt.saveError();
}
