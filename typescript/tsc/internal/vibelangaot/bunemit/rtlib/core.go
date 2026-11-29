// Package rtlib holds the TypeScript runtime that bunemit writes inline into
// every emitted program: the error slot, scope stack, trampoline, root
// runners, fibers, the Effect 4 bridge and the Worker pool. Each constant is
// source text; bunemit concatenates the ones a program needs.
package rtlib

// Core is the error-slot, scope and trampoline runtime shared by every
// emitted program. It upholds proof-obligations.md Theorems 1, 2 and 4.
const Core = `const $MAX_SYNC_DEPTH = 256 as const;
const $ERR_TAG_DIE = -1 as const;
const $ERR_TAG_INTERRUPT = -2 as const;
const $ERR_TAG_UNTAGGED = 0x7fffffff as const;
function $noop(): void {}
class $Defect {
  readonly _tag = "$Defect" as const; readonly $tag: int32; readonly defect: unknown;
  constructor($tag: int32, defect: unknown) { this.$tag = $tag; this.defect = defect; }
}
const $NO_ERROR = new $Defect(0, undefined);
type $Reason = { readonly _tag: "Fail"; readonly error: $AnyError } | { readonly _tag: "Die"; readonly defect: unknown } | { readonly _tag: "Interrupt"; readonly fiberId: number };
const $NO_REASONS: $Reason[] = [];
class $SavedErrorState {
  readonly failed: int32; readonly errTag: int32; readonly errObj: $AnyError; readonly defects: $Reason[];
  constructor(failed: int32, errTag: int32, errObj: $AnyError, defects: $Reason[]) { this.failed = failed; this.errTag = errTag; this.errObj = errObj; this.defects = defects; }
}
const $NO_SAVED = new $SavedErrorState(0, 0, $NO_ERROR, $NO_REASONS);
type $Finalizer = () => void | Promise<void>;
// Folds one finalizer's outcome into acc: afterwards the slot holds acc, then what the finalizer recorded.
function $settle(rt: $EffectRT, acc: $SavedErrorState): $SavedErrorState {
  if (rt.failed === 0) { rt.restoreError(acc); return acc; }
  rt.mergeFailure(acc);
  return rt.saveError();
}
class $ScopeStack {
  finalizers: $Finalizer[] = [];
  mark(): int32 { return this.finalizers.length | 0; }
  push(finalizer: $Finalizer): void { this.finalizers.push(finalizer); }
  // Runs finalizers above mark in strict LIFO order, uninterruptibly, merging failures chronologically.
  // Returns a promise only when a finalizer returned one: each release settles before the next starts.
  closeTo(rt: $EffectRT, mark: int32): void | Promise<void> {
    const finalizers = this.finalizers;
    if (finalizers.length <= mark) return;
    let acc = rt.saveError();
    const depth = rt.syncDepth, prev = rt.enterUninterruptible();
    while (finalizers.length > mark) {
      const finalizer = finalizers.pop()!;
      rt.clear();
      let pending: void | Promise<void> = undefined;
      try { pending = finalizer(); } catch (defect) { rt.syncDepth = depth; rt.die(defect); }
      if (pending !== undefined) return this.closeAsync(rt, mark, acc, pending, prev);
      acc = $settle(rt, acc);
    }
    rt.restoreMask(prev);
  }
  async closeAsync(rt: $EffectRT, mark: int32, saved: $SavedErrorState, first: Promise<void>, prev: int32): Promise<void> {
    const finalizers = this.finalizers;
    let acc = saved;
    let pending: void | Promise<void> = first;
    while (true) {
      if (pending !== undefined) { try { await pending; } catch (defect) { rt.die(defect); } }
      acc = $settle(rt, acc);
      if (finalizers.length <= mark) break;
      const finalizer = finalizers.pop()!;
      rt.clear();
      pending = undefined;
      try { pending = finalizer(); } catch (defect) { rt.die(defect); }
    }
    rt.restoreMask(prev);
  }
  // Close for a scope that cannot suspend. A finalizer that suspends there is a defect.
  closeSync(rt: $EffectRT, mark: int32): void {
    const pending = this.closeTo(rt, mark);
    if (pending === undefined) return;
    pending.then($noop, $noop);
    rt.die(new Error("an asynchronous finalizer ran in a scope that cannot suspend"));
  }
}
type $Gen<A> = Generator<$Gen<unknown>, A, unknown>;
// Heap bounce loop: runs suspended recursive calls without growing the native stack. A throw
// from a callee is thrown into each suspended caller in turn, so every finally block runs.
function $Trampoline<A>(rt: $EffectRT, first: $Gen<A>): A {
  const entry = rt.syncDepth;
  const stack: $Gen<unknown>[] = [first];
  let value: unknown = undefined, thrown: unknown = undefined, throwing = false;
  try {
    while (true) {
      rt.syncDepth = 0;
      const top = stack[stack.length - 1]!;
      let step: IteratorResult<$Gen<unknown>, unknown>;
      try {
        step = throwing ? top.throw(thrown) : top.next(value);
        throwing = false;
      } catch (defect) {
        stack.pop();
        if (stack.length === 0) throw defect;
        thrown = defect; throwing = true;
        continue;
      }
      if (!step.done) { stack.push(step.value); value = undefined; continue; }
      stack.pop();
      value = step.value;
      if (stack.length === 0) return value as A;
    }
  } finally {
    rt.syncDepth = entry;
  }
}
// The typeof test keeps a numeric result typed across the generic bounce.
function $TrampolineNum(rt: $EffectRT, first: $Gen<number>): number { const v = $Trampoline(rt, first); return typeof v === "number" ? v : 0; }
`

