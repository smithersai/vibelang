import { expect, test } from "bun:test"
import { Effect, Exit, Layer, Metric, Option, Redacted, Stream } from "effect"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as Secrets from "../src/experimental/Secrets.js"

// VIP-68: the limits, predicates, errors, vault and metric `Experimental.Secrets`
// exports, each pinned to what the egress does with it.

const VALUE = "sk_live_0123456789abcdef"
const bindings: ReadonlyArray<Secrets.Binding> = [{ name: "STRIPE_KEY", hosts: ["api.stripe.com"] }]

const upstream = (answer: () => Response = () => new Response("ok")) => {
  const seen: Array<Record<string, string>> = []
  const client = HttpClient.make((request) =>
    Effect.sync(() => {
      seen.push({ ...request.headers })
      return HttpClientResponse.fromWeb(request, answer())
    })
  )
  return { seen, layer: Layer.succeed(HttpClient.HttpClient)(client) }
}

const through = <A, E>(
  effect: Effect.Effect<A, E, HttpClient.HttpClient | Secrets.Egress>,
  options: { readonly vault?: Layer.Layer<never>; readonly answer?: () => Response; readonly bindings?: ReadonlyArray<Secrets.Binding> } = {}
) => {
  const host = upstream(options.answer)
  const layer = Secrets.egress(options.bindings ?? bindings).pipe(
    Layer.provide(Layer.mergeAll(host.layer, options.vault ?? Secrets.fixtures({ STRIPE_KEY: VALUE })))
  )
  return Effect.runPromiseExit(Effect.provide(effect, layer)).then((exit) => ({ exit, seen: host.seen }))
}

const failure = (exit: Exit.Exit<unknown, unknown>) => {
  if (Exit.isSuccess(exit)) return undefined
  const reason = exit.cause.reasons.find((r) => r._tag === "Fail") as { readonly error: unknown } | undefined
  return reason === undefined ? undefined : Option.getOrUndefined(Secrets.refusal(reason.error))
}

const send = (authorization: (key: string) => string, headers: Record<string, string> = {}) =>
  Effect.gen(function*() {
    const key = yield* Secrets.placeholder("STRIPE_KEY")
    const http = yield* HttpClient.HttpClient
    return (yield* http.get("https://api.stripe.com/x", { headers: { ...headers, authorization: authorization(key) } })).status
  })

const fake = (index: number) => `${Secrets.prefix}${index.toString(16).padStart(64, "0")}`

test("VIP-68: maximumPlaceholders is the most distinct placeholders one request carries", async () => {
  const at = await through(send(() => Array.from({ length: Secrets.maximumPlaceholders }, (_, i) => fake(i)).join(" ")))
  expect(failure(at.exit)?.code).toBe("unknown_placeholder")
  const over = await through(send(() => Array.from({ length: Secrets.maximumPlaceholders + 1 }, (_, i) => fake(i)).join(" ")))
  expect(failure(over.exit)?.code).toBe("too_many_placeholders")
  expect(failure(over.exit)).toBeInstanceOf(Secrets.Refused)
  expect(Secrets.refusals.too_many_placeholders).toBeGreaterThanOrEqual(400)
})

test("VIP-68: maximumHeaderBytes bounds a request's headers after substitution", async () => {
  // The padding fits with the placeholder and overflows once the longer value replaces it.
  const room = (key: string) => Secrets.maximumHeaderBytes - `authorization: Bearer ${key}`.length - "x-pad: ".length
  const fits = await through(Effect.flatMap(Secrets.placeholder("STRIPE_KEY"), (key) =>
    send((k) => `Bearer ${k}`, { "x-pad": "x".repeat(room(key) - 4 * 1024) })))
  expect(Exit.isSuccess(fits.exit) || String(fits.exit)).toBe(true)
  const over = await through(send((k) => `Bearer ${k}`, { "x-pad": "x".repeat(Secrets.maximumHeaderBytes) }))
  expect(failure(over.exit)?.code).toBe("headers_too_large")
  expect(over.seen).toHaveLength(0)
})

