package rtlib

// PoolFault is compiled into both threads. It records the first fault of a
// batch in the shared buffer: the flag (1 a kernel defect, 2 a Worker that
// cannot go on), then the message, then the error tag that marks the message
// complete. $faultText reads it back.
const PoolFault = `function $fault(ctrl: Int32Array, defect: unknown, flag: int32): void {
  if (Atomics.compareExchange(ctrl, $SAB_ERR_FLAG, 0, flag) !== 0) {
    if (flag === 2) Atomics.store(ctrl, $SAB_ERR_FLAG, 2);
    return;
  }
  const text = String(defect);
  const at = $ERR_MSG >> 2, n = Math.min(text.length, $ERR_MSG_CHARS);
  for (let i = 0; i < n; i++) Atomics.store(ctrl, at + 1 + i, text.charCodeAt(i));
  Atomics.store(ctrl, at, n);
  Atomics.store(ctrl, $SAB_ERR_TAG, -1);
}
function $faultText(ctrl: Int32Array): string {
  const at = $ERR_MSG >> 2, n = Atomics.load(ctrl, at);
  let text = "";
  for (let i = 0; i < n; i++) text += String.fromCharCode(Atomics.load(ctrl, at + 1 + i));
  return text;
}
`

// PoolClass is the main-thread half of the Worker pool. $WORKER is replaced
// by the Worker module's file name.
//
// A batch is fenced by the generation word. The owner stores an odd
// generation, waits until every Worker is parked, rewrites the header, then
// stores the next even generation and notifies. The cancel flag is therefore
// cleared only after the generation moved (Theorem 3B.4), and no Worker reads
// a half-written header. $SAB_READY counts parked Workers.
const PoolClass = `class $ThreadPool {
  readonly sab: SharedArrayBuffer = new SharedArrayBuffer($ERR_MSG + 4 * ($ERR_MSG_CHARS + 1));
  readonly ctrl: Int32Array = new Int32Array(this.sab);
  workers: Worker[] = [];
  // Starts the Workers. A Worker error outside a kernel call faults the pool and wakes the owner.
  ensureStarted(rt: $EffectRT): boolean {
    if (this.workers.length !== 0) return true;
    const c = this.ctrl;
    Atomics.store(c, $SAB_GEN, 0); Atomics.store(c, $SAB_NEXT, 0); Atomics.store(c, $SAB_READY, 0);
    Atomics.store(c, $SAB_ERR_FLAG, 0); Atomics.store(c, $SAB_ERR_TAG, 0); Atomics.store(c, $ERR_MSG >> 2, 0);
    Atomics.store(c, $SAB_PAYLOAD, $ARG_STRIDE);
    const url = new URL("./$WORKER", import.meta.url).href;
    for (let i: int32 = 0; i < $POOL_THREADS; i = (i + 1) | 0) {
      const w = new Worker(url);
      w.onerror = (ev: ErrorEvent): void => { $fault(c, ev.message, 2); Atomics.notify(c, $SAB_DONE); Atomics.notify(c, $SAB_READY); };
      w.unref();
      w.postMessage(this.sab);
      this.workers.push(w);
    }
    return this.parked(rt);
  }
  // Waits until every Worker is parked. A Worker that faults, or does not park in time, ends the pool.
  parked(rt: $EffectRT): boolean {
    const c = this.ctrl, deadline = Date.now() + $POOL_PARK_MS;
    for (let ready = Atomics.load(c, $SAB_READY); ready < $POOL_THREADS; ready = Atomics.load(c, $SAB_READY)) {
      if (Atomics.load(c, $SAB_ERR_FLAG) === 2 || Date.now() > deadline) { this.fail(rt, "the Worker pool did not become ready"); return false; }
      Atomics.wait(c, $SAB_READY, ready, 10);
    }
    return true;
  }
  // Ends the pool after a fault and records it as rt's defect. The next batch starts new Workers.
  fail(rt: $EffectRT, fallback: string): void {
    const c = this.ctrl;
    if (Atomics.load(c, $SAB_ERR_FLAG) !== 0) Atomics.wait(c, $SAB_ERR_TAG, 0, 50);
    const text = $faultText(c);
    this.shutdown();
    rt.die(new Error(text === "" ? fallback : text));
  }
  // Blocks until count tasks of one kernel settle. A kernel defect cancels the batch (Theorem 3B)
  // and becomes rt's defect with the Worker's message.
  runBatch(rt: $EffectRT, kernelId: int32, count: number): void {
    if (!Number.isInteger(count) || count < 0 || count > $POOL_MAX_TASKS) {
      rt.die(new RangeError("a Worker pool batch holds 0 to " + $POOL_MAX_TASKS + " tasks, not " + count));
      return;
    }
    if (count === 0 || !this.ensureStarted(rt)) return;
    const c = this.ctrl;
    Atomics.store(c, $SAB_GEN, (Atomics.load(c, $SAB_GEN) + 1) & 0x3fffffff);
    if (!this.parked(rt)) return;
    Atomics.store(c, $SAB_CANCEL, 0); Atomics.store(c, $SAB_ERR_FLAG, 0); Atomics.store(c, $SAB_ERR_TAG, 0); Atomics.store(c, $ERR_MSG >> 2, 0);
    Atomics.store(c, $SAB_TOTAL, count); Atomics.store(c, $SAB_KERNEL, kernelId); Atomics.store(c, $SAB_DONE, 0); Atomics.store(c, $SAB_NEXT, 0);
    Atomics.store(c, $SAB_GEN, (Atomics.load(c, $SAB_GEN) + 1) & 0x3fffffff);
    Atomics.notify(c, $SAB_GEN);
    for (let done = 0; done < count; done = Atomics.load(c, $SAB_DONE)) {
      if (Atomics.load(c, $SAB_ERR_FLAG) === 2) { this.fail(rt, "a Worker failed"); return; }
      Atomics.wait(c, $SAB_DONE, done, 10);
    }
    if (Atomics.load(c, $SAB_ERR_FLAG) === 0) return;
    const text = $faultText(c);
    rt.die(new Error(text === "" ? "Worker kernel defect" : text));
  }
  shutdown(): void {
    if (this.workers.length === 0) return;
    Atomics.store(this.ctrl, $SAB_GEN, -1); Atomics.notify(this.ctrl, $SAB_GEN);
    for (const w of this.workers) w.terminate();
    this.workers = [];
  }
}
const $POOL = new $ThreadPool();
const $i32 = $POOL.ctrl, $f64 = new Float64Array($POOL.sab);
`

