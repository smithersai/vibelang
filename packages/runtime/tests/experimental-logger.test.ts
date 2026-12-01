import { expect, test } from "bun:test"
import { Effect, Fiber, Layer, Logger as EffectLogger, Schema, Stream } from "effect"
import { Durable } from "vibelang-runtime/experimental"
import * as Logger from "../src/experimental/Logger.js"

// VIP-72: `Experimental.Logger.journal` mirrors each log record of a durable
// run into that run's journal, scrubbed by the journal's rules.

const SECRET = "ghp_ABCDEFGHIJKLMNOPQRSTUVWX"

const Fetch = Durable.task("logger#Fetch", { payload: { id: Schema.String }, success: Schema.Number })
const Label = Durable.task("logger#Label", { payload: { count: Schema.Number }, success: Schema.String })
const Triage = Durable.workflow("logger#Triage", { payload: { id: Schema.String }, success: Schema.String })

const body = ({ id }: { readonly id: string }) =>
  Effect.gen(function*() {
    yield* Effect.logInfo(`triage started with token=${SECRET}`).pipe(
      Effect.annotateLogs({ issue: id, api_key: "plain-value-123" })
    )
    const count = yield* Fetch({ id })
    yield* Effect.logWarning("fetched", count)
    return yield* Label({ count })
  })

const engine = (store: Durable.Store) =>
  Triage.toLayer(body).pipe(
    Layer.provide(Fetch.toLayer(() => Effect.succeed(3))),
    Layer.provide(Label.toLayer(({ count }) => Effect.succeed(`labeled ${count}`))),
    Layer.provideMerge(Durable.layerStore(store))
  )

const history = (store: Durable.Store, run: string) =>
  Effect.runPromise(Stream.runCollect(Durable.history(run)).pipe(Effect.provide(Durable.layerStore(store)))).then(Array.from)

test("VIP-72: Logger.journal mirrors a run's log records into its journal, in order and scrubbed", async () => {
  const store = Durable.makeMemoryStore()
  const layer = Logger.journal.pipe(Layer.provideMerge(engine(store)))
  const result = await Effect.runPromise(Triage.execute({ id: "i1" }).pipe(Effect.provide(layer)))
  expect(result).toBe("labeled 3")
  const run = await Effect.runPromise(Triage.executionId({ id: "i1" }))
  const journal = await history(store, run)
  const kinds = journal.map((entry) => entry.eventType)
  const logs = journal.filter((entry) => entry.eventType === Logger.eventType)
  expect(logs).toHaveLength(2)
  // Each record sits where it was logged: before the first step, then between the steps.
  expect(kinds.indexOf(Logger.eventType)).toBeLessThan(kinds.indexOf("StepStarted"))
  expect(kinds.lastIndexOf(Logger.eventType)).toBeGreaterThan(kinds.indexOf("StepCompleted"))
  expect(kinds.lastIndexOf(Logger.eventType)).toBeLessThan(kinds.lastIndexOf("StepStarted"))
  const [first, second] = logs.map((entry) => entry.payload as Logger.Record)
  expect(first!.level).toBe("Info")
  expect(first!.message).toEqual(["triage started with token=[REDACTED]"])
  expect(first!.annotations).toEqual({ issue: "i1", api_key: "[REDACTED]" })
  expect(second!.level).toBe("Warn")
  expect(second!.message).toEqual(["fetched", 3])
  const text = JSON.stringify(journal)
  expect(text).not.toContain(SECRET)
  expect(text).not.toContain("plain-value-123")
})

test("VIP-72: a record outside a durable run is not journaled, and the program's own loggers still see every record", async () => {
  const store = Durable.makeMemoryStore()
  const seen: Array<unknown> = []
  const own = EffectLogger.layer([EffectLogger.make((options) => void seen.push(options.message))])
  const layer = Logger.journal.pipe(Layer.provideMerge(engine(store)), Layer.provide(own))
  await Effect.runPromise(Effect.logInfo("outside").pipe(
    Effect.andThen(Triage.execute({ id: "i2" })),
    Effect.provide(layer)
  ))
  const runs = await Effect.runPromise(Stream.runCollect(Durable.runs()).pipe(Effect.provide(Durable.layerStore(store))))
  const all = (await Promise.all(Array.from(runs).map((row) => history(store, row.run)))).flat()
  expect(all.filter((entry) => entry.eventType === Logger.eventType)).toHaveLength(2)
  expect(JSON.stringify(all)).not.toContain("outside")
  expect(seen).toContainEqual(["outside"])
  expect(seen).toHaveLength(3)
})

test("VIP-72 rule 1: without the layer nothing is journaled, and a journal that refuses a record never fails the step", async () => {
  const plain = Durable.makeMemoryStore()
  await Effect.runPromise(Triage.execute({ id: "i3" }).pipe(Effect.provide(engine(plain))))
  const run = await Effect.runPromise(Triage.executionId({ id: "i3" }))
  expect((await history(plain, run)).some((entry) => entry.eventType === Logger.eventType)).toBe(false)

  const inner = Durable.makeMemoryStore()
  const refusing: Durable.Store = { ...inner, append: () => Effect.die(new Error("the journal is full")) }
  const result = await Effect.runPromise(
    Triage.execute({ id: "i3" }).pipe(Effect.provide(Logger.journal.pipe(Layer.provideMerge(engine(refusing)))))
  )
  expect(result).toBe("labeled 3")
})