test("VIP-68: valueBytes bounds a stored value; one outside it is never sent", async () => {
  const short = "v".repeat(Secrets.valueBytes.minimum - 1)
  const low = await through(send((k) => `Bearer ${k}`), { vault: Secrets.fixtures({ STRIPE_KEY: short }) })
  expect(failure(low.exit)).toBeInstanceOf(Secrets.Unavailable)
  expect(failure(low.exit)?.code).toBe("value")
  const long = "v".repeat(Secrets.valueBytes.maximum + 1)
  const high = await through(send((k) => `Bearer ${k}`), { vault: Secrets.fixtures({ STRIPE_KEY: long }) })
  expect(failure(high.exit)?.code).toBe("value")
  const least = "v".repeat(Secrets.valueBytes.minimum)
  const ok = await through(send((k) => `Bearer ${k}`), { vault: Secrets.fixtures({ STRIPE_KEY: least }) })
  expect(Exit.isSuccess(ok.exit) || String(ok.exit)).toBe(true)
  expect(ok.seen[0]!.authorization).toBe(`Bearer ${least}`)
})

test("VIP-68: isHost and methods are what a binding accepts", async () => {
  expect(["api.stripe.com", "a.b.example.org"].map(Secrets.isHost)).toEqual([true, true])
  expect(["localhost", "*.stripe.com", "10.0.0.1", "API.stripe.com", "api.stripe.com:443"].map(Secrets.isHost)).toEqual([false, false, false, false, false])
  expect(Secrets.methods).not.toContain("TRACE")
  for (const method of Secrets.methods) {
    const { exit } = await through(Secrets.placeholder("STRIPE_KEY"), { bindings: [{ name: "STRIPE_KEY", hosts: ["api.stripe.com"], methods: [method] }] })
    expect([method, Exit.isSuccess(exit)]).toEqual([method, true])
  }
})

test("VIP-68: a Vault reveals each value; one that cannot fails the request closed with SecretUnavailable", async () => {
  const revealed: Array<string> = []
  const vault = Layer.succeed(Secrets.Vault)({
    reveal: (name) =>
      name === "STRIPE_KEY"
        ? Effect.sync(() => (revealed.push(name), Redacted.make(VALUE)))
        : Effect.fail(new Secrets.SecretUnavailable({ name }))
  })
  const ok = await through(send((k) => `Bearer ${k}`), { vault })
  expect(Exit.isSuccess(ok.exit) || String(ok.exit)).toBe(true)
  expect(revealed).toContain("STRIPE_KEY")
  expect(ok.seen[0]!.authorization).toBe(`Bearer ${VALUE}`)
  const none = Layer.succeed(Secrets.Vault)({ reveal: (name) => Effect.fail(new Secrets.SecretUnavailable({ name })) })
  const closed = await through(send((k) => `Bearer ${k}`), { vault: none })
  expect(failure(closed.exit)).toBeInstanceOf(Secrets.Unavailable)
  expect(failure(closed.exit)?.code).toBe("secret")
  expect(closed.seen).toHaveLength(0)
})

test("VIP-68: an answer whose body breaks off fails with Broken, and requests counts each outcome", async () => {
  const cut = () =>
    new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("partial"))
        controller.error(new Error(`cut after ${VALUE}`))
      }
    }))
  const { exit } = await through(Effect.gen(function*() {
    const forwarded = Metric.withAttributes(Secrets.requests, { outcome: "forwarded" })
    const before = (yield* Metric.value(forwarded)).count
    const egress = yield* Secrets.Egress
    const key = yield* egress.placeholder("STRIPE_KEY")
    const answer = yield* egress.execute(
      HttpClientRequest.get("https://api.stripe.com/x").pipe(HttpClientRequest.setHeader("authorization", `Bearer ${key}`))
    )
    const body = yield* Effect.flip(Stream.runCollect(answer.body))
    const after = (yield* Metric.value(forwarded)).count
    return { body, counted: after - before }
  }), { answer: cut })
  expect(Exit.isSuccess(exit) || String(exit)).toBe(true)
  if (Exit.isSuccess(exit)) {
    expect(exit.value.body).toBeInstanceOf(Secrets.Broken)
    expect(JSON.stringify(exit.value.body)).not.toContain(VALUE)
    expect(exit.value.counted).toBe(1)
  }
})
