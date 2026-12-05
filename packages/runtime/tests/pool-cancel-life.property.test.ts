// A cancellation token belongs to the batch it was passed to and to the pool
// session ("life") that batch ran in. `shutdown` ends a session, and a later
// batch starts a new one over the same control buffer, so a token of an ended
// session must not reach the new session's cancel flag.
//
// The property generates the interleaving: a run of batches that finish or
// stall, each with its own token; while each one waits, cancellations of its
// token or of an earlier batch's token and returns to the event loop, in any
// order; then a shutdown or the batch's own end. A model predicts every
// batch's outcome from its own token and its own session only.
//
// This file lives here, not in packages/aot-runtime/test, because that
// package has no node_modules: fast-check resolves from this package.
import { expect, test } from "bun:test"
import fc from "fast-check"
import { $PoolFault, $POOL_CANCELLED, $ThreadPool } from "../../aot-runtime/src/pool.ts"
import { $CancelToken } from "../../aot-runtime/src/rt.ts"

const WORKER = new URL("../../aot-runtime/test/fixtures/pool-worker.ts", import.meta.url).href
const KERNEL_SQUARE = 1
const KERNEL_STALL = 5
const MAX_TASKS = 4

type Step = { readonly kind: "cancel"; readonly back: number } | { readonly kind: "tick" }

/** One batch: how it starts, what happens while it waits, and how it ends. */
interface Round {
  readonly stall: boolean
  readonly count: number
  readonly precancelled: boolean
  readonly during: ReadonlyArray<Step>
  /** `settle` awaits a batch that can finish; a stalled batch ends by `shutdown` either way. */
  readonly end: "shutdown" | "settle"
}

type Outcome =
  | { readonly kind: "status"; readonly status: number; readonly outputs: ReadonlyArray<number> }
  | { readonly kind: "fault" }
  | { readonly kind: "other"; readonly error: unknown }

interface Batch {
  readonly token: $CancelToken
  readonly stall: boolean
  readonly count: number
  outcome: Promise<Outcome>
  /** The session ended while the batch was still waiting: it must reject with `$PoolFault`. */
  doomed: boolean
  /** The batch's own token was cancelled while the batch was waiting in a live session. */
  cancelled: boolean
  settled: boolean
}

// `back` counts batches from the newest: 0 is the batch of this round, 1 the
// one before it, whose session a `shutdown` may already have ended.
const step: fc.Arbitrary<Step> = fc.oneof(
  { weight: 4, arbitrary: fc.record({ kind: fc.constant("cancel" as const), back: fc.nat({ max: 3 }) }) },
  { weight: 1, arbitrary: fc.constant({ kind: "tick" as const }) },
)

const round: fc.Arbitrary<Round> = fc.record({
  stall: fc.boolean(),
  count: fc.integer({ min: 1, max: MAX_TASKS }),
  precancelled: fc.integer({ min: 0, max: 5 }).map((n) => n === 0),
  during: fc.array(step, { maxLength: 3 }),
  end: fc.constantFrom("shutdown" as const, "settle" as const),
})

const NEVER: Promise<Outcome> = new Promise(() => {})

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

// A batch holds a listener on its token from the moment it starts waiting
// until it stops or the token is cancelled, so the listener is an exact,
// synchronous probe for "the batch is still waiting". A batch cancelled while
// it waited resumes on a later turn of the event loop, and `settled` records
// that turn.
const waiting = (batch: Batch): boolean =>
  batch.token.listeners.length !== 0 || (batch.cancelled && !batch.settled)

function outputsOf(pool: $ThreadPool, count: number): ReadonlyArray<number> {
  const outputs: number[] = []
  for (let i = 0; i < count; i++) outputs.push(pool.codec.readInt32(pool.outputOffset(i)))
  return outputs
}

