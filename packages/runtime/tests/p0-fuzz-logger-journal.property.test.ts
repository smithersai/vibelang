import { expect, test } from "bun:test"
import { Context, Effect, Layer, Schema } from "effect"
import * as fc from "fast-check"
import { Durable, Logger } from "vibelang-runtime/experimental"

// P0 fuzz (VIP-72, `Logger.journal`): a durable run's journal holds its log
// records where the run logged them. Each record lands before the step and
// before the completion that followed it, and the run has not returned
// while any record is unwritten. The generated run is a sequence of log
// calls and steps; the generated store is slow by a different amount at
// every write, and is supplied plain, frozen, or wrapped by
// `Logger.journalStore`.
//
// Review findings covered: a durable run can finish before its journal logs
// are written; a frozen store can publish completion before its last log.

const seed = 0x70f0223
type Op = "log" | "step"
const run = fc.record({
  ops: fc.array(fc.constantFrom<Op>("log", "step"), { minLength: 1, maxLength: 6 }),
  // How long each store write takes, in order of arrival, cycled.
  delays: fc.array(fc.nat({ max: 3 }), { minLength: 1, maxLength: 8 }),
  store: fc.constantFrom("plain" as const, "frozen" as const, "journal store over frozen" as const)
})

const Step = Durable.task("p0-fuzz-logger#Step", { payload: { id: Schema.String }, success: Schema.Number })
const Program = Durable.workflow("p0-fuzz-logger#Program", {
  payload: { id: Schema.String, ops: Schema.Array(Schema.String) },
  success: Schema.String
})
const body = Program.toLayer(({ id, ops }) =>
  Effect.forEach(ops, (op, index) => op === "log" ? Effect.logInfo(`m${index}`) : Step({ id: `${id}/${index}` }), { discard: true }).pipe(
    Effect.as("done")
  )
).pipe(Layer.provide(Step.toLayer(() => Effect.succeed(1))))

// A memory store whose appends and commits each take the next generated delay.
const slow = (delays: ReadonlyArray<number>): Durable.Store => {
  const store = Durable.makeMemoryStore()
  let writes = 0
  const late = <A, E>(effect: Effect.Effect<A, E>): Effect.Effect<A, E> => {
    const millis = delays[writes++ % delays.length]!
    return millis === 0
      ? effect
      : Effect.andThen(Effect.promise(() => new Promise<void>((resolve) => setTimeout(resolve, millis))), effect)
  }
  return {
    ...store,
    append: (id, events, at) => Effect.suspend(() => late(store.append(id, events, at))),
    commit: (id, entry, at) => Effect.suspend(() => late(store.commit(id, entry, at)))
  }
}

let cases = 0

test("P0 fuzz: a run's log records land where it logged them, before the next step and before completion, on every store", async () => {
  await fc.assert(
    fc.asyncProperty(run, async ({ ops, delays, store: kind }) => {
      const base = slow(delays)
      const supplied = kind === "plain" ? base : kind === "frozen" ? Object.freeze(base) : Logger.journalStore(Object.freeze(base))
      const payload = { id: `case-${++cases}`, ops }
      const kinds = await Effect.runPromise(Effect.scoped(Effect.gen(function*() {
        // The logger layer outlives the run, as a long-lived host's does: nothing here closes or drains it first.
        const context = yield* Layer.build(Logger.journal.pipe(Layer.provideMerge(body), Layer.provideMerge(Durable.layerStore(supplied))))
        const result = yield* Effect.provideContext(Program.execute(payload), context)
        expect(result).toBe("done")
        const id = yield* Program.executionId(payload)
        // Read through the engine's own store the moment the run returned.
        const entries = yield* Context.get(context, Durable.Durable).internals.store.entries(id)
        return entries.map((entry) =>
          entry.eventType === Logger.eventType ? `log:${(entry.payload as Logger.Record).message[0]}` : entry.eventType
        )
      })))
      const expected = [...ops.map((op, index) => op === "log" ? `log:m${index}` : "StepCompleted"), "RunCompleted"]
      expect(kinds.filter((entry) => entry.startsWith("log:") || entry === "StepCompleted" || entry === "RunCompleted")).toEqual(expected)
      // The supplied store is the caller's: a frozen one is never changed.
      if (kind !== "plain") expect(Object.isFrozen(base)).toBe(true)
    }),
    { seed, numRuns: 200 }
  )
}, 120_000)
