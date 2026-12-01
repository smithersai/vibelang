import { afterEach, expect, test } from "bun:test";
import fc from "fast-check";
import { $CancelToken } from "../src/cancel.ts";
import { $PoolFault, $POOL_CANCELLED, $ThreadPool } from "../src/pool.ts";

// Property: a cancel token handed to an async batch belongs to that batch's
// pool session. Once `shutdown` closes the session, cancelling the token, at
// any later point and in any order relative to other closed sessions' tokens,
// must not touch the shared cancel flag or change what the batch of the
// current session returns. The current batch's own token still cancels it.

const WORKER = new URL("./fixtures/pool-worker.ts", import.meta.url).href;
const KERNEL_SQUARE = 1;
const KERNEL_STALL = 5;

/** When a closed session's token is cancelled, relative to the current batch. */
type When = "before-start" | "after-start" | "after-stale-settled" | "never";

interface Scenario {
  /** One entry per session that is started and then shut down. */
  readonly stale: ReadonlyArray<{ readonly tasks: number; readonly when: When }>;
  /** Inputs of the current session's batch. */
  readonly inputs: ReadonlyArray<number>;
  /** Whether the current batch gets its own token, and whether that token is cancelled. */
  readonly current: "no-token" | "token" | "token-cancelled";
  /** Order in which the after-start cancellations fire. */
  readonly reversed: boolean;
}

const scenarios: fc.Arbitrary<Scenario> = fc.record({
  stale: fc.array(
    fc.record({
      tasks: fc.integer({ min: 1, max: 3 }),
      when: fc.constantFrom<When>("before-start", "after-start", "after-start", "after-stale-settled", "never"),
    }),
    { minLength: 1, maxLength: 3 },
  ),
  inputs: fc.array(fc.integer({ min: -1000, max: 1000 }), { minLength: 1, maxLength: 4 }),
  current: fc.constantFrom<Scenario["current"]>("no-token", "token", "token-cancelled"),
  reversed: fc.boolean(),
});

let pool: $ThreadPool | null = null;

afterEach(() => {
  if (pool !== null) pool.shutdown();
  pool = null;
});

async function runScenario(p: $ThreadPool, s: Scenario): Promise<void> {
  const tokens: $CancelToken[] = [];
  const settled: Promise<unknown>[] = [];
  for (let i = 0; i < s.stale.length; i++) {
    const token = new $CancelToken(i + 1, null);
    tokens.push(token);
    // Catch at once: the batch rejects when its session closes.
    settled.push(p.runBatchAsync(KERNEL_STALL, s.stale[i]!.tasks, token).then(
      (tag) => tag,
      (error: unknown) => error,
    ));
    p.shutdown();
  }
  const fire = (when: When): void => {
    const order = s.stale.map((_, i) => i);
    if (s.reversed) order.reverse();
    for (const i of order) if (s.stale[i]!.when === when) tokens[i]!.cancel(90 + i);
  };

  fire("before-start");
  for (let i = 0; i < s.inputs.length; i++) p.codec.writeInt32(p.inputOffset(i), s.inputs[i]!);
  const own = s.current === "no-token" ? null : new $CancelToken(50, null);
  const next = p.runBatchAsync(KERNEL_SQUARE, s.inputs.length, own);
  // A failed assertion below shuts the pool down; keep that from surfacing as an unhandled rejection.
  next.catch(() => {});
  expect(p.isCancelled()).toBe(false);

  // The stale waiters have not resumed, so their listeners are still registered.
  fire("after-start");
  expect(p.isCancelled()).toBe(false);

  // The live batch's own token still works. Its workers are real threads and
  // may already have finished the batch, which unregisters the listener, so
  // the flag after this call says whether the cancellation landed.
  if (s.current === "token-cancelled") own!.cancel(7);
  const cancelled = p.isCancelled();
  if (s.current !== "token-cancelled") expect(cancelled).toBe(false);

  for (const outcome of await Promise.all(settled)) expect(outcome).toBeInstanceOf($PoolFault);
  fire("after-stale-settled");
  expect(p.isCancelled()).toBe(cancelled);

  if (cancelled) {
    expect(await next).toBe($POOL_CANCELLED);
    return;
  }
  expect(await next).toBe(0);
  expect(p.isCancelled()).toBe(false);
  for (let i = 0; i < s.inputs.length; i++) {
    expect(p.codec.readInt32(p.outputOffset(i))).toBe(s.inputs[i]! ** 2);
  }
}

test("property: a closed session's cancel token never reaches the current batch", async () => {
  await fc.assert(
    fc.asyncProperty(scenarios, async (s) => {
      pool = new $ThreadPool({
        workerUrl: WORKER,
        threads: 1,
        maxTasks: 4,
        payloadBytes: 8,
        resultBytes: 8,
        startTimeoutMs: 5000,
      });
      try {
        await runScenario(pool, s);
      } finally {
        pool.shutdown();
        pool = null;
      }
    }),
    { numRuns: 200, seed: 20261201 },
  );
}, 120000);