// Methods are the $EffectRT members that do not depend on the program's error
// declarations. The primary failure ranks Die over Interrupt over Fail, so
// errTag > 0 holds exactly when every recorded reason is a typed failure.
const Methods = `  defects: $Reason[] = $NO_REASONS;
  uninterruptible: int32 = 0;
  interrupted: int32 = 0;
  pendingInterrupt: boolean = false;
  pendingInterruptor: int32 = 0;
  syncDepth: int32 = 0;
  asyncDepth: int32 = 0;
  fiberId: int32 = 0;
  // wake ends the current suspension early. park tells the owner that this runtime suspended.
  wake: () => void = $noop;
  park: () => void = $noop;
  readonly scopes: $ScopeStack = new $ScopeStack();
  fail(err: $AnyError): void {
    if (this.failed !== 0) { this.defects = this.reasons().concat({ _tag: "Fail", error: err }); return; }
    this.defects = $NO_REASONS;
    this.failed = 1; this.errTag = err.$tag; this.errObj = err;
    this.unbox(err);
  }
  die(defect: unknown): void {
    const reason: $Reason = { _tag: "Die", defect };
    if (this.failed === 0) this.defects = [reason];
    else { this.defects = this.reasons().concat(reason); if (this.errTag === $ERR_TAG_DIE) return; }
    this.failed = 1; this.errTag = $ERR_TAG_DIE; this.errObj = new $Defect($ERR_TAG_DIE, defect);
  }
  raiseInterrupt(byFiberId: int32): void {
    const reason: $Reason = { _tag: "Interrupt", fiberId: byFiberId };
    this.interrupted = 1;
    if (this.failed === 0) this.defects = [reason];
    else { this.defects = this.reasons().concat(reason); if (this.errTag <= 0) return; }
    this.failed = 1; this.errTag = $ERR_TAG_INTERRUPT;
    this.errObj = new $Defect($ERR_TAG_INTERRUPT, undefined);
  }
  // Defers delivery while uninterruptible > 0 (Theorem 2C).
  interrupt(byFiberId: int32): void {
    if (this.uninterruptible > 0) {
      if (!this.pendingInterrupt) { this.pendingInterrupt = true; this.pendingInterruptor = byFiberId; }
      return;
    }
    this.pendingInterrupt = false;
    this.raiseInterrupt(byFiberId);
  }
  checkInterrupt(): boolean {
    if (this.uninterruptible !== 0 || !this.pendingInterrupt) return false;
    this.pendingInterrupt = false;
    this.raiseInterrupt(this.pendingInterruptor);
    return true;
  }
  enterUninterruptible(): int32 { const prev = this.uninterruptible; this.uninterruptible = (prev + 1) | 0; return prev; }
  exitUninterruptible(): boolean {
    const next = (this.uninterruptible - 1) | 0;
    this.uninterruptible = next < 0 ? 0 : next;
    return next > 0 ? false : this.checkInterrupt();
  }
  restoreMask(prev: int32): boolean { this.uninterruptible = prev; return prev !== 0 ? false : this.checkInterrupt(); }
  clear(): void { this.failed = 0; this.errTag = 0; }
  // Boxed view of the failure. An inline register throw leaves errObj stale:
  // error() then rebuilds it and drops the previous failure's reason log.
  error(): $AnyError {
    if (this.errObj.$tag !== this.errTag) { this.errObj = this.box(); this.defects = $NO_REASONS; }
    return this.errObj;
  }
  reasons(): $Reason[] {
    if (this.failed === 0) return $NO_REASONS;
    const error = this.error();
    return this.defects.length !== 0 ? this.defects : [{ _tag: "Fail", error }];
  }
  saveError(): $SavedErrorState {
    if (this.failed === 0) return $NO_SAVED;
    return new $SavedErrorState(this.failed, this.errTag, this.error(), this.defects);
  }
  restoreError(saved: $SavedErrorState): void {
    this.failed = saved.failed; this.errTag = saved.errTag; this.errObj = saved.errObj; this.defects = saved.defects;
    if (saved.failed !== 0) this.unbox(saved.errObj);
  }
  // Merges an earlier failure into the current one, earlier reasons first (Theorem 1B). The
  // earlier failure stays primary unless the later one outranks it: a later Fail never does.
  mergeFailure(earlier: $SavedErrorState): void {
    if (earlier.failed === 0) return;
    if (this.failed === 0) { this.restoreError(earlier); return; }
    const first: $Reason[] = earlier.defects.length !== 0 ? earlier.defects : [{ _tag: "Fail", error: earlier.errObj }];
    const merged = first.concat(this.reasons());
    const tag = earlier.errTag, now = this.errTag;
    if (tag === $ERR_TAG_DIE || now > 0 || (tag === $ERR_TAG_INTERRUPT && now !== $ERR_TAG_DIE)) {
      this.errTag = tag; this.errObj = earlier.errObj; this.unbox(earlier.errObj);
    }
    this.defects = merged;
  }
`

