import { afterAll, expect, test } from "bun:test"
import { Cause, Effect, Exit, Layer, ManagedRuntime, Schema } from "effect"
import { Workflow } from "effect/workflow"
import * as fc from "fast-check"
import { Durable, Memory } from "vibelang-runtime/experimental"

// P0 fuzz (VIP-66, recorded recall): the run that meets a failing recall
// fails with the store's own error, cause included, outside a workflow and
// inside a task alike. The generated failure chooses the error's code,
// message and path and what its cause is (an Error, a nested Error, a plain
// value, nothing).
//
// Review finding covered: recording a recall strips the cause from first-run
// failures.

const seed = 0x70f0225
const codes = ["store", "not_found", "invalid_argument", "embedding_unavailable", "fts_not_enabled"] as const
const cause = fc.oneof(
  fc.string({ maxLength: 20 }).map((message) => new Error(message)),
  fc.string({ maxLength: 20 }).map((message) => new Error("outer", { cause: new TypeError(message) })),
  fc.record({ errno: fc.integer(), code: fc.constantFrom("SQLITE_IOERR", "SQLITE_BUSY") }),
  fc.string({ maxLength: 20 }),
  fc.integer(),
  fc.constant(undefined)
)
const failure = fc.record({
  code: fc.constantFrom(...codes),
  message: fc.string({ maxLength: 40 }),
  path: fc.option(fc.array(fc.constantFrom("banks", "0", "query"), { maxLength: 3 }), { nil: undefined }),
  cause,
  inTask: fc.boolean()
})

// The store fails every read with the error the current case built.
let current: Memory.MemoryError | undefined
const failing: Memory.Store = {
  ...Memory.makeMemoryStore(),
  searchRows: () => Effect.fail(current!)
}
const recall = Memory.recall({ banks: ["global-notes"], query: "release" })

const Step = Durable.task("p0-fuzz-memory-cause#Step", { payload: { id: Schema.String }, success: Schema.String, error: Schema.Unknown })
const Flow = Workflow.make("p0-fuzz-memory-cause#Flow", {
  payload: { id: Schema.String },
  success: Schema.String,
  error: Schema.Unknown,
  idempotencyKey: ({ id }) => id
})
const seen: Array<Memory.MemoryError> = []
const runtime = ManagedRuntime.make(
  Flow.toLayer(({ id }) => Step({ id })).pipe(
    Layer.provide(Step.toLayer(() =>
      recall.pipe(Effect.as("recalled"), Effect.catch((error) => Effect.as(Effect.sync(() => seen.push(error)), "failed")))
    )),
    Layer.provideMerge(Memory.layerStore(failing)),
    Layer.provideMerge(Durable.layerStore(Durable.makeMemoryStore()))
  )
)
afterAll(() => runtime.dispose())

let cases = 0

test("P0 fuzz: the run that meets a failing recall sees the store's own error and cause, live and inside a task", async () => {
  await fc.assert(
    fc.asyncProperty(failure, async ({ code, message, path, cause, inTask }) => {
      const thrown = new Memory.MemoryError({ code, message, path, cause })
      current = thrown
      let met: Memory.MemoryError
      if (inTask) {
        seen.length = 0
        expect(await runtime.runPromise(Flow.execute({ id: `case-${++cases}` }))).toBe("failed")
        expect(seen).toHaveLength(1)
        met = seen[0]!
      } else {
        const exit = await runtime.runPromiseExit(recall)
        if (Exit.isSuccess(exit)) throw new Error("the recall succeeded over a failing store")
        const found = Cause.findErrorOption(exit.cause)
        if (found._tag === "None") throw new Error(Cause.pretty(exit.cause))
        met = found.value
      }
      expect(met.code).toBe(code)
      expect(met.message).toBe(message)
      expect(met.path).toEqual(path)
      // The cause is the very value the store failed with, not a copy and not dropped.
      expect(met.cause).toBe(cause)
    }),
    { seed, numRuns: 300 }
  )
}, 120_000)
