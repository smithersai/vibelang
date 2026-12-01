import { expect, test } from "bun:test"
import { Cause, Deferred, Duration, Effect, Exit, Fiber, Layer, Schema, Stream } from "effect"
import { Workflow } from "effect/workflow"
import { Capability, Durable, Memory } from "vibelang-runtime/experimental"

// VIP-66 rule 9: the permissions are `memory:read` and `memory:write`, asked
// for the bank before any I/O. Rule 10: inside a task, recall is a recorded
// step, so a replay reads what the first run recalled.

// A store that counts what reaches it.
const counting = () => {
  const inner = Memory.makeMemoryStore()
  const seen = { reads: 0, writes: 0 }
  const store: Memory.Store = {
    ...inner,
    putFact: (fact) => Effect.andThen(Effect.sync(() => seen.writes++), inner.putFact(fact)),
    putNote: (note) => Effect.andThen(Effect.sync(() => seen.writes++), inner.putNote(note)),
    appendMessage: (message) => Effect.andThen(Effect.sync(() => seen.writes++), inner.appendMessage(message)),
    searchRows: (namespace) => Effect.andThen(Effect.sync(() => seen.reads++), inner.searchRows(namespace)),
    history: (thread, limit) => Effect.andThen(Effect.sync(() => seen.reads++), inner.history(thread, limit)),
    sweep: (options) => Effect.andThen(Effect.sync(() => seen.writes++), inner.sweep(options))
  }
  return { store, seen }
}

const outcome = async (effect: Effect.Effect<unknown, Memory.MemoryError, Memory.Memory>, store: Memory.Store, policy: Layer.Layer<never>) => {
  const exit = await Effect.runPromiseExit(effect.pipe(Effect.provide(policy), Effect.provide(Memory.layerStore(store))))
  if (Exit.isSuccess(exit)) return "ok"
  const error = Cause.findErrorOption(exit.cause)
  if (error._tag === "None") throw new Error(Cause.pretty(exit.cause))
  return `${error.value.code}: ${error.value.message}`
}

const readOnly = Capability.grantStore({ allow: ["memory:read:*"], attended: false })
const agentOnly = Capability.grantStore({ allow: ["memory:*:agent-*"], attended: false })

test("a write asks for memory:write:<bank>, and a refused write never reaches the store", async () => {
  const { store, seen } = counting()
  const refused = await outcome(Memory.remember({ bank: "global-notes", key: "k", text: "t" }), store, readOnly)
  expect(refused).toStartWith("permission_denied: ")
  expect(refused).toContain("memory:write:global-notes")
  expect(await outcome(Memory.note("global-notes", "n"), store, readOnly)).toStartWith("permission_denied")
  expect(await outcome(Memory.thread("t1").append({ id: "m1", role: "user", text: "hi" }), store, readOnly)).toContain("memory:write:thread/t1")
  expect(await outcome(Memory.sweep({ keep: 1 }), store, readOnly)).toContain("memory:write:sweep")
  expect(seen).toEqual({ reads: 0, writes: 0 })
})

test("a read asks for memory:read of every bank it names, under the bank's canonical spelling", async () => {
  const { store, seen } = counting()
  expect(await outcome(Memory.remember({ bank: "agent-reviewer", key: "k", text: "style" }), store, agentOnly)).toBe("ok")
  expect(await outcome(Memory.recall({ banks: ["agent-reviewer"], query: "style" }), store, agentOnly)).toBe("ok")
  const reads = seen.reads
  const mixed = await outcome(Memory.recall({ banks: ["agent-reviewer", "global-notes"], query: "style" }), store, agentOnly)
  expect(mixed).toContain("memory:read:global-notes")
  // A bank with no kind prefix is a flow bank, and is asked for as one.
  expect(await outcome(Memory.recall({ banks: ["scratch"], query: "style" }), store, agentOnly)).toContain("memory:read:flow-scratch")
  expect(await outcome(Memory.thread("t1").history(), store, agentOnly)).toContain("memory:read:thread/t1")
  expect(seen.reads).toBe(reads)
})

test("a ceiling narrows memory the same way, and with no policy nothing is guarded", async () => {
  const { store, seen } = counting()
  const open = Layer.empty as Layer.Layer<never>
  expect(await outcome(Memory.remember({ bank: "user-ada", key: "k", text: "t" }), store, open)).toBe("ok")
  const narrowed = Capability.attenuate(["memory:read:user-ada"])(Memory.remember({ bank: "user-ada", key: "k", text: "again" }))
  expect(await outcome(narrowed, store, open)).toStartWith("permission_denied")
  expect(await outcome(Capability.attenuate(["memory:read:user-ada"])(Memory.recall({ banks: ["user-ada"], query: "t" })), store, open)).toBe("ok")
  expect(seen.writes).toBe(1)
})

test("a model's memory tools return a refusal to the model as a failure value", async () => {
  const { store } = counting()
  const result = await Effect.runPromise(
    Effect.gen(function*() {
      const kit = yield* Memory.tools("agent-reviewer")
      const stream = yield* (kit as any).handle("remember", { key: "k", text: "t" })
      return Array.from(yield* Stream.runCollect(stream as Stream.Stream<unknown>)).at(-1)
    }).pipe(Effect.provide(readOnly), Effect.provide(Memory.layerStore(store))) as Effect.Effect<any>
  )
  expect(result.isFailure).toBe(true)
  expect(result.result.code).toBe("permission_denied")
})

