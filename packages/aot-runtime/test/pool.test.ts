import { afterEach, describe, expect, test } from "bun:test";
import { $CancelToken } from "../src/cancel.ts";
import { $SABCodec } from "../src/codec.ts";
import { $PoolFault, $POOL_CANCELLED, $ThreadPool, $workerMain } from "../src/pool.ts";
import type { $ThreadPoolOptions } from "../src/pool.ts";
import { $ERR_TAG_DIE, $SAB_GEN, $SAB_HEADER_BYTES, $SAB_PAYLOAD_BYTES, $SAB_TOTAL } from "../src/rt.ts";

const WORKER = new URL("./fixtures/pool-worker.ts", import.meta.url).href;
const CRASH_WORKER = new URL("./fixtures/pool-crash-worker.ts", import.meta.url).href;
const KERNEL_SQUARE = 1;
const KERNEL_STRING = 2;
const KERNEL_EXIT = 3;
const KERNEL_THROW = 4;
const KERNEL_STALL = 5;

const pools: $ThreadPool[] = [];

function makePool(overrides: Partial<$ThreadPoolOptions> = {}): $ThreadPool {
  const pool = new $ThreadPool({
    workerUrl: WORKER,
    threads: 2,
    maxTasks: 8,
    payloadBytes: 16,
    resultBytes: 8,
    startTimeoutMs: 5000,
    ...overrides,
  });
  pools.push(pool);
  return pool;
}

afterEach(() => {
  while (pools.length !== 0) pools.pop()!.shutdown();
});

describe("$ThreadPool integer validation", () => {
  test("a fractional task count throws at once and starts no worker", () => {
    const pool = makePool();
    expect(() => pool.runBatch(KERNEL_SQUARE, 1.5)).toThrow(RangeError);
    expect(pool.started).toBe(0);
    expect(pool.busy).toBe(false);
  });

  test("runBatchAsync rejects a fractional task count", async () => {
    const pool = makePool();
    await expect(pool.runBatchAsync(KERNEL_SQUARE, 1.5)).rejects.toThrow(RangeError);
    expect(pool.started).toBe(0);
  });

  test("task counts outside 0..maxTasks, NaN and Infinity are rejected", () => {
    const pool = makePool();
    for (const count of [-1, 9, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 32 + 1]) {
      expect(() => pool.runBatch(KERNEL_SQUARE, count)).toThrow(RangeError);
      expect(() => pool.begin(KERNEL_SQUARE, count)).toThrow(RangeError);
    }
    expect(() => pool.runBatch(1.5, 1)).toThrow(RangeError);
    expect(pool.started).toBe(0);
    expect(pool.runBatch(KERNEL_SQUARE, 0)).toBe(0);
  });

  test("the constructor rejects non-integer threads, task counts and strides", () => {
    const bad: Array<Partial<$ThreadPoolOptions>> = [
      { threads: 1.5 },
      { threads: 0 },
      { threads: Number.NaN },
      { threads: 4096 },
      { maxTasks: 0 },
      { maxTasks: 2.5 },
      { payloadBytes: 12.5 },
      { payloadBytes: -8 },
      { resultBytes: Number.NaN },
      { resultBytes: Number.POSITIVE_INFINITY },
      { arenaBytes: 0.5 },
      { taskArenaBytes: -1 },
      { startTimeoutMs: 0 },
      { batchTimeoutMs: 1.5 },
      { maxTasks: 2 ** 20, payloadBytes: 2 ** 20 },
    ];
    for (const overrides of bad) {
      expect(() => makePool(overrides)).toThrow(RangeError);
    }
  });

  test("strides round up to 8 and regions do not overlap", () => {
    const pool = makePool({ payloadBytes: 12, resultBytes: 4, arenaBytes: 10, taskArenaBytes: 20 });
    expect(pool.payloadBytes).toBe(16);
    expect(pool.resultBytes).toBe(8);
    expect(pool.inputBase).toBe($SAB_HEADER_BYTES);
    expect(pool.outputBase).toBe(64 + 8 * 16);
    expect(pool.arenaBase).toBe(pool.outputBase + 8 * 8);
    expect(pool.taskArenaBase).toBe(pool.arenaBase + 16);
    expect(pool.taskArenaOffset(3)).toBe(pool.taskArenaBase + 3 * 24);
    expect(pool.sab.byteLength).toBe(pool.taskArenaBase + 8 * 24);
  });
});

describe("$ThreadPool batches", () => {
  test("runs a batch, then reuses the workers for a second batch", async () => {
    const pool = makePool();
    for (let i = 0; i < 8; i++) pool.codec.writeInt32(pool.inputOffset(i), i + 1);
    expect(pool.runBatch(KERNEL_SQUARE, 8)).toBe(0);
    for (let i = 0; i < 8; i++) expect(pool.codec.readInt32(pool.outputOffset(i))).toBe((i + 1) ** 2);
    for (let i = 0; i < 3; i++) pool.codec.writeInt32(pool.inputOffset(i), 10 + i);
    expect(await pool.runBatchAsync(KERNEL_SQUARE, 3)).toBe(0);
    for (let i = 0; i < 3; i++) expect(pool.codec.readInt32(pool.outputOffset(i))).toBe((10 + i) ** 2);
  });

  test("a throwing kernel reports a defect and the batch still drains", () => {
    const pool = makePool();
    expect(pool.runBatch(KERNEL_THROW, 8)).toBe($ERR_TAG_DIE);
    expect(pool.isCancelled()).toBe(true);
    expect($POOL_CANCELLED).not.toBe($ERR_TAG_DIE);
  });
});

