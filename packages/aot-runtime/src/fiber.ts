// Structured-concurrency fibers for compiled async effect code.
//
// A fiber is a promise-backed task with its own $EffectRT, cancellation token
// and scope. Interruption is cooperative: `interrupt` cancels the token, and
// the body observes it at `rt.checkInterrupt()` poll points or inside the
// cancellable waits below (`$sleep`, `$cancellable`).

import {
  $allocFiberId,
  $CancelToken,
  $causeIsInterruptedOnly,
  $EffectRT,
  $exitSucceed,
} from "./rt.ts";
import type { $Exit } from "./rt.ts";
import type { $ScopeStack } from "./scope.ts";

export type $FiberBody<A> = (rt: $EffectRT) => A | Promise<A>;

/**
 * The placeholder a direct-style function returns after it has failed. The
 * caller must test `rt.failed` before it reads the value.
 */
function $absent<A>(): A {
  return undefined as unknown as A;
}

const $supervised = new WeakMap<$EffectRT, Set<$Fiber<unknown>>>();

/** Interrupts every fiber that `rt` supervises and waits for each to finish. */
export async function $interruptChildren(rt: $EffectRT): Promise<void> {
  const set = $supervised.get(rt);
  if (set === undefined || set.size === 0) return;
  const children = Array.from(set);
  set.clear();
  for (let i = 0; i < children.length; i++) children[i]!.token.cancel(rt.fiberId);
  for (let i = 0; i < children.length; i++) await children[i]!.done;
}

/**
 * Waits for `promise`, or stops waiting when `rt` is interrupted. On
 * interruption the interrupt state is set on `rt` and the result is undefined,
 * so the caller must test `rt.failed` first. Inside an uninterruptible region
 * it waits for `promise` unconditionally.
 */
export function $cancellable<T>(rt: $EffectRT, promise: Promise<T>): Promise<T | undefined> {
  if (rt.uninterruptible > 0) return promise;
  if (rt.checkInterrupt()) return Promise.resolve(undefined);
  return new Promise<T | undefined>((resolve, reject) => {
    const off = rt.token.onCancel(() => {
      rt.checkInterrupt();
      resolve(undefined);
    });
    promise.then(
      (value) => {
        off();
        resolve(value);
      },
      (defect) => {
        off();
        reject(defect);
      },
    );
  });
}

/**
 * Sleeps for `ms` milliseconds. An interruption ends the sleep at once, clears
 * the timer and sets the interrupt state on `rt`. Inside an uninterruptible
 * region the sleep always runs to completion.
 */
export function $sleep(rt: $EffectRT, ms: number): Promise<void> {
  if (rt.uninterruptible > 0) {
    return new Promise<void>((resolve) => {
      setTimeout(resolve, ms);
    });
  }
  if (rt.checkInterrupt()) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      off();
      resolve();
    }, ms);
    const off = rt.token.onCancel(() => {
      clearTimeout(timer);
      rt.checkInterrupt();
      resolve();
    });
  });
}

export class $Fiber<A> {
  readonly id: number;
  readonly token: $CancelToken;
  readonly rt: $EffectRT;
  readonly scope: $ScopeStack;
  readonly supervisor: $EffectRT | null;
  exit: $Exit<A> | null;
  readonly done: Promise<$Exit<A>>;

  /**
   * Creates and schedules a fiber. The body starts on the next microtask, so
   * the forking code keeps running until its next await. `supervisor`, when
   * set, interrupts this fiber on its own completion.
   */
  constructor(token: $CancelToken, body: $FiberBody<A>, supervisor: $EffectRT | null) {
    this.id = token.id;
    this.token = token;
    this.rt = new $EffectRT(token.id, token);
    this.scope = this.rt.scopes;
    this.supervisor = supervisor;
    this.exit = null;
    if (supervisor !== null) {
      let set = $supervised.get(supervisor);
      if (set === undefined) {
        set = new Set();
        $supervised.set(supervisor, set);
      }
      set.add(this);
    }
    this.done = this.run(body);
  }

  /**
   * Forks a child supervised by the parent fiber. Interrupting the parent
   * interrupts the child, and the parent fiber interrupts and awaits the child
   * when it completes. A root context does this with `$interruptChildren`.
   */
  static fork<A>(parent: $EffectRT, body: $FiberBody<A>): $Fiber<A> {
    return new $Fiber(parent.token.child($allocFiberId()), body, parent);
  }

  /** Forks a fiber with a root token. Nothing interrupts it automatically. */
  static forkDetached<A>(body: $FiberBody<A>): $Fiber<A> {
    const id = $allocFiberId();
    return new $Fiber(new $CancelToken(id, null), body, null);
  }

  /**
   * Forks a child tied to the parent's current scope: closing that scope
   * interrupts the child and waits for it.
   */
  static forkScoped<A>(parent: $EffectRT, body: $FiberBody<A>): $Fiber<A> {
    const fiber = new $Fiber(parent.token.child($allocFiberId()), body, null);
    const by = parent.fiberId;
    parent.scopes.push(() => (fiber.exit !== null ? undefined : fiber.interrupt(by)));
    return fiber;
  }