// Rule 10. The task recalls, then dies. Before the run resumes, the fact is
// rewritten. The resumed task's first recall reads its recorded rows; its
// second, new, recall reads the newer memory.
const Step = Durable.task("test#MemoryStep", { payload: { id: Schema.String }, success: Schema.Array(Schema.String), error: Schema.Unknown })
const Flow = Workflow.make("test#MemoryFlow", {
  payload: { id: Schema.String },
  success: Schema.Array(Schema.String),
  error: Schema.Unknown,
  idempotencyKey: ({ id }) => id
})

const flowLayer = (runs: Durable.Store, memory: Memory.Store, died?: Deferred.Deferred<void>) =>
  Flow.toLayer(({ id }) => Step({ id })).pipe(
    Layer.provide(Step.toLayer(() =>
      Effect.gen(function*() {
        const first = yield* Memory.recall({ banks: ["global-notes"], query: "release" })
        if (died !== undefined) yield* Effect.andThen(Deferred.succeed(died, void 0), Effect.never)
        const second = yield* Memory.recall({ banks: ["global-notes"], query: "release version" })
        return [first[0]?.text ?? "none", second[0]?.text ?? "none"]
      }).pipe(Effect.mapError((error) => error.code))
    )),
    Layer.provide(Memory.layerStore(memory)),
    Layer.provideMerge(Durable.layerStore(runs))
  )

const once = (runs: Durable.Store, memory: Memory.Store, dies: boolean) =>
  Effect.runPromise(Effect.gen(function*() {
    const died = yield* Deferred.make<void>()
    const fiber = yield* Effect.forkChild(Effect.exit(Flow.execute({ id: "run" }).pipe(
      Effect.provide(flowLayer(runs, memory, dies ? died : undefined))
    )))
    if (!dies) return yield* Fiber.join(fiber)
    yield* Deferred.await(died)
    yield* Fiber.interrupt(fiber)
    return "died"
  }).pipe(Effect.timeout(Duration.seconds(20))))

test("rule 10: inside a task a recall is a recorded step: a replay reads what the first run recalled, and new work reads newer memory", async () => {
  const runs = Durable.makeMemoryStore()
  const { store, seen } = counting()
  const write = (text: string) => Effect.runPromise(Effect.provide(Memory.remember({ bank: "global-notes", key: "release", text }), Memory.layerStore(store)))
  await write("release is 0.1.0")
  expect(await once(runs, store, true)).toBe("died")
  expect(seen.reads).toBe(1)
  await write("release is 0.2.0")
  expect(await once(runs, store, false)).toEqual(Exit.succeed(["release is 0.1.0", "release is 0.2.0"]))
  // The replayed recall did not read the store; the new one did.
  expect(seen.reads).toBe(2)
})

test("outside a task a recall is live: it reads the store each time", async () => {
  const { store, seen } = counting()
  const layer = Memory.layerStore(store)
  const recall = Memory.recall({ banks: ["global-notes"], query: "release" })
  await Effect.runPromise(Effect.provide(Effect.andThen(recall, recall), layer))
  expect(seen.reads).toBe(2)
})

// A store whose reads fail with the driver's own error as the cause.
const driverError = new Error("SQLITE_IOERR: disk I/O error")
const failingStore = (): Memory.Store => ({
  ...Memory.makeMemoryStore(),
  searchRows: () => Effect.fail(new Memory.MemoryError({ code: "store", message: "The store could not be read.", cause: driverError }))
})

const failureOf = (exit: Exit.Exit<unknown, Memory.MemoryError>): Memory.MemoryError => {
  if (Exit.isSuccess(exit)) throw new Error("expected a failure")
  const error = Cause.findErrorOption(exit.cause)
  if (error._tag === "None") throw new Error(Cause.pretty(exit.cause))
  return error.value
}

test("a live recall's failure keeps the store's cause", async () => {
  const exit = await Effect.runPromiseExit(
    Effect.provide(Memory.recall({ banks: ["global-notes"], query: "release" }), Memory.layerStore(failingStore()))
  )
  const error = failureOf(exit)
  expect(error.code).toBe("store")
  expect(error.cause).toBe(driverError)
})

const CauseStep = Durable.task("test#MemoryCauseStep", { payload: { id: Schema.String }, success: Schema.String, error: Schema.Unknown })
const CauseFlow = Workflow.make("test#MemoryCauseFlow", {
  payload: { id: Schema.String },
  success: Schema.String,
  error: Schema.Unknown,
  idempotencyKey: ({ id }) => id
})

test("inside a task the first failing recall keeps the cause; only its journal entry omits it", async () => {
  const seen: Array<Memory.MemoryError> = []
  const layer = CauseFlow.toLayer(({ id }) => CauseStep({ id })).pipe(
    Layer.provide(CauseStep.toLayer(() =>
      Memory.recall({ banks: ["global-notes"], query: "release" }).pipe(
        Effect.as("recalled"),
        Effect.catch((error) => Effect.as(Effect.sync(() => seen.push(error)), `${error.code}: ${error.message}`))
      )
    )),
    Layer.provide(Memory.layerStore(failingStore())),
    Layer.provideMerge(Durable.layerStore(Durable.makeMemoryStore()))
  )
  const exit = await Effect.runPromiseExit(CauseFlow.execute({ id: "cause" }).pipe(Effect.provide(layer), Effect.timeout(Duration.seconds(20))))
  expect(exit).toEqual(Exit.succeed("store: The store could not be read."))
  expect(seen).toHaveLength(1)
  expect(seen[0]!.cause).toBe(driverError)
})
