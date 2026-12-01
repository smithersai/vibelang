// Hierarchical cancellation token of runtime ABI v1. `rt.ts` re-exports it.

import { $INTERRUPTOR_EXTERNAL, $SAB_CANCEL } from "./abi.ts";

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
