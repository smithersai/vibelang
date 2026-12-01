import { afterAll, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Context, Deferred, Effect, Fiber, Layer, Schema } from "effect"
import { WorkflowEngine } from "effect/workflow"
import { Durable, Test } from "vibelang-runtime/experimental"
import * as Logger from "../src/experimental/Logger.js"
import { layer as sqlite } from "./fixtures/bun-sqlite-client.ts"

// VIP-72: `Logger.journal` orders a run's journal writes behind the records
// it logged, on every store, in the caller's fiber, and a resumed run
// tolerates the records already in its journal.

const scratch = mkdtempSync(join(tmpdir(), "logger-ordering-"))
afterAll(() => rmSync(scratch, { recursive: true, force: true }))

type Engine = Layer.Layer<WorkflowEngine.WorkflowEngine | Durable.Durable>
const isLog = (events: ReadonlyArray<{ readonly eventType: string }>) => events.some((event) => event.eventType === Logger.eventType)

// Holds the engine's store at its first log append until `release` is called.
// It changes the store the engine already has, as a slow disk would.
const barrier = () => {
  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  let reached!: () => void
  const atGate = new Promise<void>((resolve) => { reached = resolve })
  const calls = { truncate: 0 }
  let held = false
  const patch = <S extends Durable.Store>(target: S): S => {
    const store = target as { -readonly [K in keyof Durable.Store]: Durable.Store[K] }
    const append = store.append.bind(store)
    const truncate = store.truncate.bind(store)
    store.append = (run, events, at) =>
      isLog(events) && !held
        ? Effect.promise(() => {
          held = true
          reached()
          return gate
        }).pipe(Effect.andThen(append(run, events, at)))
        : append(run, events, at)
    store.truncate = (run, seq, owner, at) => Effect.suspend(() => (calls.truncate++, truncate(run, seq, owner, at)))
    return target
  }
  const layer = Layer.effectDiscard(Effect.map(Effect.service(Durable.Durable), (durable) => void patch(durable.internals.store)))
  return { patch, layer, release, atGate, calls }
}

const Step = Durable.task("logger-ordering#Step", { payload: { id: Schema.String }, success: Schema.Number })
const Ordered = Durable.workflow("logger-ordering#Ordered", { payload: { id: Schema.String }, success: Schema.String })
const program = (engine: Engine, hold: Layer.Layer<never, never, Durable.Durable> = Layer.empty) =>
  Logger.journal.pipe(Layer.provideMerge(hold), Layer.provideMerge(
    Ordered.toLayer(({ id }) =>
      Effect.logInfo("before").pipe(Effect.andThen(Step({ id })), Effect.andThen(Effect.logInfo("after")), Effect.as("done"))
    ).pipe(Layer.provide(Step.toLayer(() => Effect.succeed(1))), Layer.provideMerge(engine))
  ))
const kindsOf = (store: Durable.Store, run: string) =>
  Effect.map(store.entries(run), (entries) =>
    entries.map((entry) => entry.eventType === Logger.eventType ? `log:${(entry.payload as Logger.Record).message[0]}` : entry.eventType))
const pause = (millis: number) => Effect.promise(() => new Promise((resolve) => setTimeout(resolve, millis)))

type Hold = ReturnType<typeof barrier>
const stores: ReadonlyArray<readonly [string, (hold: Hold) => ReturnType<typeof program>]> = [
  ["a memory store", (hold) => program(Durable.layerStore(hold.patch(Durable.makeMemoryStore())))],
  ["Durable.layerSql", (hold) =>
    program(Durable.layerSql.pipe(Layer.provide(sqlite(join(scratch, `${globalThis.crypto.randomUUID()}.db`)))), hold.layer)],
  ["a journal store", (hold) => program(Durable.layerStore(Logger.journalStore(hold.patch(Durable.makeMemoryStore()))))]
]