describe("$ThreadPool worker output arenas", () => {
  function encodeInputs(pool: $ThreadPool, count: number, width: number): void {
    pool.resetArena();
    for (let i = 0; i < count; i++) {
      pool.codec.arena = pool.codec.writeString(pool.inputOffset(i), pool.codec.arena, `in${i}`);
      pool.codec.writeInt32(pool.inputOffset(i) + 8, width);
    }
  }

  test("each task writes its string inside its own arena and never the header", () => {
    const pool = makePool({ arenaBytes: 64, taskArenaBytes: 32 });
    encodeInputs(pool, 8, 32);
    expect(pool.runBatch(KERNEL_STRING, 8)).toBe(0);
    const ctrl = pool.ctrl;
    expect(Atomics.load(ctrl, $SAB_GEN)).toBe(2);
    expect(Atomics.load(ctrl, $SAB_TOTAL)).toBe(8);
    expect(Atomics.load(ctrl, $SAB_PAYLOAD_BYTES)).toBe(16);
    for (let i = 0; i < 8; i++) {
      const slot = pool.outputOffset(i);
      expect(pool.codec.readInt32(slot)).toBe(pool.taskArenaOffset(i));
      expect(pool.codec.readInt32(slot + 4)).toBe(32);
      expect(pool.codec.readString(slot)).toBe(`in${i}#${i}:`.padEnd(32, "x"));
      expect(pool.codec.readString(pool.inputOffset(i))).toBe(`in${i}`);
    }
  });

  test("a result larger than the task arena is a defect and corrupts nothing", () => {
    const pool = makePool({ arenaBytes: 64, taskArenaBytes: 32 });
    encodeInputs(pool, 8, 33);
    const before = new Uint8Array(pool.sab.slice(0, pool.arenaBase + pool.arenaBytes));
    const inputs = before.slice(pool.inputBase, pool.outputBase);
    expect(pool.runBatch(KERNEL_STRING, 8)).toBe($ERR_TAG_DIE);
    const after = new Uint8Array(pool.sab);
    expect(after.slice(pool.inputBase, pool.outputBase)).toEqual(inputs);
    expect(after.slice(pool.arenaBase, pool.taskArenaBase)).toEqual(before.slice(pool.arenaBase, pool.taskArenaBase));
    expect(Atomics.load(pool.ctrl, $SAB_GEN)).toBe(2);
    expect(Atomics.load(pool.ctrl, $SAB_TOTAL)).toBe(8);
  });

  test("without a task arena a string result is rejected, not written at byte 0", () => {
    const pool = makePool({ arenaBytes: 64 });
    encodeInputs(pool, 4, 8);
    expect(pool.taskArenaBytes).toBe(0);
    expect(pool.runBatch(KERNEL_STRING, 4)).toBe($ERR_TAG_DIE);
    expect(Atomics.load(pool.ctrl, $SAB_GEN)).toBe(2);
    expect(Atomics.load(pool.ctrl, $SAB_TOTAL)).toBe(4);
    for (let i = 0; i < 4; i++) expect(pool.codec.readInt32(pool.outputOffset(i) + 4)).toBe(0);
  });

  test("the owner codec cannot write the header, a slot or a task arena", () => {
    const pool = makePool({ arenaBytes: 16, taskArenaBytes: 16 });
    expect(() => pool.codec.writeString(pool.outputOffset(0), 0, "x")).toThrow(RangeError);
    expect(() => pool.codec.writeString(pool.outputOffset(0), pool.inputBase, "x")).toThrow(RangeError);
    expect(() => pool.codec.writeString(pool.outputOffset(0), pool.taskArenaBase, "x")).toThrow(RangeError);
    expect(() => pool.codec.writeString(pool.outputOffset(0), pool.arenaBase + 8, "123456789")).toThrow(RangeError);
    expect(pool.codec.writeString(pool.outputOffset(0), pool.arenaBase, "ok")).toBe(pool.arenaBase + 2);
  });

  test("a worker codec cannot write another task's arena", () => {
    const pool = makePool({ arenaBytes: 16, taskArenaBytes: 16 });
    const worker = new $SABCodec(pool.sab, pool.arenaBase, pool.sab.byteLength);
    worker.setArena(pool.taskArenaOffset(3), pool.taskArenaOffset(4));
    const slot = pool.outputOffset(3);
    for (const at of [0, pool.inputBase, pool.arenaBase, pool.taskArenaOffset(2), pool.taskArenaOffset(4)]) {
      expect(() => worker.writeString(slot, at, "x")).toThrow(RangeError);
    }
    expect(() => worker.writeString(slot, worker.arena, "x".repeat(17))).toThrow(RangeError);
    expect(worker.writeString(slot, worker.arena, "x".repeat(16))).toBe(pool.taskArenaOffset(4));
    worker.writeInt32(slot, 0);
    expect(() => worker.readString(slot)).toThrow(RangeError);
  });
});