  async run(body: $FiberBody<A>): Promise<$Exit<A>> {
    await null;
    const rt = this.rt;
    let value: A | undefined = undefined;
    if (!rt.checkInterrupt()) {
      try {
        value = await body(rt);
      } catch (defect) {
        rt.die(defect);
      }
    }
    try {
      const closing = rt.scopes.closeTo(rt, 0, rt.toExit(value));
      if (closing !== undefined) await closing;
    } catch (defect) {
      rt.die(defect);
    }
    await $interruptChildren(rt);
    const exit = rt.failed === 0 ? $exitSucceed(value as A) : rt.toExit(value as A);
    this.exit = exit;
    this.token.detach();
    if (this.supervisor !== null) {
      const set = $supervised.get(this.supervisor);
      if (set !== undefined) set.delete(this);
    }
    return exit;
  }

  /**
   * Waits for the fiber and returns its value. When the fiber failed, its
   * whole Cause is appended to the caller's error slot with its error tag. When the caller is
   * interrupted while waiting, the wait ends and the caller's interrupt state
   * is set; the fiber itself keeps running.
   */
  async join(callerRT: $EffectRT): Promise<A> {
    if (this.exit === null) await $cancellable(callerRT, this.done);
    const exit = this.exit;
    if (exit === null) return $absent<A>();
    if (exit._tag === "Success") return exit.value;
    callerRT.appendFailure(this.rt.saveError());
    return $absent<A>();
  }

  awaitExit(): Promise<$Exit<A>> {
    return this.done;
  }

  /** Cancels the fiber's token and waits until the fiber has fully exited. */
  async interrupt(byFiberId: number): Promise<void> {
    this.token.cancel(byFiberId);
    await this.done;
  }

  poll(): $Exit<A> | undefined {
    return this.exit === null ? undefined : this.exit;
  }
}

function $spawn<A>(parent: $EffectRT, body: $FiberBody<A>): $Fiber<A> {
  return new $Fiber(parent.token.child($allocFiberId()), body, null);
}

/**
 * Never completes on its own. It resolves only when `rt` is interrupted, with
 * the interrupt state set on `rt`. Inside an uninterruptible region it never
 * resolves, exactly like every other masked wait.
 */
function $never(rt: $EffectRT): Promise<void> {
  return $cancellable(rt, new Promise<void>(() => {}));
}

class $RaceState<A> {
  winner: $Fiber<A> | null;
  remaining: number;
  failures: $Fiber<A>[];
  constructor(remaining: number) {
    this.winner = null;
    this.remaining = remaining;
    this.failures = [];
  }
}

/** Appends each failed fiber's final error state to `rt`, in array order. */
function $appendAll<A>(rt: $EffectRT, failed: readonly $Fiber<A>[]): void {
  for (let i = 0; i < failed.length; i++) rt.appendFailure(failed[i]!.rt.saveError());
}

async function $race<A>(
  rt: $EffectRT,
  bodies: readonly $FiberBody<A>[],
  firstExitWins: boolean,
  inputOrder: boolean,
): Promise<A> {
  const n = bodies.length;
  if (n === 0) {
    await $never(rt);
    return $absent<A>();
  }
  const fibers: $Fiber<A>[] = [];
  for (let i = 0; i < n; i++) fibers.push($spawn(rt, bodies[i]!));
  const state = new $RaceState<A>(n);
  await new Promise<void>((resolve) => {
    for (let i = 0; i < n; i++) {
      const fiber = fibers[i]!;
      fiber.done.then((exit) => {
        state.remaining--;
        if (state.winner === null) {
          if (firstExitWins || exit._tag === "Success") {
            state.winner = fiber;
            for (let j = 0; j < n; j++) {
              if (j !== i) fibers[j]!.token.cancel(rt.fiberId);
            }
          } else {
            state.failures.push(fiber);
          }
        }
        if (state.remaining === 0) resolve();
      });
    }
  });
  const winner = state.winner;
  if (winner !== null) {
    const exit = winner.exit;
    if (exit !== null && exit._tag === "Success") return exit.value;
    rt.appendFailure(winner.rt.saveError());
    return $absent<A>();
  }
  $appendAll(rt, inputOrder ? fibers : state.failures);
  return $absent<A>();
}

/**
 * Runs every body concurrently. The first to succeed wins: every other fiber
 * is cancelled in the same turn the winner is observed, and the call returns
 * after all of them have exited. When every body fails, the caller fails with
 * all their causes merged in completion order.
 *
 * With no bodies there is no first success, so the call never completes: it
 * waits until the caller is interrupted, which is what the language specifies
 * for an empty race. `raceAllFirst` and `anyAll` do the same.
 */
export function raceAll<A>(rt: $EffectRT, bodies: readonly $FiberBody<A>[]): Promise<A> {
  return $race(rt, bodies, false, false);
}

/**
 * Like `raceAll`, but the first fiber to exit wins whether it succeeded or
 * failed. A failed winner's Cause becomes the caller's failure.
 */
