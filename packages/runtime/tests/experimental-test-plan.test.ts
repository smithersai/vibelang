import { expect, test } from "bun:test"
import { Cause, Context, Effect, Exit, Layer, Schema } from "effect"
import { Durable, Test } from "vibelang-runtime/experimental"

// VIP-71: `Test.plan(W, ...args)` asserts a plan's nodes, edges and keys
// before anything runs, and `Test.poisoned` proves a body reads no service.

let ran = 0
const Fetch = Durable.task("tplan#Fetch", { payload: { repo: Schema.String }, success: Schema.Number })
const Label = Durable.task("tplan#Label", { payload: { count: Schema.Number }, success: Schema.String })
const Notify = Durable.task("tplan#Notify", { payload: { label: Schema.String } })
const Triage = Durable.workflow("tplan#Triage", {
  payload: { repo: Schema.String },
  success: Schema.String,
  plan: ({ repo }) => ({
    nodes: [
      { key: "fetch", task: "tplan#Fetch", repo },
      { key: "label", task: "tplan#Label", after: ["fetch"] },
      { key: "notify", task: "tplan#Notify", after: ["fetch", "label"] }
    ]
  })
})
// Built so that running anything would count.
Triage.toLayer(({ repo }) => Effect.sync(() => ++ran).pipe(Effect.andThen(Fetch({ repo })), Effect.as("x")))
void Label
void Notify

const failure = (exit: Exit.Exit<unknown, unknown>) => (Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined)

test("VIP-71: Test.plan exposes a plan's keys and edges and asserts them, running nothing", async () => {
  const plan = await Effect.runPromise(Test.plan(Triage, { repo: "smithersai/vibelang" }))
  expect(plan.keys).toEqual(["fetch", "label", "notify"])
  expect(plan.edges).toEqual([["fetch", "label"], ["fetch", "notify"], ["label", "notify"]])
  expect(typeof plan.digest).toBe("string")
  await Effect.runPromise(Effect.all([
    plan.hasKeys(["fetch", "label", "notify"]),
    plan.hasNode("fetch", { task: "tplan#Fetch", repo: "smithersai/vibelang" }),
    plan.hasEdge("label", "notify"),
    plan.hasEdges([["fetch", "label"], ["fetch", "notify"], ["label", "notify"]])
  ]))
  expect(ran).toBe(0)
})

test("VIP-71: Test.plan fails with PlanMismatch naming what differs", async () => {
  const plan = await Effect.runPromise(Test.plan(Triage, { repo: "r" }))
  const cases = [
    plan.hasKeys(["fetch", "label"]),
    plan.hasNode("deploy"),
    plan.hasNode("fetch", { repo: "other" }),
    plan.hasEdge("notify", "fetch"),
    plan.hasEdges([["fetch", "label"]])
  ]
  for (const assertion of cases) {
    const exit = await Effect.runPromiseExit(assertion)
    expect(failure(exit)).toBeInstanceOf(Test.PlanMismatch)
  }
  const missing = await Effect.runPromiseExit(Effect.flatMap(Test.plan(Triage, { repo: "r" }), (p) => p.hasNode("deploy")))
  expect((failure(missing) as Test.PlanMismatch).message).toContain("deploy")
})

test("VIP-71: a workflow with no plan has none to assert", async () => {
  const Bare = Durable.workflow("tplan#Bare", { payload: { n: Schema.Number } })
  const exit = await Effect.runPromiseExit(Test.plan(Bare, { n: 1 }))
  expect(failure(exit)).toBeInstanceOf(Test.PlanMismatch)
})

class Clock extends Context.Service<Clock, { readonly now: Effect.Effect<number> }>()("tplan/Clock") {}

test("VIP-71: Test.poisoned fails any service read, even one provided outside it", async () => {
  const provided = Layer.succeed(Clock)({ now: Effect.succeed(1) })
  const impure = Effect.flatMap(Effect.service(Clock), (clock) => clock.now)
  const exit = await Effect.runPromiseExit(Test.poisoned(impure).pipe(Effect.provide(provided)))
  expect(Exit.isFailure(exit)).toBe(true)
  expect(failure(exit)).toBeInstanceOf(Test.ServiceRead)
  expect((failure(exit) as Test.ServiceRead).message).toContain("tplan/Clock")
  // Outside the poison the same program reads its service.
  expect(await Effect.runPromise(impure.pipe(Effect.provide(provided)))).toBe(1)
})

test("VIP-71: a pure plan passes under Test.poisoned", async () => {
  const plan = await Effect.runPromise(Test.poisoned(Test.plan(Triage, { repo: "r" })))
  expect(plan.keys).toEqual(["fetch", "label", "notify"])
})

test("VIP-71: hasEdges tells apart edges whose keys hold the arrow", async () => {
  const Arrows = Durable.workflow("tplan#Arrows", {
    payload: { n: Schema.Number },
    plan: () => ({ nodes: [{ key: "a->b" }, { key: "c", after: ["a->b"] }] })
  })
  const plan = await Effect.runPromise(Test.plan(Arrows, { n: 1 }))
  expect(Exit.isSuccess(await Effect.runPromiseExit(plan.hasEdges([["a->b", "c"]])))).toBe(true)
  const exit = await Effect.runPromiseExit(plan.hasEdges([["a", "b->c"]]))
  expect(failure(exit)).toBeInstanceOf(Test.PlanMismatch)
})

test("VIP-71: under Test.poisoned an optional service read sees nothing, even a service provided around it", async () => {
  // Effect's Context cannot tell an optional service from a reference with a
  // default, so an optional read does not fail; it finds no service, as if
  // none were provided. The body cannot observe what the caller provided.
  const provided = Layer.succeed(Clock)({ now: Effect.succeed(1) })
  const optional = Effect.map(Effect.serviceOption(Clock), (clock) => clock._tag)
  expect(await Effect.runPromise(optional.pipe(Effect.provide(provided)))).toBe("Some")
  expect(await Effect.runPromise(Test.poisoned(optional).pipe(Effect.provide(provided)))).toBe("None")
})