describe("$ThreadPool worker liveness", () => {
  test("a worker that fails to load ends the start with $PoolFault", () => {
    const pool = makePool({ workerUrl: CRASH_WORKER, startTimeoutMs: 400 });
    expect(() => pool.runBatch(KERNEL_SQUARE, 1)).toThrow($PoolFault);
    expect(pool.started).toBe(0);
    expect(pool.busy).toBe(false);
  });

  test("a worker URL that does not exist ends the start with $PoolFault", async () => {
    const pool = makePool({ workerUrl: "file:///nonexistent/vibelang-pool-worker.ts", startTimeoutMs: 400 });
    await expect(pool.runBatchAsync(KERNEL_SQUARE, 1)).rejects.toThrow($PoolFault);
  });

  test("a worker that exits after claiming a task fails a blocking batch", () => {
    const pool = makePool();
    expect(() => pool.runBatch(KERNEL_EXIT, 8)).toThrow($PoolFault);
    expect(pool.started).toBe(0);
    expect(pool.busy).toBe(false);
  });

  test("a worker that exits after claiming a task rejects an async batch", async () => {
    const pool = makePool();
    await expect(pool.runBatchAsync(KERNEL_EXIT, 8)).rejects.toThrow($PoolFault);
    expect(pool.busy).toBe(false);
  });

  test("shutdown rejects an async batch that is still running", async () => {
    const pool = makePool();
    const batch = pool.runBatchAsync(KERNEL_STALL, 2);
    pool.shutdown();
    await expect(batch).rejects.toThrow($PoolFault);
    expect(pool.busy).toBe(false);
  }, 1500);

  test("shutdown rejects an async batch even when a new session has started", async () => {
    const pool = makePool();
    const batch = pool.runBatchAsync(KERNEL_STALL, 2);
    pool.shutdown();
    pool.codec.writeInt32(pool.inputOffset(0), 7);
    expect(pool.runBatch(KERNEL_SQUARE, 1)).toBe(0);
    const next = pool.runBatchAsync(KERNEL_STALL, 1);
    let busyWhenStaleSettled: boolean | null = null;
    const stale = batch.finally(() => {
      busyWhenStaleSettled = pool.busy;
    });
    await expect(stale).rejects.toThrow($PoolFault);
    // The stale batch must not release the new session's batch.
    expect(busyWhenStaleSettled).toBe(true);
    pool.shutdown();
    await expect(next).rejects.toThrow($PoolFault);
  }, 4000);

  test("a stale batch's cancel token cannot cancel a later session's batch", async () => {
    const pool = makePool();
    const token = new $CancelToken(1, null);
    const stale = pool.runBatchAsync(KERNEL_STALL, 2, token);
    pool.shutdown();
    for (let i = 0; i < 3; i++) pool.codec.writeInt32(pool.inputOffset(i), i + 2);
    const next = pool.runBatchAsync(KERNEL_SQUARE, 3);
    // The stale batch's waiter has not resumed, so its listener is still registered.
    token.cancel(7);
    expect(pool.isCancelled()).toBe(false);
    await expect(stale).rejects.toThrow($PoolFault);
    expect(await next).toBe(0);
    for (let i = 0; i < 3; i++) expect(pool.codec.readInt32(pool.outputOffset(i))).toBe((i + 2) ** 2);
  }, 4000);

  test("the pool starts fresh workers after a fault", () => {
    const pool = makePool();
    expect(() => pool.runBatch(KERNEL_EXIT, 8)).toThrow($PoolFault);
    pool.codec.writeInt32(pool.inputOffset(0), 9);
    expect(pool.runBatch(KERNEL_SQUARE, 1)).toBe(0);
    expect(pool.codec.readInt32(pool.outputOffset(0))).toBe(81);
  });

  test("a batch that misses batchTimeoutMs fails instead of waiting forever", () => {
    const pool = makePool({ batchTimeoutMs: 150 });
    expect(() => pool.runBatch(KERNEL_STALL, 2)).toThrow($PoolFault);
  });

  test("$workerMain marks the session faulted when its init is invalid", () => {
    const life = new SharedArrayBuffer(4);
    const sab = new SharedArrayBuffer(128);
    const init = { sab, maxTasks: 1.5, payloadBytes: 8, resultBytes: 8, life };
    expect(() => $workerMain(init, () => 0)).toThrow(RangeError);
    expect(new Int32Array(life)[0]).toBe(1);
    const small = { sab, maxTasks: 64, payloadBytes: 64, resultBytes: 64, life: new SharedArrayBuffer(4) };
    expect(() => $workerMain(small, () => 0)).toThrow(RangeError);
    expect(new Int32Array(small.life)[0]).toBe(1);
  });
});
