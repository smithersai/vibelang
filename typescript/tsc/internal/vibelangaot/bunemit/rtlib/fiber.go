package rtlib

// FiberToken is the cancellation tree, declared ahead of $EffectRT.
const FiberToken = `function $noCancel(_by: int32): void {}
const $SETTLED: Promise<void> = Promise.resolve();
class $CancelToken {
  cancelled: int32 = 0; interruptorId: int32 = 0; onCancel: (by: int32) => void = $noCancel;
  // Resolves when the fiber that owns this token finished its cleanup.
  settled: Promise<void> = $SETTLED;
  readonly id: int32; readonly parent: $CancelToken | null; readonly children: $CancelToken[] = [];
  constructor(id: int32, parent: $CancelToken | null) { this.id = id; this.parent = parent; }
  // Monotonic 0 -> 1: cancels this token, then every descendant.
  cancel(by: int32): void {
    if (this.cancelled !== 0) return;
    this.cancelled = 1; this.interruptorId = by;
    this.onCancel(by);
    for (const c of this.children.slice()) c.cancel(by);
  }
  child(id: int32): $CancelToken { const t = new $CancelToken(id, this); this.children.push(t); return t; }
  // Unlinks a finished fiber's token from its parent.
  release(): void {
    const p = this.parent;
    if (p === null) return;
    const at = p.children.indexOf(this);
    if (at >= 0) p.children.splice(at, 1);
  }
}
`

// FiberMembers are the $EffectRT fields a fiber adds. Every runtime owns its
// token, so two root runs never share a cancellation tree.
const FiberMembers = "  token: $CancelToken = new $CancelToken(0, null);\n"