test("VIP-72 rule 1: a logged value with neither a JSON nor a string form never fails the step, and is journaled as a placeholder", async () => {
  const store = Durable.makeMemoryStore()
  const strange = Object.create(null) as { self?: unknown }
  strange.self = strange
  const Odd = Durable.workflow("logger#Odd", { payload: { id: Schema.String }, success: Schema.String })
  const layer = Logger.journal.pipe(Layer.provideMerge(Odd.toLayer(() =>
    Effect.logInfo("strange", strange).pipe(Effect.annotateLogs({ odd: strange }), Effect.as("done"))
  ).pipe(Layer.provideMerge(Durable.layerStore(store)))))
  const result = await Effect.runPromise(Odd.execute({ id: "o1" }).pipe(Effect.provide(layer)))
  expect(result).toBe("done")
  const run = await Effect.runPromise(Odd.executionId({ id: "o1" }))
  const logs = (await history(store, run)).filter((entry) => entry.eventType === Logger.eventType)
  expect(logs).toHaveLength(1)
  const entry = logs[0]!.payload as Logger.Record
  expect(entry.message[0]).toBe("strange")
  expect(typeof entry.message[1]).toBe("string")
  expect(typeof entry.annotations.odd).toBe("string")
})

test("VIP-72: a journal that is slow to take a record keeps a run's records in order, and none is lost when the host shuts down", async () => {
  const inner = Durable.makeMemoryStore()
  let held = false
  // The first log record waits 50 ms behind a barrier; every other write is immediate.
  const slow: Durable.Store = {
    ...inner,
    append: (run, events, at) =>
      events.some((event) => event.eventType === Logger.eventType) && !held
        ? Effect.promise(() => {
          held = true
          return new Promise<void>((resolve) => setTimeout(resolve, 50))
        }).pipe(Effect.andThen(inner.append(run, events, at)))
        : inner.append(run, events, at)
  }
  const Chatty = Durable.workflow("logger#Chatty", { payload: { id: Schema.String }, success: Schema.String })
  const layer = Logger.journal.pipe(Layer.provideMerge(Chatty.toLayer(() =>
    Effect.logInfo("one").pipe(Effect.andThen(Effect.logInfo("two")), Effect.andThen(Effect.logInfo("three")), Effect.as("done"))
  ).pipe(Layer.provideMerge(Durable.layerStore(slow)))))
  // The host's layer closes as soon as the run returns.
  expect(await Effect.runPromise(Chatty.execute({ id: "c1" }).pipe(Effect.provide(layer)))).toBe("done")
  expect(held).toBe(true)
  const run = await Effect.runPromise(Chatty.executionId({ id: "c1" }))
  const logs = (await history(inner, run)).filter((entry) => entry.eventType === Logger.eventType)
  expect(logs.map((entry) => (entry.payload as Logger.Record).message)).toEqual([["one"], ["two"], ["three"]])
})

test("VIP-72: over a journal store, a run whose first log record is held does not step or complete before it is written", async () => {
  const inner = Durable.makeMemoryStore()
  let release!: () => void
  const barrier = new Promise<void>((resolve) => { release = resolve })
  let reached!: () => void
  const atBarrier = new Promise<void>((resolve) => { reached = resolve })
  let held = false
  // The first log record waits at a barrier the test opens; every other write is immediate.
  const slow: Durable.Store = {
    ...inner,
    append: (run, events, at) =>
      events.some((event) => event.eventType === Logger.eventType) && !held
        ? Effect.promise(() => {
          held = true
          reached()
          return barrier
        }).pipe(Effect.andThen(inner.append(run, events, at)))
        : inner.append(run, events, at)
  }
  const Step = Durable.task("logger#OrderedStep", { payload: { id: Schema.String }, success: Schema.Number })
  const Ordered = Durable.workflow("logger#Ordered", { payload: { id: Schema.String }, success: Schema.String })
  const layer = Logger.journal.pipe(Layer.provideMerge(Ordered.toLayer(({ id }) =>
    Effect.logInfo("before").pipe(Effect.andThen(Step({ id })), Effect.andThen(Effect.logInfo("after")), Effect.as("done"))
  ).pipe(Layer.provide(Step.toLayer(() => Effect.succeed(1))), Layer.provideMerge(Durable.layerStore(Logger.journalStore(slow))))))
  const run = await Effect.runPromise(Ordered.executionId({ id: "o1" }))
  // The logger layer outlives the run, as a long-lived host's does.
  await Effect.runPromise(Effect.scoped(Effect.gen(function*() {
    const context = yield* Layer.build(layer)
    const fiber = yield* Effect.forkChild(Effect.provideContext(Ordered.execute({ id: "o1" }), context))
    yield* Effect.promise(() => atBarrier)
    yield* Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 100)))
    // Held: nothing after the record, neither the step nor the completion, is in the journal.
    const during = (yield* inner.entries(run)).map((entry) => entry.eventType)
    expect(during.filter((kind) => kind === "StepCompleted" || kind === "RunCompleted")).toEqual([])
    expect(fiber.pollUnsafe()).toBeUndefined()
    release()
    expect(yield* Fiber.join(fiber)).toBe("done")
    yield* Effect.provideContext(Logger.drain(run), context)
    // Completed: every record is in, each where it was logged.
    const kinds = (yield* inner.entries(run)).map((entry) =>
      entry.eventType === Logger.eventType ? `log:${(entry.payload as Logger.Record).message[0]}` : entry.eventType
    )
    const at = (kind: string) => kinds.indexOf(kind)
    expect(at("log:before")).toBeGreaterThanOrEqual(0)
    expect(at("log:before")).toBeLessThan(kinds.findIndex((kind) => kind === "StepCompleted"))
    expect(kinds.findIndex((kind) => kind === "StepCompleted")).toBeLessThan(at("log:after"))
    expect(at("log:after")).toBeLessThan(at("RunCompleted"))
  })))
})