// WorkerLoop is the Worker half. A Worker counts itself parked, sleeps until
// the generation moves, and claims tasks by advancing the shared cursor only
// under an even generation. Once a batch is cancelled it skips the rest. An
// error outside a kernel call faults the pool so the owner never waits on it.
const WorkerLoop = `function $serve(ctrl: Int32Array): void {
  const stride = Atomics.load(ctrl, $SAB_PAYLOAD);
  let seen = 0;
  while (true) {
    Atomics.add(ctrl, $SAB_READY, 1); Atomics.notify(ctrl, $SAB_READY);
    Atomics.wait(ctrl, $SAB_GEN, seen);
    Atomics.sub(ctrl, $SAB_READY, 1);
    seen = Atomics.load(ctrl, $SAB_GEN);
    if (seen < 0) break;
    if ((seen & 1) !== 0) continue;
    const total = Atomics.load(ctrl, $SAB_TOTAL), kernel = Atomics.load(ctrl, $SAB_KERNEL) | 0;
    while (true) {
      const idx = Atomics.add(ctrl, $SAB_NEXT, 1);
      if (idx >= total) break;
      if (Atomics.load(ctrl, $SAB_CANCEL) === 0) {
        try { $dispatch(kernel, $SAB_HEADER + idx * stride, $RETS + idx * $RET_STRIDE); } catch (defect) {
          $fault(ctrl, defect, 1);
          Atomics.store(ctrl, $SAB_CANCEL, 1);
        }
      }
      if (Atomics.add(ctrl, $SAB_DONE, 1) + 1 === total) Atomics.notify(ctrl, $SAB_DONE);
    }
  }
}
onmessage = (ev: MessageEvent<SharedArrayBuffer>) => {
  const sab = ev.data, ctrl = new Int32Array(sab);
  $i32 = ctrl; $f64 = new Float64Array(sab);
  try { $serve(ctrl); } catch (defect) {
    $fault(ctrl, defect, 2);
    Atomics.notify(ctrl, $SAB_DONE); Atomics.notify(ctrl, $SAB_READY);
  }
};
`