// Helpers are the Exit and cold-effect helpers.
const Helpers = `class $ExitSuccess<A> { readonly _tag = "Success" as const; readonly value: A; constructor(value: A) { this.value = value; } }
class $ExitFailure {
  readonly _tag = "Failure" as const; readonly error: $AnyError; readonly cause: $Reason[];
  constructor(error: $AnyError, cause: $Reason[]) { this.error = error; this.cause = cause; }
}
// Cold effect thunk: nothing runs until run is called, and every run re-executes the body.
class $ColdEffect<A> {
  readonly _tag = "$ColdEffect" as const;
  readonly run: (rt: $EffectRT, env: $Env) => A | Promise<A>;
  constructor(run: (rt: $EffectRT, env: $Env) => A | Promise<A>) { this.run = run; }
}
`

// Match holds the pattern-match and validator helpers. Both threads compile
// them: a kernel that uses ` + "`match`" + ` runs them inside the Worker module.
const Match = `function $is(target: unknown, subject: unknown): boolean { return typeof target === "function" && subject instanceof target; }
function $noMatch(subject: unknown): never { throw new Error("non-exhaustive match: " + String(subject)); }
function $noValidator(type: string): never { throw new Error("no compiled validator for schema type " + type); }
function $matchCache() {
  return { start: (): true => true, propertyHas: (s: object, k: PropertyKey): boolean => k in s, get: (s: object, k: PropertyKey): unknown => (s as Record<PropertyKey, unknown>)[k], threw: (_e: unknown): void => {}, finish: (): void => {} };
}
`

