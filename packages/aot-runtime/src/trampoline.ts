// Bounded-stack trampoline and cold effect thunks of runtime ABI v1. `rt.ts`
// re-exports every name in this file.

import type { $EffectRT } from "./rt.ts";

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