// Fibers is the single-thread structured-concurrency runtime. Each fiber owns
// a private $EffectRT, so interleaved fibers never share an error slot.
const Fibers = `type $Run<A> = (rt: $EffectRT) => A | Promise<A>;
let $fiberSeq: int32 = 0;
// Cancels the fibers rt supervises and waits for each to finish its cleanup.
async function $rootDone(rt: $EffectRT): Promise<void> {
  const kids = rt.token.children.slice();
  for (const c of kids) c.cancel(rt.fiberId);
  for (const c of kids) await c.settled;
}
// Waits for p, or returns early when rt is interrupted.
function $wait(rt: $EffectRT, p: Promise<void>): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => { rt.wake = $noop; resolve(); };
    rt.wake = done; p.then(done);
    rt.park();
  });
}
function $sleep(rt: $EffectRT, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => { rt.wake = $noop; resolve(); }, ms);
    rt.wake = (): void => { clearTimeout(timer); rt.wake = $noop; resolve(); };
    rt.park();
  });
}
// Suspends until rt is interrupted: the result of racing no effects.
function $never(rt: $EffectRT): Promise<void> {
  return new Promise((resolve) => {
    rt.wake = (): void => { rt.wake = $noop; resolve(); };
    rt.park();
  });
}
class $Fiber<A> {
  readonly id: int32; readonly rt: $EffectRT; readonly token: $CancelToken;
  // promise resolves after cleanup. started resolves when the body first suspends or finishes.
  readonly promise: Promise<void>; readonly started: Promise<void>;
  begin: () => void = $noop; onExit: () => void = $noop;
  value: A | undefined = undefined; done: int32 = 0;
  // A null parent starts an independent root fiber (fork.detached, fork.scoped).
  constructor(parent: $CancelToken | null, run: $Run<A>) {
    const id = ($fiberSeq + 1) | 0, rt = new $EffectRT();
    const token = parent === null ? new $CancelToken(id, null) : parent.child(id);
    $fiberSeq = id; this.id = id; this.rt = rt; this.token = token;
    rt.fiberId = id; rt.token = token;
    this.started = new Promise((resolve) => { this.begin = resolve; });
    rt.park = (): void => this.begin();
    token.onCancel = (by: int32): void => { if (this.done === 0) { rt.interrupt(by); if (rt.failed !== 0) rt.wake(); } };
    if (parent !== null && parent.cancelled !== 0) token.cancel(parent.interruptorId);
    this.promise = this.start(run);
    token.settled = this.promise;
  }
  // Runs the body one microtask later, closes its scopes, then cancels the fibers it supervises
  // and waits for their cleanup before it reports its own exit.
  async start(run: $Run<A>): Promise<void> {
    const rt = this.rt;
    await null;
    if (rt.failed === 0) { try { this.value = await run(rt); } catch (defect) { rt.die(defect); } }
    const closing = rt.scopes.closeTo(rt, 0);
    if (closing !== undefined) await closing;
    this.done = 1;
    await $rootDone(rt);
    this.token.release();
    this.begin();
    this.onExit();
  }
  // Copies this fiber's failure into rt, after any failure rt already holds.
  exitInto(rt: $EffectRT): A {
    if (this.done !== 0 && this.rt.failed !== 0) { const earlier = rt.saveError(); rt.restoreError(this.rt.saveError()); rt.mergeFailure(earlier); }
    return this.value as A;
  }
  async join(rt: $EffectRT): Promise<A> { await $wait(rt, this.promise); return this.exitInto(rt); }
  // Scope finalizer of fork.scoped: cancels the fiber and waits for its cleanup.
  async close(by: int32): Promise<void> { this.token.cancel(by); await this.promise; }
}
class $Group<A> { readonly fibers: $Fiber<A>[] = []; readonly settled: $Fiber<A>[] = []; winner: int32 = -1; }
// Starts runs in operand order, each once the one before suspended or finished. stop picks the
// settle that ends the group: 1 any, 2 a success, 3 a failure, 0 none. A match cancels the rest
// and nothing later starts. Every started fiber finishes its cleanup before the group returns.
async function $fan<A>(rt: $EffectRT, runs: $Run<A>[], stop: int32): Promise<$Group<A>> {
  const g = new $Group<A>();
  for (let i: int32 = 0; i < runs.length && g.winner < 0 && rt.failed === 0; i = (i + 1) | 0) {
    const f = new $Fiber<A>(rt.token, runs[i]!);
    g.fibers.push(f);
    f.onExit = (): void => {
      g.settled.push(f);
      if (g.winner >= 0 || stop === 0 || (stop !== 1 && (stop === 2) !== (f.rt.failed === 0))) return;
      g.winner = i;
      for (const other of g.fibers) other.token.cancel(rt.fiberId);
    };
    await $wait(rt, f.started);
  }
  for (const f of g.fibers) await f.promise;
  return g;
}
async function $all<A>(rt: $EffectRT, runs: $Run<A>[]): Promise<A[]> {
  const g = await $fan(rt, runs, 3);
  if (g.winner >= 0) g.fibers[g.winner]!.exitInto(rt);
  return g.fibers.map((f) => f.value as A);
}
// Racing no effects never completes, and stays interruptible.
async function $race<A>(rt: $EffectRT, runs: $Run<A>[]): Promise<A> {
  if (runs.length === 0) { await $never(rt); return undefined as never; }
  const g = await $fan(rt, runs, 1);
  return g.winner < 0 ? (undefined as never) : g.fibers[g.winner]!.exitInto(rt);
}
// First success wins. When none succeeds, rt holds every failure in the order it occurred.
// A defect among them makes the whole a defect: every reason is then a defect.
async function $any<A>(rt: $EffectRT, runs: $Run<A>[]): Promise<A> {
  if (runs.length === 0) { await $never(rt); return undefined as never; }
  const g = await $fan(rt, runs, 2);
  if (g.winner >= 0) return g.fibers[g.winner]!.value as A;
  for (const f of g.settled) f.exitInto(rt);
  if (rt.errTag === $ERR_TAG_DIE) rt.defects = rt.defects.map((r): $Reason => r._tag === "Fail" ? { _tag: "Die", defect: r.error } : r);
  return undefined as never;
}
async function $allSettled<A>(rt: $EffectRT, runs: $Run<A>[]): Promise<($ExitSuccess<A> | $ExitFailure)[]> {
  const g = await $fan(rt, runs, 0);
  return g.fibers.map((f) => f.rt.failed === 0 ? new $ExitSuccess(f.value as A) : new $ExitFailure(f.rt.error(), f.rt.reasons()));
}
// Resolves a for concurrent limit: -1 is unbounded, 0 runs every item on the calling fiber, and
// n runs at most n items at once on child fibers. A limit of at most 1 is sequential. NaN gives
// each item its own fiber, one at a time. Any other value is a defect.
function $limit(rt: $EffectRT, raw: unknown): number {
  if (raw === undefined || raw === "unbounded") return -1;
  if (typeof raw !== "number") { rt.die(new TypeError("for concurrent takes a number or \"unbounded\", not " + String(raw))); return 0; }
  if (raw !== raw) return 1;
  return raw <= 1 ? 0 : raw;
}
// Runs body over items. The first failure cancels the rest, and no later item starts.
async function $forEach<A>(rt: $EffectRT, items: Iterable<A>, raw: unknown, body: (rt: $EffectRT, item: A) => void | Promise<void>): Promise<void> {
  const limit = $limit(rt, raw);
  if (rt.failed !== 0) return;
  if (limit === 0) {
    const it = items[Symbol.iterator]();
    for (let n = it.next(); !n.done; n = it.next()) { await body(rt, n.value); if (rt.failed !== 0) return; }
    return;
  }
  const queue: readonly A[] = Array.isArray(items) ? items : Array.from(items), fibers: $Fiber<void>[] = [];
  let active = 0, bad: $Fiber<void> | null = null, free: () => void = $noop;
  for (let next = 0; next < queue.length && bad === null && rt.failed === 0; next++) {
    while (limit > 0 && active >= limit && bad === null && rt.failed === 0) await $wait(rt, new Promise<void>((resolve) => { free = resolve; }));
    if (bad !== null || rt.failed !== 0) break;
    const item = queue[next]!;
    const f = new $Fiber<void>(rt.token, (frt: $EffectRT) => body(frt, item));
    fibers.push(f); active++;
    f.onExit = (): void => {
      active--;
      if (f.rt.failed !== 0 && bad === null) { bad = f; for (const other of fibers) other.token.cancel(rt.fiberId); }
      free();
    };
    await $wait(rt, f.started);
  }
  for (const f of fibers) await f.promise;
  if (bad !== null) (bad as $Fiber<void>).exitInto(rt);
}
`
