// The worker side of the pool. `pool.ts` documents the buffer layout, the
// batch protocol, arena isolation and the liveness word.

import { $SABCodec } from "./codec.ts";
import { $poolLayout, $signalFault } from "./pool-layout.ts";
import type { $PoolLayout } from "./pool-layout.ts";
import {
  $ERR_TAG_DIE,
  $SAB_CANCEL,
  $SAB_DONE,
  $SAB_ERR_FLAG,
  $SAB_ERR_TAG,
  $SAB_GEN,
  $SAB_HEADER_WORDS,
  $SAB_KERNEL,
  $SAB_NEXT,
  $SAB_READY,
  $SAB_TOTAL,
} from "./abi.ts";

/** The message a pool posts to each worker once, at startup. */
export interface $WorkerInit {
  readonly sab: SharedArrayBuffer;
  readonly maxTasks: number;
  readonly payloadBytes: number;
  readonly resultBytes: number;
  /** Size of the owner arena. Defaults to 0. */
  readonly arenaBytes?: number;
  /** Size of each task's output arena. Defaults to 0. */
  readonly taskArenaBytes?: number;
  /** One-word session liveness buffer. Without it the worker reports no fault. */
  readonly life?: SharedArrayBuffer;
}

/**
 * Runs one task inside a worker. Reads the input at `inputOffset`, writes the
 * output at `outputOffset`, and returns 0 on success or a non-zero error tag.
 * `codec` writes strings and arrays only inside the task's own output arena.
 */
export type $KernelDispatch = (
  kernelId: number,
  taskIndex: number,
  inputOffset: number,
  outputOffset: number,
  codec: $SABCodec,
) => number;

interface $ExitEmitter {
  on(event: "exit", listener: () => void): unknown;
  off(event: "exit", listener: () => void): unknown;
}

function $noop(): void {}

/**
 * Runs `listener` when this thread exits, for example through
 * `process.exit()` or an uncaught error. Returns a function that removes it.
 */
function $onThreadExit(listener: () => void): () => void {
  const proc: unknown = Reflect.get(globalThis, "process");
  if (typeof proc !== "object" || proc === null || !("on" in proc) || !("off" in proc)) return $noop;
  if (typeof proc.on !== "function" || typeof proc.off !== "function") return $noop;
  const emitter = proc as $ExitEmitter;
  emitter.on("exit", listener);
  return () => {
    emitter.off("exit", listener);
  };
}

class $WorkerState {
  readonly ctrl: Int32Array;
  readonly life: Int32Array | null;
  readonly layout: $PoolLayout;
  readonly codec: $SABCodec;
  readonly dispatch: $KernelDispatch;

  constructor(init: $WorkerInit, life: Int32Array | null, dispatch: $KernelDispatch) {
    const layout = $poolLayout(
      init.maxTasks,
      init.payloadBytes,
      init.resultBytes,
      init.arenaBytes === undefined ? 0 : init.arenaBytes,
      init.taskArenaBytes === undefined ? 0 : init.taskArenaBytes,
    );
    if (init.sab.byteLength < layout.totalBytes) {
      throw new RangeError(`pool buffer holds ${init.sab.byteLength} bytes, the layout needs ${layout.totalBytes}`);
    }
    this.ctrl = new Int32Array(init.sab, 0, $SAB_HEADER_WORDS);
    this.life = life;
    this.layout = layout;
    this.codec = new $SABCodec(init.sab, layout.arenaBase, layout.totalBytes);
    this.dispatch = dispatch;
  }

  /** True once the session is closed or faulted: the worker must stop. */
  ended(): boolean {
    return this.life !== null && Atomics.load(this.life, 0) !== 0;
  }

  /** Runs task `index` with the codec confined to that task's output arena. */
  runTask(kernelId: number, index: number): number {
    const layout = this.layout;
    const arena = layout.taskArenaBase + index * layout.taskArenaBytes;
    try {
      this.codec.setArena(arena, arena + layout.taskArenaBytes);
      const input = layout.inputBase + index * layout.payloadBytes;
      const output = layout.outputBase + index * layout.resultBytes;
      return this.dispatch(kernelId, index, input, output, this.codec) | 0;
    } catch {
      return $ERR_TAG_DIE;
    }
  }

  /** Claims and runs tasks of the live batch until none is left. */
  drain(): void {
    const ctrl = this.ctrl;
    const total = Math.min(Atomics.load(ctrl, $SAB_TOTAL), this.layout.maxTasks);
    const kernelId = Atomics.load(ctrl, $SAB_KERNEL);
    while (!this.ended()) {
      const index = Atomics.add(ctrl, $SAB_NEXT, 1);
      if (index < 0 || index >= total) break;
      if (Atomics.load(ctrl, $SAB_CANCEL) === 0) {
        const tag = this.runTask(kernelId, index);
        if (tag !== 0) {
          if (Atomics.compareExchange(ctrl, $SAB_ERR_FLAG, 0, 1) === 0) Atomics.store(ctrl, $SAB_ERR_TAG, tag);
          Atomics.store(ctrl, $SAB_CANCEL, 1);
        }
      }
      const done = Atomics.add(ctrl, $SAB_DONE, 1) + 1;
      if (done >= total) Atomics.notify(ctrl, $SAB_DONE);
    }
  }

  /** Parks, wakes on each new even generation and drains it. Returns on shutdown. */
  loop(): void {
    const ctrl = this.ctrl;
    let seenGen = 0;
    Atomics.add(ctrl, $SAB_READY, 1);
    Atomics.notify(ctrl, $SAB_READY);
    while (true) {
      Atomics.wait(ctrl, $SAB_GEN, seenGen);
      const gen = Atomics.load(ctrl, $SAB_GEN);
      if (gen < 0 || this.ended()) return;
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
      this.drain();
      Atomics.add(ctrl, $SAB_READY, 1);
      Atomics.notify(ctrl, $SAB_READY);
    }
  }
}

function $lifeOf(init: $WorkerInit): Int32Array | null {
  return init.life instanceof SharedArrayBuffer && init.life.byteLength >= 4 ? new Int32Array(init.life, 0, 1) : null;
}

function $ctrlOf(init: $WorkerInit): Int32Array | null {
  return init.sab instanceof SharedArrayBuffer && init.sab.byteLength >= $SAB_HEADER_WORDS * 4
    ? new Int32Array(init.sab, 0, $SAB_HEADER_WORDS)
    : null;
}

/**
 * The worker side of the pool. Blocks the worker thread until the pool shuts
 * down. Call it from the worker's first message, or use `$installWorker`.
 *
 * When it leaves abnormally, because `init` is invalid, the loop throws or
 * the thread exits, it marks the session as faulted first, so the owner's
 * wait ends with a `$PoolFault`.
 */
export function $workerMain(init: $WorkerInit, dispatch: $KernelDispatch): void {
  const life = $lifeOf(init);
  const ctrl = $ctrlOf(init);
  let clean = false;
  const onExit = (): void => {
    if (!clean) $signalFault(life, ctrl);
  };
  const unhook = $onThreadExit(onExit);
  try {
    new $WorkerState(init, life, dispatch).loop();
    clean = true;
  } finally {
    unhook();
    onExit();
  }
}

/** Installs the pool's message handler in a worker script. */
export function $installWorker(dispatch: $KernelDispatch): void {
  addEventListener("message", (event: MessageEvent<$WorkerInit>) => {
    $workerMain(event.data, dispatch);
  });
}
