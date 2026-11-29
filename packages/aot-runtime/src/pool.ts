// Persistent multi-core Worker pool over one SharedArrayBuffer.
//
// Buffer layout, all offsets in bytes:
//
//     0                 64-byte control header, Int32Array[0..15] (contracts.go)
//     inputBase         maxTasks * payloadBytes   one fixed-stride input per task
//     outputBase        maxTasks * resultBytes    one fixed-stride output per task
//     arenaBase         arenaBytes                strings and arrays, written by
//                                                 the pool owner before a batch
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

import { $SABCodec } from "./codec.ts";
import {
  $ERR_NONE,
  $ERR_TAG_DIE,
  $ERR_TAG_INTERRUPT,
  $SAB_CANCEL,
  $SAB_DONE,
  $SAB_ERR_FLAG,
  $SAB_ERR_TAG,
  $SAB_GEN,
  $SAB_HEADER_BYTES,
  $SAB_HEADER_WORDS,
  $SAB_KERNEL,
  $SAB_NEXT,
  $SAB_PAYLOAD_BYTES,
  $SAB_READY,
  $SAB_TOTAL,
} from "./rt.ts";
import type { $CancelToken } from "./rt.ts";

export interface $ThreadPoolOptions {
  /** URL of a worker script that calls `$installWorker`. */
  readonly workerUrl: string | URL;
  readonly threads: number;
  readonly maxTasks: number;
  /** Byte stride of one task's input. Rounded up to a multiple of 8. */
  readonly payloadBytes: number;
  /** Byte stride of one task's output. Rounded up to a multiple of 8. */
  readonly resultBytes: number;
  /** Size of the string and array arena. Defaults to 0. */
  readonly arenaBytes?: number;
}

/** The message a pool posts to each worker once, at startup. */
export interface $WorkerInit {
  readonly sab: SharedArrayBuffer;
  readonly maxTasks: number;
  readonly payloadBytes: number;
  readonly resultBytes: number;
}

/**
 * Runs one task inside a worker. Reads the input at `inputOffset`, writes the
 * output at `outputOffset`, and returns 0 on success or a non-zero error tag.
 */
export type $KernelDispatch = (
  kernelId: number,
  taskIndex: number,
  inputOffset: number,
  outputOffset: number,
  codec: $SABCodec,
) => number;

/** `runBatch` status when the batch was cancelled and no task reported an error. */
export const $POOL_CANCELLED = $ERR_TAG_INTERRUPT;

const $GEN_WRAP = 0x7ffffff0;
const $POLL_MS = 50;

