// Persistent multi-core Worker pool over one SharedArrayBuffer.
//
// Buffer layout, all offsets in bytes:
//
//     0                 64-byte control header, Int32Array[0..15] (contracts.go)
//     inputBase         maxTasks * payloadBytes     one fixed-stride input per task
//     outputBase        maxTasks * resultBytes      one fixed-stride output per task
//     arenaBase         arenaBytes                  strings and arrays, written by
//                                                   the pool owner before a batch
//     taskArenaBase     maxTasks * taskArenaBytes   one output arena per task,
//                                                   written by the worker that
//                                                   runs that task
//
// Arena isolation. The owner's codec writes variable-width data only inside
// the owner arena. A worker's codec writes it only inside the arena of the
// task it is running, so two tasks never share an arena byte and no codec can
// write the header or a slot. With `taskArenaBytes` 0, the default, a task
// that writes a string or array result throws and reports `$ERR_TAG_DIE`.
//
// Batch protocol. `$SAB_GEN` counts by one twice per batch: an odd value means
// the header is being rewritten, an even value means a batch is live, and -1
// means shutdown. `$SAB_READY` counts workers that are parked outside the task
// loop. The owner stores an odd generation, waits until every worker is
// parked, rewrites the header, then stores the next even generation. A worker
// leaves the parked state first and re-reads the generation second, so either
// the owner sees it unparked or it sees the odd generation and parks again.
// A worker therefore never claims a task with a stale kernel id or task count
// (generation fencing).
//
// `$SAB_CANCEL` goes 0 -> 1 at most once per generation (Theorem 3B). After it
// is set, workers still claim the remaining task indices but skip the work, so
// the batch always drains. A task that returns a non-zero error tag, or
// throws, sets `$SAB_ERR_FLAG`, records the first tag in `$SAB_ERR_TAG` and
// sets the cancel flag (fail-fast).
//
// Liveness. Each start creates a one-word session buffer shared with that
// start's workers: 0 is live, `$LIFE_FAULT` means a worker left its loop
// abnormally and `$LIFE_CLOSED` means the owner shut the session down. A
// worker stores `$LIFE_FAULT` when `$workerMain` throws or its thread exits,
// and the owner stores it on a Worker `error` or `close` event. Every owner
// wait re-checks the word, and a worker start that misses `startTimeoutMs`
// counts as a fault, so a worker that crashes or never loads ends the batch
// with a `$PoolFault` instead of a hang. `runBatch` blocks the calling thread,
// which therefore receives no Worker events while it waits; `runBatchAsync`
// keeps receiving them.

import { $SABCodec } from "./codec.ts";
import { $faultMessage, $LIFE_CLOSED, $LIFE_FAULT, $poolInt, $poolLayout, $signalFault } from "./pool-layout.ts";
import type { $PoolLayout } from "./pool-layout.ts";
import {
  $ERR_NONE,
  $ERR_TAG_INTERRUPT,
  $SAB_CANCEL,
  $SAB_DONE,
  $SAB_ERR_FLAG,
  $SAB_ERR_TAG,
  $SAB_GEN,
  $SAB_HEADER_WORDS,
  $SAB_KERNEL,
  $SAB_NEXT,
  $SAB_PAYLOAD_BYTES,
  $SAB_READY,
  $SAB_TOTAL,
} from "./rt.ts";
import type { $CancelToken } from "./rt.ts";

export { $PoolFault } from "./pool-layout.ts";
export { $installWorker, $workerMain } from "./pool-worker.ts";
export type { $KernelDispatch, $WorkerInit } from "./pool-worker.ts";

