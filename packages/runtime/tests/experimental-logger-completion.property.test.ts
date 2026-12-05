import { test } from "bun:test"
import { strict as assert } from "node:assert"
import fc from "fast-check"
import { Context, Effect, Exit, Fiber, Layer, Logger as EffectLogger, Schema } from "effect"
import { Durable } from "vibelang-runtime/experimental"
import * as Logger from "../src/experimental/Logger.js"
import { checkProperty } from "../../../scripts/testing/property.mjs"

// VIP-72: under `Logger.journal`, over any store the engine was built on,
// a run's completion is never in the journal before the records logged
// ahead of it, nor a step's before the records the step logged, and a
// journal write that was interrupted is not there. Over a store whose
// writes `Logger.journal` could order (one it can change in place, or a
// `Logger.journalStore`), a step's completion follows every earlier record.

const wrappers = ["plain", "frozen", "proxy", "sealedProxy", "deafProxy", "instance", "frozenInstance"] as const
type Wrapper = typeof wrappers[number]
type Op =
  | { readonly op: "log" }
  | { readonly op: "step"; readonly logs: number }
  // An outside journal write, interrupted `after` turns of the event loop later.
  | { readonly op: "probe"; readonly after: number }
interface Scenario {
  readonly wrapper: Wrapper
  readonly journalStore: boolean
  readonly ops: ReadonlyArray<Op>
  /** How long each log append takes, in timer turns; reused in a cycle. */
  readonly delays: ReadonlyArray<number>
}

const scenario: fc.Arbitrary<Scenario> = fc.record({
  wrapper: fc.constantFrom(...wrappers),
  journalStore: fc.boolean(),
  ops: fc.array(
    fc.oneof(
      fc.constant({ op: "log" as const }),
      fc.record({ op: fc.constant("step" as const), logs: fc.integer({ min: 0, max: 2 }) }),
      fc.record({ op: fc.constant("probe" as const), after: fc.integer({ min: 0, max: 3 }) })
    ),
    { minLength: 1, maxLength: 7 }
  ),
  delays: fc.array(fc.integer({ min: 0, max: 3 }), { minLength: 1, maxLength: 4 })
})

const turn = () => new Promise<void>((resolve) => setTimeout(resolve, 0))
const turns = async (count: number) => {
  for (let i = 0; i < count; i++) await turn()
}
const isLog = (events: ReadonlyArray<{ readonly eventType: string }>) => events.some((event) => event.eventType === Logger.eventType)

// A memory store whose log appends are slow, which notes what a reader
// would have found each time a completion was written.
const observed = (delays: ReadonlyArray<number>, ordered: boolean) => {
  const inner = Durable.makeMemoryStore()
  const state = { emitted: 0, durable: 0, appends: 0, stepLogs: 0, early: [] as Array<string> }
  const check = (events: ReadonlyArray<{ readonly eventType: string }>) => {
    for (const event of events) {
      // Records are appended in order, so a step's own being in means every earlier one is.
      const bound = event.eventType === "RunCompleted" || (event.eventType === "StepCompleted" && (ordered || state.stepLogs > 0))
      if (bound && state.durable < state.emitted) {
        state.early.push(`${event.eventType} written with ${state.durable} of ${state.emitted} records in the journal`)
      }
    }
  }
  const store: Durable.Store = {
    ...inner,
    append: (run, events, at) => {
      if (!isLog(events)) return inner.append(run, events, at)
      const wait = delays[state.appends++ % delays.length]!
      return Effect.promise(() => turns(wait)).pipe(
        Effect.andThen(inner.append(run, events, at)),
        Effect.tap(() => Effect.sync(() => void state.durable++))
      )
    },
    commit: (run, commit, at) => Effect.suspend(() => (check(commit.events), inner.commit(run, commit, at)))
  }
  return { store, state }
}

