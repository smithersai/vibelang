import { expect, test } from "bun:test"
import { ConfigProvider, Effect, Exit, Layer, Schema } from "effect"
import { LanguageModel } from "effect/ai"
import { FetchHttpClient } from "effect/http"
import { Workflow } from "effect/workflow"
import { Durable, Model } from "vibelang-runtime/experimental"

// VIP-62 rule 8: retries do not multiply. The model client retries a
// transport fault within a bound. Inside a task that declares a `retryPolicy`
// the client's own retry is off: the provider is asked once per task attempt.

const keyed = ConfigProvider.layer(ConfigProvider.fromEnv({ env: { ANTHROPIC_API_KEY: "sk-ant-test" } }))

// A provider whose first `faults` requests fail in transport.
const flaky = (faults: number) => {
  const state = { asked: 0 }
  const fetch = (async () => {
    if (state.asked++ < faults) throw new TypeError("connection reset")
    return new Response(JSON.stringify({
      id: "msg", type: "message", role: "assistant", model: "claude-sonnet-5-5",
      content: [{ type: "text", text: "answered" }],
      stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 }
    }), { headers: { "content-type": "application/json" } })
  }) as unknown as typeof globalThis.fetch
  return { state, fetch }
}

const ask = (fetch: typeof globalThis.fetch) =>
  Effect.runPromiseExit(LanguageModel.generateText({ prompt: "hi" }).pipe(
    Effect.map((answer) => answer.text),
    Effect.provide(Model.use("anthropic:claude-sonnet-5-5")),
    Effect.provideService(FetchHttpClient.Fetch, fetch),
    Effect.provide(keyed),
    Effect.timeout("20 seconds")
  ))

test("outside a task the client retries a transport fault, and the call recovers on the second request", async () => {
  const { state, fetch } = flaky(1)
  expect(await ask(fetch)).toEqual(Exit.succeed("answered"))
  expect(state.asked).toBe(2)
})

test("the client's retry is bounded: a provider that never answers is asked three times, then the call fails", async () => {
  const { state, fetch } = flaky(10)
  const exit = await ask(fetch)
  expect(Exit.isFailure(exit)).toBe(true)
  expect(state.asked).toBe(3)
})

test("a response is not a transport fault: a refused request is asked once", async () => {
  const state = { asked: 0 }
  const fetch = (async () => {
    state.asked++
    return new Response(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "bad request" } }), {
      status: 400,
      headers: { "content-type": "application/json" }
    })
  }) as unknown as typeof globalThis.fetch
  expect(Exit.isFailure(await ask(fetch))).toBe(true)
  expect(state.asked).toBe(1)
})

const Ask = (name: string, maxAttempts: number | undefined) =>
  Durable.task(name, {
    payload: { id: Schema.String },
    success: Schema.String,
    error: Schema.String,
    ...(maxAttempts === undefined ? {} : { retryPolicy: { initialMs: 1, factor: 1, maxMs: 1, maxAttempts } })
  })

const attempt = (name: string, maxAttempts: number | undefined, faults: number) => {
  const task = Ask(`test#Ask${name}`, maxAttempts)
  const Flow = Workflow.make(`test#RetryFlow${name}`, {
    payload: { id: Schema.String },
    success: Schema.String,
    error: Schema.String,
    idempotencyKey: ({ id }) => id
  })
  const { state, fetch } = flaky(faults)
  const layer = Flow.toLayer(({ id }) => task({ id })).pipe(
    Layer.provide(task.toLayer(() => LanguageModel.generateText({ prompt: "hi" }).pipe(Effect.map((answer) => answer.text), Effect.mapError((error) => error.reason._tag)))),
    Layer.provide(Model.use("anthropic:claude-sonnet-5-5")),
    Layer.provideMerge(Durable.layerStore(Durable.makeMemoryStore()))
  )
  return Effect.runPromiseExit(Flow.execute({ id: "run" }).pipe(
    Effect.provide(layer),
    Effect.provideService(FetchHttpClient.Fetch, fetch),
    Effect.provide(keyed),
    Effect.timeout("20 seconds")
  )).then((exit) => ({ exit, asked: state.asked }))
}

test("inside a task with a retryPolicy the provider is asked once per task attempt, and the retry that succeeds answers", async () => {
  const recovered = await attempt("Recovers", 3, 2)
  expect(recovered.exit).toEqual(Exit.succeed("answered"))
  // Two faults, then the answer: three task attempts, three requests.
  expect(recovered.asked).toBe(3)
})

test("a task whose attempts are spent fails after exactly maxAttempts requests", async () => {
  const spent = await attempt("Spent", 3, 10)
  expect(Exit.isFailure(spent.exit)).toBe(true)
  expect(spent.asked).toBe(3)
})

test("a task with a retryPolicy of one attempt asks once: the client's retry is off from the first attempt", async () => {
  const single = await attempt("Single", 1, 1)
  expect(Exit.isFailure(single.exit)).toBe(true)
  expect(single.asked).toBe(1)
})

test("a task that declares no retryPolicy keeps the client's retry", async () => {
  const plain = await attempt("Plain", undefined, 1)
  expect(plain.exit).toEqual(Exit.succeed("answered"))
  expect(plain.asked).toBe(2)
})