function $roundUp8(n: number): number {
  return (n + 7) & ~7;
}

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
  workers: Worker[];
  started: number;
  gen: number;
  busy: boolean;

  constructor(options: $ThreadPoolOptions) {
    if (options.threads < 1) throw new RangeError("threads must be at least 1");
    if (options.maxTasks < 1) throw new RangeError("maxTasks must be at least 1");
    this.workerUrl = typeof options.workerUrl === "string" ? options.workerUrl : options.workerUrl.href;
    this.threads = options.threads | 0;
    this.maxTasks = options.maxTasks | 0;
    this.payloadBytes = $roundUp8(options.payloadBytes);
    this.resultBytes = $roundUp8(options.resultBytes);
    this.arenaBytes = $roundUp8(options.arenaBytes === undefined ? 0 : options.arenaBytes);
    this.inputBase = $SAB_HEADER_BYTES;
    this.outputBase = this.inputBase + this.maxTasks * this.payloadBytes;
    this.arenaBase = this.outputBase + this.maxTasks * this.resultBytes;
    this.sab = new SharedArrayBuffer(this.arenaBase + this.arenaBytes);
    this.ctrl = new Int32Array(this.sab, 0, $SAB_HEADER_WORDS);
    this.codec = new $SABCodec(this.sab);
    this.codec.arena = this.arenaBase;
    this.workers = [];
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

  /** Rewinds the arena cursor. Call it before encoding a new batch's inputs. */
  resetArena(): void {
    this.codec.arena = this.arenaBase;
  }

  /** Spawns the workers on first use and blocks until every worker is parked. */
  ensureStarted(): void {
    if (this.started !== 0) return;
    this.started = 1;
    this.gen = 0;
    const ctrl = this.ctrl;
    Atomics.store(ctrl, $SAB_GEN, 0);
    Atomics.store(ctrl, $SAB_READY, 0);
    const init: $WorkerInit = {
      sab: this.sab,
      maxTasks: this.maxTasks,
      payloadBytes: this.payloadBytes,
      resultBytes: this.resultBytes,
    };
    for (let i = 0; i < this.threads; i++) {
      const worker = new Worker(this.workerUrl);
      worker.postMessage(init);
      this.workers.push(worker);
    }
    this.waitParked();
  }

  waitParked(): void {
    const ctrl = this.ctrl;
    while (true) {
      const ready = Atomics.load(ctrl, $SAB_READY);
      if (ready >= this.threads) return;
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
    if (count < 0 || count > this.maxTasks) {
      throw new RangeError(`batch of ${count} tasks exceeds maxTasks ${this.maxTasks}`);
    }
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

  /**
   * Runs tasks `0..count-1` of kernel `kernelId` and blocks the calling thread
   * until all are done. Returns 0, the first error tag a task reported, or
   * `$POOL_CANCELLED`.
   */
  runBatch(kernelId: number, count: number): number {
    if (count === 0) return $ERR_NONE;
    this.begin(kernelId, count);
    const ctrl = this.ctrl;
    while (true) {
      const done = Atomics.load(ctrl, $SAB_DONE);
      if (done >= count) break;
      Atomics.wait(ctrl, $SAB_DONE, done, $POLL_MS);
    }
    this.busy = false;
    return this.status();
  }

  /**
   * Like `runBatch`, but waits without blocking the calling thread. When
   * `token` is given, cancelling it sets the shared cancel flag, so workers
   * skip the tasks they have not started.
   */
  async runBatchAsync(kernelId: number, count: number, token: $CancelToken | null = null): Promise<number> {
    if (count === 0) return $ERR_NONE;
    this.begin(kernelId, count);
    const ctrl = this.ctrl;
    const off = token === null ? null : token.onCancel(() => this.cancel());
    try {
      while (true) {
        const done = Atomics.load(ctrl, $SAB_DONE);
        if (done >= count) break;
        const waiter = Atomics.waitAsync(ctrl, $SAB_DONE, done, $POLL_MS);
        if (waiter.async) await waiter.value;
      }
    } finally {
      if (off !== null) off();
      this.busy = false;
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
    Atomics.store(this.ctrl, $SAB_GEN, -1);
    Atomics.notify(this.ctrl, $SAB_GEN);
    for (let i = 0; i < this.workers.length; i++) this.workers[i]!.terminate();
    this.workers = [];
    this.started = 0;
    this.busy = false;
  }
}

/**
 * The worker side of the pool. Blocks the worker thread until the pool shuts
 * down. Call it from the worker's first message, or use `$installWorker`.
 */
export function $workerMain(init: $WorkerInit, dispatch: $KernelDispatch): void {
  const ctrl = new Int32Array(init.sab, 0, $SAB_HEADER_WORDS);
  const codec = new $SABCodec(init.sab);
  const payloadBytes = init.payloadBytes | 0;
  const resultBytes = init.resultBytes | 0;
  const inputBase = $SAB_HEADER_BYTES;
  const outputBase = inputBase + (init.maxTasks | 0) * payloadBytes;
  let seenGen = 0;
  Atomics.add(ctrl, $SAB_READY, 1);
  Atomics.notify(ctrl, $SAB_READY);
  while (true) {
    Atomics.wait(ctrl, $SAB_GEN, seenGen);
    const gen = Atomics.load(ctrl, $SAB_GEN);
    if (gen < 0) return;
    if (gen === seenGen) continue;
    if ((gen & 1) !== 0) {
      Atomics.wait(ctrl, $SAB_GEN, gen);
      continue;
    }
    Atomics.sub(ctrl, $SAB_READY, 1);
    if (Atomics.load(ctrl, $SAB_GEN) !== gen) {
      Atomics.add(ctrl, $SAB_READY, 1);
      Atomics.notify(ctrl, $SAB_READY);
      continue;
    }
    seenGen = gen;
    const total = Atomics.load(ctrl, $SAB_TOTAL);
    const kernelId = Atomics.load(ctrl, $SAB_KERNEL);
    while (true) {
      const index = Atomics.add(ctrl, $SAB_NEXT, 1);
      if (index >= total) break;
      if (Atomics.load(ctrl, $SAB_CANCEL) === 0) {
        let tag = 0;
        try {
          tag = dispatch(kernelId, index, inputBase + index * payloadBytes, outputBase + index * resultBytes, codec) | 0;
        } catch {
          tag = $ERR_TAG_DIE;
        }
        if (tag !== 0) {
          if (Atomics.compareExchange(ctrl, $SAB_ERR_FLAG, 0, 1) === 0) {
            Atomics.store(ctrl, $SAB_ERR_TAG, tag);
          }
          Atomics.store(ctrl, $SAB_CANCEL, 1);
        }
      }
      const done = Atomics.add(ctrl, $SAB_DONE, 1) + 1;
      if (done >= total) Atomics.notify(ctrl, $SAB_DONE);
    }
    Atomics.add(ctrl, $SAB_READY, 1);
    Atomics.notify(ctrl, $SAB_READY);
  }
}

/** Installs the pool's message handler in a worker script. */
export function $installWorker(dispatch: $KernelDispatch): void {
  addEventListener("message", (event: MessageEvent<$WorkerInit>) => {
    $workerMain(event.data, dispatch);
  });
}
