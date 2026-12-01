// Layout arithmetic, integer validation and the session liveness word shared
// by the pool owner (`pool.ts`) and the worker loop (`pool-worker.ts`).

import { $SAB_DONE, $SAB_GEN, $SAB_HEADER_BYTES, $SAB_READY } from "./abi.ts";

/** Session liveness word: a worker left its loop abnormally. */
export const $LIFE_FAULT = 1 as const;
/** Session liveness word: the owner shut the session down. */
export const $LIFE_CLOSED = 2 as const;

/** Largest buffer the int32 pointer words of the wire codec can address. */
const $MAX_POOL_BYTES = 0x7ffffff8;

/** Thrown by the pool when a worker crashes, exits, or never starts. */
export class $PoolFault extends Error {
  constructor(message: string) {
    super(message);
    this.name = "$PoolFault";
  }
}

export function $faultMessage(reason: string): $PoolFault {
  return new $PoolFault(`worker pool failed: ${reason}`);
}

/**
 * Returns `value` when it is an integer in `[min, max]`. Throws `RangeError`
 * otherwise, so a fraction or NaN never reaches an `Int32Array`, where it
 * would be truncated silently.
 */
export function $poolInt(name: string, value: number, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new RangeError(`${name} must be an integer from ${min} to ${max}, got ${String(value)}`);
  }
  return value;
}

export interface $PoolLayout {
  readonly maxTasks: number;
  readonly payloadBytes: number;
  readonly resultBytes: number;
  readonly arenaBytes: number;
  readonly taskArenaBytes: number;
  readonly inputBase: number;
  readonly outputBase: number;
  readonly arenaBase: number;
  readonly taskArenaBase: number;
  readonly totalBytes: number;
}

function $roundUp8(n: number): number {
  return Math.ceil(n / 8) * 8;
}

/**
 * Validates the pool dimensions and computes every region's offset. Strides
 * and arena sizes are rounded up to a multiple of 8. The owner and each worker
 * call it with the same arguments, so they agree on every offset.
 */
export function $poolLayout(
  maxTasks: number,
  payloadBytes: number,
  resultBytes: number,
  arenaBytes: number,
  taskArenaBytes: number,
): $PoolLayout {
  const tasks = $poolInt("maxTasks", maxTasks, 1, $MAX_POOL_BYTES);
  const payload = $roundUp8($poolInt("payloadBytes", payloadBytes, 0, $MAX_POOL_BYTES));
  const result = $roundUp8($poolInt("resultBytes", resultBytes, 0, $MAX_POOL_BYTES));
  const arena = $roundUp8($poolInt("arenaBytes", arenaBytes, 0, $MAX_POOL_BYTES));
  const taskArena = $roundUp8($poolInt("taskArenaBytes", taskArenaBytes, 0, $MAX_POOL_BYTES));
  const inputBase = $SAB_HEADER_BYTES;
  const outputBase = inputBase + tasks * payload;
  const arenaBase = outputBase + tasks * result;
  const taskArenaBase = arenaBase + arena;
  const totalBytes = taskArenaBase + tasks * taskArena;
  if (totalBytes > $MAX_POOL_BYTES) {
    throw new RangeError(`pool buffer of ${totalBytes} bytes exceeds the ${$MAX_POOL_BYTES}-byte limit`);
  }
  return {
    maxTasks: tasks,
    payloadBytes: payload,
    resultBytes: result,
    arenaBytes: arena,
    taskArenaBytes: taskArena,
    inputBase,
    outputBase,
    arenaBase,
    taskArenaBase,
    totalBytes,
  };
}

/**
 * Marks a live session as faulted and wakes every owner wait. A session that
 * is already closed or faulted keeps its state. `ctrl` is null when the fault
 * happened before the control header could be mapped.
 */
export function $signalFault(life: Int32Array | null, ctrl: Int32Array | null): void {
  if (life !== null) Atomics.compareExchange(life, 0, 0, $LIFE_FAULT);
  if (ctrl === null) return;
  Atomics.notify(ctrl, $SAB_READY);
  Atomics.notify(ctrl, $SAB_DONE);
  Atomics.notify(ctrl, $SAB_GEN);
}