for (const [name, build] of stores) {
  test(`VIP-72: over ${name}, a run does not step or complete before a held log record is written`, async () => {
    const hold = barrier()
    const run = await Effect.runPromise(Ordered.executionId({ id: "o1" }))
    // The logger layer outlives the run, as a long-lived host's does.
    await Effect.runPromise(Effect.scoped(Effect.gen(function*() {
      const context = yield* Layer.build(build(hold))
      const store = Context.get(context, Durable.Durable).internals.store
      const fiber = yield* Effect.forkChild(Effect.provideContext(Ordered.execute({ id: "o1" }), context))
      yield* Effect.promise(() => hold.atGate)
      yield* pause(100)
      // Held: neither the step nor the completion is in the journal, and the run has not returned.
      const during = yield* kindsOf(store, run)
      expect(during.filter((kind) => kind === "StepCompleted" || kind === "RunCompleted")).toEqual([])
      expect(fiber.pollUnsafe()).toBeUndefined()
      hold.release()
      expect(yield* Fiber.join(fiber)).toBe("done")
      // Returned: the last record is already in, before the completion, with no drain.
      const kinds = yield* kindsOf(store, run)
      const at = (kind: string) => kinds.indexOf(kind)
      expect(at("log:before")).toBeGreaterThanOrEqual(0)
      expect(at("log:before")).toBeLessThan(at("StepCompleted"))
      expect(at("StepCompleted")).toBeLessThan(at("log:after"))
      expect(at("log:after")).toBeLessThan(at("RunCompleted"))
      yield* Effect.provideContext(Logger.drain(run), context)
    })))
  })

  test(`VIP-72: over ${name}, a truncation interrupted while it waits behind a log record never reaches the store`, async () => {
    const hold = barrier()
    const run = await Effect.runPromise(Ordered.executionId({ id: "o2" }))
    await Effect.runPromise(Effect.scoped(Effect.gen(function*() {
      const context = yield* Layer.build(build(hold))
      const store = Context.get(context, Durable.Durable).internals.store
      const fiber = yield* Effect.forkChild(Effect.provideContext(Ordered.execute({ id: "o2" }), context))
      yield* Effect.promise(() => hold.atGate)
      const before = yield* kindsOf(store, run)
      const truncation = yield* Effect.forkChild(store.truncate(run, 0, "someone", 1))
      yield* pause(50)
      yield* Fiber.interrupt(truncation)
      hold.release()
      expect(yield* Fiber.join(fiber)).toBe("done")
      yield* Effect.provideContext(Logger.drain(run), context)
      yield* pause(50)
      expect(hold.calls.truncate).toBe(0)
      const after = yield* kindsOf(store, run)
      expect(after.slice(0, before.length)).toEqual(before)
      expect(after).toContain("RunCompleted")
    })))
  })
}

test("VIP-72: closing the logger layer gives the store back its own writes", async () => {
  const store = Durable.makeMemoryStore()
  const { append, commit, truncate } = store
  await Effect.runPromise(Effect.scoped(Effect.gen(function*() {
    yield* Layer.build(Logger.journal.pipe(Layer.provide(Durable.layerStore(store))))
    expect(store.commit).not.toBe(commit)
  })))
  expect([store.append, store.commit, store.truncate]).toEqual([append, commit, truncate])
})

// A resumed run reads a journal that already holds `LogRecorded` entries.
const Fetch = Durable.task("logger-ordering#Fetch", { payload: { id: Schema.String }, success: Schema.Number })
const Label = Durable.task("logger-ordering#Label", { payload: { count: Schema.Number }, success: Schema.String })
const Triage = Durable.workflow("logger-ordering#Triage", { payload: { id: Schema.String }, success: Schema.String })

test("VIP-72 rule 4: a crashed run resumes over the log records in its journal, serves its finished step and logs again", async () => {
  const effects: Array<string> = []
  const reached = Deferred.makeUnsafe<void>()
  let block = true
  const layer = Logger.journal.pipe(Layer.provideMerge(
    Triage.toLayer(({ id }) =>
      Effect.gen(function*() {
        yield* Effect.logInfo("started")
        const count = yield* Fetch({ id })
        yield* Effect.logInfo("fetched", count)
        const label = yield* Label({ count })
        yield* Effect.logInfo("labeled")
        return label
      })
    ).pipe(
      Layer.provide(Fetch.toLayer(() => Effect.sync(() => (effects.push("fetch"), 3)))),
      Layer.provide(Label.toLayer(({ count }) =>
        Effect.suspend(() => {
          effects.push("label")
          if (!block) return Effect.succeed(`labeled ${count}`)
          block = false
          // A process killed mid-step: the handler never returns.
          return Effect.andThen(Deferred.succeed(reached, undefined), Effect.never)
        })
      )),
      Layer.provideMerge(Test.restartable)
    )
  ))
  const result = await Effect.runPromise(Effect.scoped(Effect.gen(function*() {
    const store = (yield* Effect.service(Durable.Durable)).internals.store
    const first = yield* Effect.forkChild(Triage.execute({ id: "t1" }))
    yield* Deferred.await(reached)
    const run = yield* Triage.executionId({ id: "t1" })
    yield* Logger.drain(run)
    const crashed = yield* kindsOf(store, run)
    yield* Test.crash
    const label = yield* Triage.execute({ id: "t1" })
    yield* Fiber.interrupt(first)
    return { label, crashed, resumed: yield* kindsOf(store, run) }
  })).pipe(Effect.provide(layer)))
  // The journal the resume read held both records, around the finished step.
  expect(result.crashed).toEqual(["RunStarted", "log:started", "StepStarted", "StepCompleted", "log:fetched", "StepStarted"])
  expect(result.label).toBe("labeled 3")
  // Fetch finished before the crash and is served; Label never finished and runs again.
  expect(effects).toEqual(["fetch", "label", "label"])
  // The resumed body logged its records again, after the entries the crash left.
  expect(result.resumed.slice(0, result.crashed.length)).toEqual(result.crashed)
  const after = result.resumed.slice(result.crashed.length)
  expect(after.filter((kind) => kind.startsWith("log:"))).toEqual(["log:started", "log:fetched", "log:labeled"])
  expect(after.filter((kind) => kind === "StepCompleted")).toHaveLength(1)
  expect(after.at(-1)).toBe("RunCompleted")
  expect(after.indexOf("log:labeled")).toBeLessThan(after.indexOf("RunCompleted"))
})