export interface $ThreadPoolOptions {
  /** URL of a worker script that calls `$installWorker`. */
  readonly workerUrl: string | URL;
  /** Worker count: an integer from 1 to 1024. */
  readonly threads: number;
  /** Largest batch: an integer of at least 1. */
  readonly maxTasks: number;
  /** Byte stride of one task's input. Rounded up to a multiple of 8. */
  readonly payloadBytes: number;
  /** Byte stride of one task's output. Rounded up to a multiple of 8. */
  readonly resultBytes: number;
  /** Size of the owner's string and array arena. Defaults to 0. */
  readonly arenaBytes?: number;
  /**
   * Size of the output arena each task owns for string and array results.
   * Defaults to 0, which makes a variable-width worker result an error.
   */
  readonly taskArenaBytes?: number;
  /** Milliseconds to wait for every worker to park. Defaults to 30000. */
  readonly startTimeoutMs?: number;
  /** Milliseconds `runBatch` and `runBatchAsync` wait for a batch. 0, the default, sets no deadline. */
  readonly batchTimeoutMs?: number;
}

/** `runBatch` status when the batch was cancelled and no task reported an error. */
export const $POOL_CANCELLED = $ERR_TAG_INTERRUPT;

const $GEN_WRAP = 0x7ffffff0;
const $POLL_MS = 50;
const $DEFAULT_START_TIMEOUT_MS = 30000;
const $MAX_TIMEOUT_MS = 0x7fffffff;

export class $ThreadPool {
  readonly sab: SharedArrayBuffer;
  readonly ctrl: Int32Array;
  readonly codec: $SABCodec;
  readonly workerUrl: string;
  readonly threads: number;
  readonly maxTasks: number;
  readonly payloadBytes: number;
  readonly resultBytes: number;
  readonly inputBase: number;
  readonly outputBase: number;
  readonly arenaBase: number;
  readonly arenaBytes: number;
  readonly taskArenaBase: number;
  readonly taskArenaBytes: number;
  readonly startTimeoutMs: number;
  readonly batchTimeoutMs: number;
  workers: Worker[];
  /** Session liveness word of the current start, or null before the first start. */
  life: Int32Array | null;
  started: number;
  gen: number;
  busy: boolean;

  constructor(options: $ThreadPoolOptions) {
    this.workerUrl = typeof options.workerUrl === "string" ? options.workerUrl : options.workerUrl.href;
    this.threads = $poolInt("threads", options.threads, 1, 1024);
    const layout: $PoolLayout = $poolLayout(
      options.maxTasks,
      options.payloadBytes,
      options.resultBytes,
      options.arenaBytes === undefined ? 0 : options.arenaBytes,
      options.taskArenaBytes === undefined ? 0 : options.taskArenaBytes,
    );
    const start = options.startTimeoutMs === undefined ? $DEFAULT_START_TIMEOUT_MS : options.startTimeoutMs;
    this.startTimeoutMs = $poolInt("startTimeoutMs", start, 1, $MAX_TIMEOUT_MS);
    const batch = options.batchTimeoutMs === undefined ? 0 : options.batchTimeoutMs;
    this.batchTimeoutMs = $poolInt("batchTimeoutMs", batch, 0, $MAX_TIMEOUT_MS);
    this.maxTasks = layout.maxTasks;
    this.payloadBytes = layout.payloadBytes;
    this.resultBytes = layout.resultBytes;
    this.arenaBytes = layout.arenaBytes;
    this.taskArenaBytes = layout.taskArenaBytes;
    this.inputBase = layout.inputBase;
    this.outputBase = layout.outputBase;
    this.arenaBase = layout.arenaBase;
    this.taskArenaBase = layout.taskArenaBase;
    this.sab = new SharedArrayBuffer(layout.totalBytes);
    this.ctrl = new Int32Array(this.sab, 0, $SAB_HEADER_WORDS);
    this.codec = new $SABCodec(this.sab, this.arenaBase, layout.totalBytes);
    this.codec.setArena(this.arenaBase, this.taskArenaBase);
    this.workers = [];
    this.life = null;
    this.started = 0;
    this.gen = 0;
    this.busy = false;
  }

  /** Byte offset of task `index`'s input. */
  inputOffset(index: number): number {
    return this.inputBase + index * this.payloadBytes;
  }

  /** Byte offset of task `index`'s output. */
  outputOffset(index: number): number {
    return this.outputBase + index * this.resultBytes;
  }

  /** Byte offset of the output arena that task `index` owns. */
  taskArenaOffset(index: number): number {
    return this.taskArenaBase + index * this.taskArenaBytes;
  }