function start(pool: $ThreadPool, stall: boolean, count: number, precancelled: boolean): Batch {
  const token = new $CancelToken(0, null)
  if (precancelled) token.cancel(0)
  for (let i = 0; i < MAX_TASKS; i++) {
    pool.codec.writeInt32(pool.inputOffset(i), i + 2)
    pool.codec.writeInt32(pool.outputOffset(i), 0)
  }
  const status = pool.runBatchAsync(stall ? KERNEL_STALL : KERNEL_SQUARE, count, token)
  // A batch whose tasks are done before its first wait finishes without
  // suspending and leaves the pool free. Its outputs are read here, before a
  // later step of the run can start the next batch over them.
  const early = pool.busy ? null : outputsOf(pool, count)
  const batch: Batch = { token, stall, count, outcome: NEVER, doomed: false, cancelled: precancelled, settled: false }
  batch.outcome = status.then(
    (value): Outcome => {
      batch.settled = true
      return { kind: "status", status: value, outputs: early === null ? outputsOf(pool, count) : early }
    },
    (error: unknown): Outcome => {
      batch.settled = true
      return error instanceof $PoolFault ? { kind: "fault" } : { kind: "other", error }
    },
  )
  return batch
}

function shutdown(pool: $ThreadPool, current: Batch): void {
  // A stalled batch never finishes on its own within a run.
  if (current.stall || waiting(current)) current.doomed = true
  pool.shutdown()
}

function expected(batch: Batch): Outcome | { readonly kind: "cancelled" } {
  if (batch.doomed) return { kind: "fault" }
  if (batch.cancelled) return { kind: "cancelled" }
  const outputs: number[] = []
  for (let i = 0; i < batch.count; i++) outputs.push((i + 2) ** 2)
  return { kind: "status", status: 0, outputs }
}

function cancel(batches: ReadonlyArray<Batch>, back: number): void {
  if (back >= batches.length) return
  const batch = batches[batches.length - 1 - back]!
  // A stalled batch that skips its remaining tasks still waits out the task
  // it is in, so a run ends a stalled batch by `shutdown` only.
  if (back === 0 && batch.stall) return
  if (waiting(batch) && !batch.doomed) batch.cancelled = true
  batch.token.cancel(0)
}

async function run(rounds: ReadonlyArray<Round>): Promise<void> {
  const pool = new $ThreadPool({
    workerUrl: WORKER,
    threads: 1,
    maxTasks: MAX_TASKS,
    payloadBytes: 8,
    resultBytes: 8,
    startTimeoutMs: 5000,
    batchTimeoutMs: 5000,
  })
  const batches: Batch[] = []
  try {
    for (const spec of rounds) {
      // A token cancelled before its batch starts holds no listener, so that
      // batch is one that can finish and is awaited at once.
      const precancelled = spec.precancelled && !spec.stall
      const batch = start(pool, spec.stall, spec.count, precancelled)
      batches.push(batch)
      if (precancelled) await batch.outcome
      for (const during of spec.during) {
        if (during.kind === "tick") await tick()
        else cancel(batches, during.back)
      }
      if (spec.stall || spec.end === "shutdown") shutdown(pool, batch)
      else await batch.outcome
    }
    const outcomes = await Promise.all(batches.map((batch) => batch.outcome))
    for (let i = 0; i < batches.length; i++) {
      const want = expected(batches[i]!)
      const got = outcomes[i]!
      if (want.kind === "cancelled") {
        expect({ batch: i, kind: got.kind, status: got.kind === "status" ? got.status : -1 }).toEqual({
          batch: i,
          kind: "status",
          status: $POOL_CANCELLED,
        })
      } else {
        expect({ batch: i, outcome: got }).toEqual({ batch: i, outcome: want })
      }
    }
  } finally {
    pool.shutdown()
  }
}

test("a token cancels its own batch in its own session and no other batch", async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(round, { minLength: 1, maxLength: 5 }), run),
    { seed: 0x0a0c1fe, numRuns: 200 },
  )
}, 120000)