// Force runs an effect value in place when the program has no foreign Effect
// values. The bridge defines its own pair in Bridge.
const Force = `function $force<A>(rt: $EffectRT, env: $Env, v: A | $ColdEffect<A>): A | Promise<A> { return v instanceof $ColdEffect ? v.run(rt, env) : v; }
`

// ForceSync forces an effect value where the caller cannot suspend.
const ForceSync = `// Forces v where the caller cannot suspend. An effect that suspends there is a defect.
function $forceSync<A>(rt: $EffectRT, env: $Env, v: A | $ColdEffect<A>): A {
  const out = $force(rt, env, v);
  if (out instanceof Promise) {
    out.then($noop, $noop);
    rt.die(new Error("an asynchronous effect ran where it cannot suspend"));
    return undefined as never;
  }
  return out as A;
}
`

// Runners are the root entry points. Every call owns a fresh $EffectRT, closes
// its scopes, ends the fibers it supervises, and turns a failed exit into a
// throw (runSync) or a rejection (runPromise). $causeOf returns the complete
// cause of a value a runner threw.
const Runners = `const $CAUSES = new WeakMap<object, $Reason[]>();
// The value a failed root run throws: the first typed failure, else the first defect, else an interruption error.
function $squash(rt: $EffectRT): unknown {
  const reasons = rt.reasons();
  let out: unknown = undefined, rank = 0;
  for (let i = 0; i < reasons.length; i++) {
    const reason = reasons[i]!;
    if (reason._tag === "Fail") { const err = reason.error; out = err instanceof $Defect ? err.defect : err; rank = 2; break; }
    if (reason._tag === "Die" && rank === 0) { out = reason.defect; rank = 1; }
  }
  if (rank === 0) out = new Error("the effect was interrupted");
  if (typeof out === "object" && out !== null) $CAUSES.set(out, reasons);
  return out;
}
function $causeOf(thrown: unknown): $Reason[] {
  const cause = typeof thrown === "object" && thrown !== null ? $CAUSES.get(thrown) : undefined;
  return cause === undefined ? [{ _tag: "Die", defect: thrown }] : cause;
}
function runSync<A>(eff: A | $ColdEffect<A>): A {
  const rt = new $EffectRT();
  let value: A | undefined = undefined;
  try { value = $forceSync(rt, $ENV, eff); } catch (defect) { rt.die(defect); }
  rt.scopes.closeSync(rt, 0);
  $rootDone(rt);
  if (rt.failed !== 0) throw $squash(rt);
  return value as A;
}
async function runPromise<A>(eff: A | $ColdEffect<A>): Promise<A> {
  const rt = new $EffectRT();
  let value: A | undefined = undefined;
  try { value = await $force(rt, $ENV, eff); } catch (defect) { rt.die(defect); }
  const closing = rt.scopes.closeTo(rt, 0);
  if (closing !== undefined) await closing;
  await $rootDone(rt);
  if (rt.failed !== 0) throw $squash(rt);
  return value as A;
}
`

// RootDonePlain ends a root run in a program without fibers.
const RootDonePlain = `function $rootDone(_rt: $EffectRT): void {}
`

// SleepPlain is the timer a program without fibers suspends on.
const SleepPlain = `function $sleepMs(ms: number): Promise<void> { return new Promise((resolve) => setTimeout(resolve, ms)); }
`