  /** Rewinds the owner arena cursor. Call it before encoding a new batch's inputs. */
  resetArena(): void {
    this.codec.setArena(this.arenaBase, this.taskArenaBase);
  }

  /**
   * Spawns the workers on first use and blocks until every worker is parked.
   * Throws `$PoolFault` when a worker fails or `startTimeoutMs` passes first.
   */
  ensureStarted(): void {
    if (this.started !== 0) return;
    this.started = 1;
    this.gen = 0;
    const ctrl = this.ctrl;
    const lifeBuffer = new SharedArrayBuffer(4);
    const life = new Int32Array(lifeBuffer);
    this.life = life;
    Atomics.store(ctrl, $SAB_GEN, 0);
    Atomics.store(ctrl, $SAB_READY, 0);
    const fault = (): void => $signalFault(life, ctrl);
    for (let i = 0; i < this.threads; i++) {
      const worker = new Worker(this.workerUrl);
      worker.addEventListener("error", (event) => {
        event.preventDefault();
        fault();
      });
      worker.addEventListener("close", fault);
      worker.postMessage({
        sab: this.sab,
        maxTasks: this.maxTasks,
        payloadBytes: this.payloadBytes,
        resultBytes: this.resultBytes,
        arenaBytes: this.arenaBytes,
        taskArenaBytes: this.taskArenaBytes,
        life: lifeBuffer,
      });
      this.workers.push(worker);
    }
    this.waitParked();
  }

  /** True when a worker of the current start has failed. */
  faulted(): boolean {
    return this.life !== null && Atomics.load(this.life, 0) === $LIFE_FAULT;
  }

  /** Tears the pool down and throws. A later batch starts fresh workers. */
  fail(reason: string): never {
    this.shutdown();
    throw $faultMessage(reason);
  }

  waitParked(): void {
    const ctrl = this.ctrl;
    const deadline = Date.now() + this.startTimeoutMs;
    while (true) {
      if (this.faulted()) this.fail("a worker failed before it parked");
      const ready = Atomics.load(ctrl, $SAB_READY);
      if (ready >= this.threads) return;
      if (Date.now() >= deadline) this.fail(`workers did not park within ${this.startTimeoutMs} ms`);
      Atomics.wait(ctrl, $SAB_READY, ready, $POLL_MS);
    }
  }

  nextGen(): number {
    const gen = this.gen;
    const next = gen >= $GEN_WRAP ? ((gen & 1) === 0 ? 1 : 2) : gen + 1;
    this.gen = next;
    return next;
  }

  begin(kernelId: number, count: number): void {
    if (this.busy) throw new Error("a batch is already running on this pool");
    this.checkCount(count);
    $poolInt("kernelId", kernelId, -0x80000000, 0x7fffffff);
    this.ensureStarted();
    this.busy = true;
    const ctrl = this.ctrl;
    Atomics.store(ctrl, $SAB_GEN, this.nextGen());
    this.waitParked();
    Atomics.store(ctrl, $SAB_TOTAL, count);
    Atomics.store(ctrl, $SAB_CANCEL, 0);
    Atomics.store(ctrl, $SAB_DONE, 0);
    Atomics.store(ctrl, $SAB_KERNEL, kernelId);
    Atomics.store(ctrl, $SAB_ERR_FLAG, 0);
    Atomics.store(ctrl, $SAB_ERR_TAG, $ERR_NONE);
    Atomics.store(ctrl, $SAB_PAYLOAD_BYTES, this.payloadBytes);
    Atomics.store(ctrl, $SAB_NEXT, 0);
    Atomics.store(ctrl, $SAB_GEN, this.nextGen());
    Atomics.notify(ctrl, $SAB_GEN);
  }

  status(): number {
    const ctrl = this.ctrl;
    if (Atomics.load(ctrl, $SAB_ERR_FLAG) !== 0) return Atomics.load(ctrl, $SAB_ERR_TAG);
    if (Atomics.load(ctrl, $SAB_CANCEL) !== 0) return $POOL_CANCELLED;
    return $ERR_NONE;
  }

  /** Throws `RangeError` unless `count` is an integer from 0 to `maxTasks`. */
  checkCount(count: number): number {
    return $poolInt("batch task count", count, 0, this.maxTasks);
  }

