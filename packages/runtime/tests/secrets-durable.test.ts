import { expect, test } from "bun:test"
import { ConfigProvider, Deferred, Effect, Fiber, Layer, Logger, References, Schema, Stream } from "effect"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import { Durable } from "vibelang-runtime/experimental"
import * as Secrets from "../src/experimental/Secrets.js"

// VIP-68 rule 8: inside a durable run the placeholder scope is the run, so a
// placeholder a step recorded still works when the run resumes in another
// process, and neither the journal nor the logs ever hold the value.

const VALUE = "sk_live_0123456789abcdef"
const KEY = "a-placeholder-key-of-at-least-32-characters"

const bindings: ReadonlyArray<Secrets.Binding> = [{ name: "STRIPE_KEY", hosts: ["api.stripe.com"], methods: ["GET"] }]

// The host: records the authorization it was sent and echoes it back.
const upstream = (seen: Array<string>) =>
  Layer.succeed(HttpClient.HttpClient)(HttpClient.make((request) =>
    Effect.sync(() => {
      const authorization = request.headers["authorization"] ?? ""
      seen.push(authorization)
      return HttpClientResponse.fromWeb(request, new Response(`you sent ${authorization}`))
    })
  ))

const Mint = Durable.task("secrets#Mint", { payload: { id: Schema.String }, success: Schema.String })
const Charge = Durable.task("secrets#Charge", { payload: { key: Schema.String }, success: Schema.String })
const Flow = Durable.workflow("secrets#Flow", { payload: { id: Schema.String }, success: Schema.String })

// Each step opens its own egress, as a step on another host would.
const inEgress = <A, E>(effect: Effect.Effect<A, E, HttpClient.HttpClient | Secrets.Egress>) =>
  Effect.provide(effect, Secrets.egress(bindings))

interface Process {
  readonly seen: Array<string>
  readonly logs: Array<string>
  readonly charge: Effect.Effect<void>
}

const processLayer = (store: Durable.Store, process: Process, key: string = KEY) =>
  Flow.toLayer(({ id }) => Effect.flatMap(Mint({ id }), (key) => Charge({ key }))).pipe(
    Layer.provide(Mint.toLayer(() => inEgress(Secrets.placeholder("STRIPE_KEY")))),
    Layer.provide(Charge.toLayer(({ key }) =>
      inEgress(Effect.gen(function*() {
        yield* process.charge
        const http = yield* HttpClient.HttpClient
        const response = yield* http.get("https://api.stripe.com/v1/charges", { headers: { authorization: `Bearer ${key}` } })
        return yield* response.text
      })).pipe(Effect.orDie)
    )),
    Layer.provide(Layer.mergeAll(upstream(process.seen), Secrets.fixtures({ STRIPE_KEY: VALUE }))),
    Layer.provideMerge(Durable.layerStore(store)),
    Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ SECRETS_PLACEHOLDER_KEY: key }))),
    Layer.provide(Logger.layer([Logger.make((options) =>
      void process.logs.push(JSON.stringify([options.message, options.fiber.getRef(References.CurrentLogAnnotations)]))
    )]))
  )

const journalText = (store: Durable.Store) =>
  Effect.runPromise(Effect.gen(function*() {
    const runs = Array.from(yield* Stream.runCollect(Durable.runs()))
    const entries = []
    for (const row of runs) entries.push(...Array.from(yield* Stream.runCollect(Durable.history(row.run))))
    return JSON.stringify({ runs, entries })
  }).pipe(Effect.provide(Durable.layerStore(store))))

test("VIP-68 rule 8: a step's recorded placeholder still works when the durable run resumes, and no value is journaled or logged", async () => {
  const store = Durable.makeMemoryStore()
  const died = Deferred.makeUnsafe<void>()
  const first: Process = { seen: [], logs: [], charge: Effect.andThen(Deferred.succeed(died, undefined), Effect.never) }
  // The first process records the placeholder, then dies inside the charge.
  const fiber = Effect.runFork(Flow.execute({ id: "c1" }).pipe(Effect.provide(processLayer(store, first))))
  await Effect.runPromise(Deferred.await(died))
  await Effect.runPromise(Fiber.interrupt(fiber))
  expect(first.seen).toEqual([])

  // A second process resumes: the recorded step is served, and its placeholder is still good.
  const second: Process = { seen: [], logs: [], charge: Effect.void }
  const body = await Effect.runPromise(Flow.execute({ id: "c1" }).pipe(Effect.provide(processLayer(store, second))))
  expect(second.seen).toEqual([`Bearer ${VALUE}`])
  expect(body.startsWith(`you sent Bearer ${Secrets.prefix}`)).toBe(true)
  expect(body).not.toContain(VALUE)

  const journal = await journalText(store)
  expect(journal).toContain("secrets#Mint")
  expect(journal).toContain(body.slice("you sent Bearer ".length))
  expect(journal).not.toContain(VALUE)
  expect(second.logs.some((line) => line.includes("STRIPE_KEY"))).toBe(true)
  for (const line of [...first.logs, ...second.logs]) expect(line).not.toContain(VALUE)
})

test("VIP-68 rule 8: two durable runs derive different placeholders for one name", async () => {
  const store = Durable.makeMemoryStore()
  const keys: Array<string> = []
  const process: Process = { seen: [], logs: [], charge: Effect.void }
  for (const id of ["r1", "r2"]) {
    const body = await Effect.runPromise(Flow.execute({ id }).pipe(Effect.provide(processLayer(store, process))))
    keys.push(body.slice("you sent Bearer ".length))
  }
  expect(keys[0]).not.toBe(keys[1])
  expect(keys.every(Secrets.isPlaceholder)).toBe(true)
})

test("VIP-68 rule 8: a run resumed on a host with another placeholder key cannot use the recorded placeholder", async () => {
  const store = Durable.makeMemoryStore()
  const died = Deferred.makeUnsafe<void>()
  const first: Process = { seen: [], logs: [], charge: Effect.andThen(Deferred.succeed(died, undefined), Effect.never) }
  const fiber = Effect.runFork(Flow.execute({ id: "k1" }).pipe(Effect.provide(processLayer(store, first))))
  await Effect.runPromise(Deferred.await(died))
  await Effect.runPromise(Fiber.interrupt(fiber))
  // The second host holds a key of its own, as a host without
  // SECRETS_PLACEHOLDER_KEY does: it makes one for its process.
  const second: Process = { seen: [], logs: [], charge: Effect.void }
  const other = "another-placeholder-key-of-at-least-32-characters"
  const exit = await Effect.runPromiseExit(Flow.execute({ id: "k1" }).pipe(Effect.provide(processLayer(store, second, other))))
  expect(exit._tag).toBe("Failure")
  expect(String(exit)).toContain("unknown_placeholder")
  expect(second.seen).toEqual([])
  expect(String(exit)).not.toContain(VALUE)
})