// A store whose operations live on its prototype and read a private field.
class InstanceStore {
  readonly #inner: Durable.Store
  constructor(inner: Durable.Store) {
    this.#inner = inner
  }
  open(...args: Parameters<Durable.Store["open"]>) { return this.#inner.open(...args) }
  claim(...args: Parameters<Durable.Store["claim"]>) { return this.#inner.claim(...args) }
  commit(...args: Parameters<Durable.Store["commit"]>) { return this.#inner.commit(...args) }
  append(...args: Parameters<Durable.Store["append"]>) { return this.#inner.append(...args) }
  get(...args: Parameters<Durable.Store["get"]>) { return this.#inner.get(...args) }
  list(...args: Parameters<Durable.Store["list"]>) { return this.#inner.list(...args) }
  entries(...args: Parameters<Durable.Store["entries"]>) { return this.#inner.entries(...args) }
  fork(...args: Parameters<Durable.Store["fork"]>) { return this.#inner.fork(...args) }
  truncate(...args: Parameters<Durable.Store["truncate"]>) { return this.#inner.truncate(...args) }
  cacheGet(...args: Parameters<Durable.Store["cacheGet"]>) { return this.#inner.cacheGet(...args) }
  cachePut(...args: Parameters<Durable.Store["cachePut"]>) { return this.#inner.cachePut(...args) }
  sweep(...args: Parameters<Durable.Store["sweep"]>) { return this.#inner.sweep(...args) }
}

const wrap = (store: Durable.Store, wrapper: Wrapper): Durable.Store => {
  switch (wrapper) {
    case "plain":
      return store
    case "frozen":
      return Object.freeze(store)
    case "proxy":
      return new Proxy(store, {})
    // Refuses every change, loudly.
    case "sealedProxy":
      return new Proxy(store, { set: () => false, defineProperty: () => false, deleteProperty: () => false })
    // Accepts every change and keeps none.
    case "deafProxy":
      return new Proxy(store, { set: () => true, defineProperty: () => true, deleteProperty: () => true })
    case "instance":
      return new InstanceStore(store)
    case "frozenInstance":
      return Object.freeze(new InstanceStore(store))
  }
}

const Step = Durable.task("logger-completion#Step", { payload: { at: Schema.Number, logs: Schema.Number }, success: Schema.Number })
const Flow = Durable.workflow("logger-completion#Flow", { payload: { id: Schema.String }, success: Schema.String })

let runs = 0
const check = async (input: Scenario) => {
  const ordered = input.journalStore || input.wrapper === "plain" || input.wrapper === "proxy" || input.wrapper === "instance"
  const { store: base, state } = observed(input.delays, ordered)
  const wrapped = wrap(base, input.wrapper)
  const store = input.journalStore ? Logger.journalStore(wrapped) : wrapped
  const log = (text: string) => Effect.suspend(() => (state.emitted++, Effect.logInfo(text)))
  const probes: Array<Promise<{ readonly at: number; readonly landed: boolean }>> = []
  const id = `r${++runs}`
  const probe = (run: string, at: number, after: number) => {
    // Through the store the engine holds, as the engine's own writes go.
    const fiber = Effect.runFork(store.append(run, [{ eventType: "Probe", payload: { at } }], 1))
    probes.push(turns(after).then(() => Effect.runPromise(Fiber.interrupt(fiber))).then(() =>
      Effect.runPromise(Fiber.await(fiber))).then((exit) => ({ at, landed: Exit.isSuccess(exit) })))
  }
  // No console output: the journal's logger is the only one.
  const layer = Logger.journal.pipe(Layer.provide(EffectLogger.layer([])), Layer.provideMerge(
    Flow.toLayer(() =>
      Effect.gen(function*() {
        const run = yield* Flow.executionId({ id })
        for (const [at, op] of input.ops.entries()) {
          if (op.op === "log") yield* log(`body ${at}`)
          else if (op.op === "step") yield* Step({ at, logs: op.logs })
          else probe(run, at, op.after)
        }
        return "done"
      })
    ).pipe(
      Layer.provide(Step.toLayer(({ at, logs }) =>
        Effect.gen(function*() {
          state.stepLogs = logs
          for (let i = 0; i < logs; i++) yield* log(`step ${at}.${i}`)
          return at
        })
      )),
      Layer.provideMerge(Durable.layerStore(store))
    )
  ))
  // The logger layer outlives the run, as a long-lived host's does.
  await Effect.runPromise(Effect.scoped(Effect.gen(function*() {
    const context = yield* Layer.build(layer)
    const engine = Context.get(context, Durable.Durable).internals.store
    const run = yield* Flow.executionId({ id })
    assert.equal(yield* Effect.provideContext(Flow.execute({ id }), context), "done")
    // Returned: the completion is in, and so is every record, with no drain.
    const finished = yield* engine.entries(run)
    assert.equal(finished.filter((entry) => entry.eventType === Logger.eventType).length, state.emitted, "records at return")
    assert.deepEqual(state.early, [])
    const settled = yield* Effect.promise(() => Promise.all(probes))
    yield* Effect.provideContext(Logger.drain(run), context)
    const landed = (yield* engine.entries(run))
      .filter((entry) => entry.eventType === "Probe")
      .map((entry) => (entry.payload as { readonly at: number }).at)
    // An interrupted write is not in the journal; one that finished is.
    assert.deepEqual(landed.sort(), settled.filter((probe) => probe.landed).map((probe) => probe.at).sort())
  })))
}

test("VIP-72: over any store, completion follows the last record and an interrupted journal write changes nothing", async () => {
  await checkProperty(fc, {
    name: "logger-completion-order",
    rule: "std-observe: a run's journal holds its records before the completion logged after them, whatever store the engine was built over",
    command: "bun test tests/experimental-logger-completion.property.test.ts",
    arbitrary: scenario,
    numRuns: 500,
    env: { ...process.env, FC_SEED: process.env.FC_SEED ?? "20261201" },
    check
  })
}, 300_000)