  /** Returns true when the batch is done. Fails the pool on a fault or a missed deadline. */
  batchDone(count: number, deadline: number): boolean {
    if (Atomics.load(this.ctrl, $SAB_DONE) >= count) return true;
    if (this.faulted()) this.fail("a worker failed while a batch was running");
    if (deadline !== 0 && Date.now() >= deadline) this.fail(`batch did not finish within ${this.batchTimeoutMs} ms`);
    return false;
  }

  /**
   * Runs tasks `0..count-1` of kernel `kernelId` and blocks the calling thread
   * until all are done. Returns 0, the first error tag a task reported, or
   * `$POOL_CANCELLED`. Throws `RangeError` for a `count` that is not an integer
   * from 0 to `maxTasks`, and `$PoolFault` when a worker fails.
   */
  runBatch(kernelId: number, count: number): number {
    if (this.checkCount(count) === 0) return $ERR_NONE;
    this.begin(kernelId, count);
    const ctrl = this.ctrl;
    const deadline = this.batchTimeoutMs === 0 ? 0 : Date.now() + this.batchTimeoutMs;
    while (!this.batchDone(count, deadline)) {
      const done = Atomics.load(ctrl, $SAB_DONE);
      if (done < count) Atomics.wait(ctrl, $SAB_DONE, done, $POLL_MS);
    }
    this.busy = false;
    return this.status();
  }

  /**
   * Like `runBatch`, but waits without blocking the calling thread, so Worker
   * `error` and `close` events reach the pool while the batch runs. When
   * `token` is given, cancelling it sets the shared cancel flag, so workers
   * skip the tasks they have not started.
   */
  async runBatchAsync(kernelId: number, count: number, token: $CancelToken | null = null): Promise<number> {
    if (this.checkCount(count) === 0) return $ERR_NONE;
    this.begin(kernelId, count);
    const ctrl = this.ctrl;
    // The session this batch belongs to. `shutdown` closes it, and a later
    // start replaces `this.life`; either way this batch can never finish.
    const life = this.life;
    const deadline = this.batchTimeoutMs === 0 ? 0 : Date.now() + this.batchTimeoutMs;
    // A token outlives its batch's session, and a later session reuses the
    // control buffer, so only the session's own batch may set the cancel flag.
    const cancel = (): void => {
      if (this.life === life) this.cancel();
    };
    const off = token === null ? null : token.onCancel(cancel);
    try {
      while (true) {
        if (this.life !== life) throw $faultMessage("the pool was shut down while a batch was running");
        if (this.batchDone(count, deadline)) break;
        const done = Atomics.load(ctrl, $SAB_DONE);
        if (done >= count) continue;
        const waiter = Atomics.waitAsync(ctrl, $SAB_DONE, done, $POLL_MS);
        if (waiter.async) await waiter.value;
      }
    } finally {
      if (off !== null) off();
      if (this.life === life) this.busy = false;
    }
    return this.status();
  }

  /** Requests cancellation of the live batch. Every thread may call it. */
  cancel(): void {
    Atomics.store(this.ctrl, $SAB_CANCEL, 1);
    Atomics.notify(this.ctrl, $SAB_CANCEL);
  }

  isCancelled(): boolean {
    return Atomics.load(this.ctrl, $SAB_CANCEL) !== 0;
  }

  /** Signals shutdown, wakes every worker and terminates them. */
  shutdown(): void {
    if (this.started === 0) return;
    const life = this.life;
    this.life = null;
    if (life !== null) Atomics.compareExchange(life, 0, 0, $LIFE_CLOSED);
    Atomics.store(this.ctrl, $SAB_GEN, -1);
    Atomics.notify(this.ctrl, $SAB_GEN);
    // Wake an async batch that waits on the done counter so it sees the closed session at once.
    Atomics.notify(this.ctrl, $SAB_DONE);
    const workers = this.workers;
    this.workers = [];
    for (let i = 0; i < workers.length; i++) workers[i]!.terminate();
    this.started = 0;
    this.busy = false;
  }
}