export function raceAllFirst<A>(rt: $EffectRT, bodies: readonly $FiberBody<A>[]): Promise<A> {
  return $race(rt, bodies, true, false);
}

/**
 * Returns the first success and cancels the rest, like `raceAll`. When every
 * body fails, the merged Cause lists the failures in input order instead of
 * completion order.
 */
export function anyAll<A>(rt: $EffectRT, bodies: readonly $FiberBody<A>[]): Promise<A> {
  return $race(rt, bodies, false, true);
}

/**
 * Runs every body concurrently and returns every exit in input order. A
 * failing body does not cancel the others and does not fail the caller.
 */
export async function allSettled<A>(rt: $EffectRT, bodies: readonly $FiberBody<A>[]): Promise<$Exit<A>[]> {
  const fibers: $Fiber<A>[] = [];
  for (let i = 0; i < bodies.length; i++) fibers.push($spawn(rt, bodies[i]!));
  const exits: $Exit<A>[] = [];
  for (let i = 0; i < fibers.length; i++) exits.push(await fibers[i]!.done);
  return exits;
}

class $ForEachState<A> {
  next: number;
  active: number;
  stopped: boolean;
  failures: $Fiber<A>[];
  live: Set<$Fiber<A>>;
  constructor() {
    this.next = 0;
    this.active = 0;
    this.stopped = false;
    this.failures = [];
    this.live = new Set();
  }
}

/** A `for concurrent` limit: a number, or `"unbounded"`. */
export type $Concurrency = number | "unbounded";

/**
 * Resolves a limit exactly as Effect's `forEach` does, with no added
 * validation: `"unbounded"` is Infinity and a number `n` is `Math.max(1, n)`.
 * So 0, -1, 0.5 and 1 all resolve to 1, and NaN stays NaN.
 */
export function $resolveConcurrency(concurrency: $Concurrency): number {
  return concurrency === "unbounded" ? Number.POSITIVE_INFINITY : Math.max(1, concurrency);
}

/**
 * The sequential branch: runs each item on the caller's own fiber and pulls
 * the next item only after the previous body has finished, so the iterator
 * observes that body's side effects. A failure stops the loop without calling
 * the iterator's `return()`. The result holds the values produced so far.
 */
async function $forEachSequential<T, B>(
  rt: $EffectRT,
  items: Iterable<T>,
  fn: (rt: $EffectRT, item: T, index: number) => B | Promise<B>,
): Promise<B[]> {
  const results: B[] = [];
  const iterator = items[Symbol.iterator]();
  for (let index = 0; ; index++) {
    if (rt.failed !== 0 || rt.checkInterrupt()) return results;
    const step = iterator.next();
    if (step.done === true) return results;
    const value = await fn(rt, step.value, index);
    if (rt.failed !== 0) return results;
    results.push(value);
  }
}

/**
 * Maps `fn` over `items`, following `for concurrent(limit)` and Effect's
 * `forEach`. `$resolveConcurrency` turns `concurrency` into the limit.
 *
 * - Limit 1: the sequential branch. Bodies run on the caller's fiber with the
 *   caller's `rt`, and the iterable is pulled one item at a time.
 * - Every other limit: the parallel branch. An array is used by reference; every
 *   other iterable is materialized before the first body starts. Each item
 *   runs on its own fiber, at most `limit` at a time. A NaN limit runs one
 *   fiber at a time.
 *
 * Results keep input order. In the parallel branch the first failure stops
 * new work, cancels the running fibers and, once they have exited, fails the
 * caller. The caller's Cause holds the first failure plus each later failure
 * that is not a plain interruption.
 */
export async function forEachConcurrent<T, B>(
  rt: $EffectRT,
  items: Iterable<T>,
  concurrency: $Concurrency,
  fn: (rt: $EffectRT, item: T, index: number) => B | Promise<B>,
): Promise<B[]> {
  const resolved = $resolveConcurrency(concurrency);
  if (resolved === 1) return $forEachSequential(rt, items, fn);
  const source: readonly T[] = Array.isArray(items) ? items : Array.from(items);
  const n = source.length;
  const results: B[] = new Array<B>(n);
  if (n === 0) return results;
  const limit = Number.isNaN(resolved) ? 1 : resolved;
  const state = new $ForEachState<B>();
  await new Promise<void>((resolve) => {
    const launch = (): void => {
      while (state.active < limit && state.next < n && !state.stopped) {
        const index = state.next++;
        const item = source[index]!;
        state.active++;
        const fiber = $spawn(rt, (childRT) => fn(childRT, item, index));
        state.live.add(fiber);
        fiber.done.then((exit) => {
          state.active--;
          state.live.delete(fiber);
          if (exit._tag === "Success") {
            results[index] = exit.value;
          } else {
            if (!state.stopped || !$causeIsInterruptedOnly(exit.cause)) state.failures.push(fiber);
            if (!state.stopped) {
              state.stopped = true;
              for (const other of state.live) other.token.cancel(rt.fiberId);
            }
          }
          if (state.active === 0 && (state.stopped || state.next >= n)) resolve();
          else launch();
        });
      }
    };
    launch();
  });
  $appendAll(rt, state.failures);
  return results;
}
