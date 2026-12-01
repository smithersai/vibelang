import { expect, test } from "bun:test"
import { Cause, ConfigProvider, Effect, Exit, Layer, Schema, Stream } from "effect"
import { AiError, Decision, DecisionModel, EmbeddingModel, LanguageModel } from "effect/ai"
import { FetchHttpClient } from "effect/http"
import { Capability, Model } from "vibelang-runtime/experimental"

// VIP-62 rule 12: the permission is `model:call`. A model request asks the
// permission kernel for `model:call:<modelId>` before anything is sent, so a
// policy or a task's ceiling that does not grant it stops the request, and
// the provider never hears of it.

const provider = (reply: () => Response) => {
  const sent: Array<string> = []
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push(new Request(input, init).url)
    return reply()
  }) as typeof globalThis.fetch
  return { sent, fetch }
}

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } })

const message = () =>
  json({
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: "claude-sonnet-5-5",
    content: [{ type: "text", text: "Hello" }],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 1 }
  })

const keys = ConfigProvider.layer(ConfigProvider.fromEnv({
  env: { ANTHROPIC_API_KEY: "sk-ant-test", OPENAI_API_KEY: "sk-openai", AI_GATEWAY_API_KEY: "vck-test" }
}))

const run = <A, E, R>(effect: Effect.Effect<A, E, R>, layer: Layer.Layer<R, unknown>, fetch: typeof globalThis.fetch, policy?: Layer.Layer<never>) =>
  Effect.runPromiseExit(
    (policy === undefined ? effect : Effect.provide(effect, policy)).pipe(
      Effect.provide(layer),
      Effect.provideService(FetchHttpClient.Fetch, fetch),
      Effect.provide(keys)
    ) as Effect.Effect<A, E>
  )

const denied = (exit: Exit.Exit<unknown, unknown>) => {
  if (Exit.isSuccess(exit)) throw new Error("expected a failure, got " + JSON.stringify(exit.value))
  const failed = Cause.findErrorOption(exit.cause)
  if (failed._tag === "None") throw new Error("expected a typed failure: " + String(exit.cause))
  const error = failed.value
  if (!AiError.isAiError(error)) throw new Error("expected an AiError: " + String(error))
  const reason = error.reason
  if (reason._tag !== "AuthenticationError") throw new Error("expected an AuthenticationError, got " + reason._tag)
  return { _tag: error._tag, reason }
}

const sonnet = Model.use("anthropic:claude-sonnet-5-5")
const deny = Capability.grantStore({ allow: ["fs:read:**"], deny: ["model:call:*"], attended: false })
const allowSonnet = Capability.grantStore({ allow: ["model:call:claude-sonnet-*"], attended: false })
const allowOther = Capability.grantStore({ allow: ["model:call:gpt-*"], attended: false })

test("a model call asks for model:call:<modelId>: a policy that grants it lets the request through", async () => {
  const { sent, fetch } = provider(message)
  const exit = await run(LanguageModel.generateText({ prompt: "hi" }), sonnet, fetch, allowSonnet)
  expect(Exit.isSuccess(exit) && exit.value.text).toBe("Hello")
  expect(sent).toHaveLength(1)
})

test("a policy that does not grant the model fails the call with AiError before any request", async () => {
  for (const policy of [deny, allowOther]) {
    const { sent, fetch } = provider(message)
    const error = denied(await run(LanguageModel.generateText({ prompt: "hi" }), sonnet, fetch, policy))
    expect(error._tag).toBe("AiError")
    expect(error.reason).toMatchObject({ _tag: "AuthenticationError", kind: "InsufficientPermissions" })
    expect(error.reason.description).toContain("model:call:claude-sonnet-5-5")
    expect(sent).toHaveLength(0)
  }
})

test("generateObject and streamText ask too, and a denial never falls back to the next seat", async () => {
  const { sent, fetch } = provider(message)
  const stream = denied(await run(Stream.runCollect(LanguageModel.streamText({ prompt: "hi" })), sonnet, fetch, deny))
  expect(stream.reason).toMatchObject({ _tag: "AuthenticationError", kind: "InsufficientPermissions" })
  expect(sent).toHaveLength(0)
  const Verdict = Schema.Struct({ approved: Schema.Boolean })
  const object = denied(await run(LanguageModel.generateObject({ prompt: "hi", schema: Verdict }), sonnet, fetch, deny))
  expect(object.reason).toMatchObject({ _tag: "AuthenticationError", kind: "InsufficientPermissions" })
  expect(object.reason.description).toContain("model:call:claude-sonnet-5-5")
  expect(sent).toHaveLength(0)
  // The list's second seat is granted, and is still not asked: a refused
  // permission is the program's to see, like a refused key.
  const ordered = Model.use(["anthropic:claude-sonnet-5-5", "openai:gpt-6.1-sol"])
  const fallback = denied(await run(LanguageModel.generateText({ prompt: "hi" }), ordered, fetch, allowOther))
  expect(fallback.reason.description).toContain("model:call:claude-sonnet-5-5")
  expect(sent).toHaveLength(0)
})

test("a ceiling narrows a model call the same way: attenuate without model:call stops it", async () => {
  const { sent, fetch } = provider(message)
  const call = LanguageModel.generateText({ prompt: "hi" })
  const narrowed = denied(await run(Capability.attenuate(["fs:read:**"])(call), sonnet, fetch))
  expect(narrowed.reason.kind).toBe("InsufficientPermissions")
  expect(sent).toHaveLength(0)
  const granted = await run(Capability.attenuate(["model:call:claude-sonnet-5-5"])(call), sonnet, fetch)
  expect(Exit.isSuccess(granted)).toBe(true)
  expect(sent).toHaveLength(1)
})

test("with no policy and no ceiling a call is not guarded", async () => {
  const { sent, fetch } = provider(message)
  expect(Exit.isSuccess(await run(LanguageModel.generateText({ prompt: "hi" }), sonnet, fetch))).toBe(true)
  expect(sent).toHaveLength(1)
})

test("Model.compatible, Model.embed and Model.decide ask for their model before any request", async () => {
  const { sent, fetch } = provider(() => json({}))
  const local = Model.compatible({ id: "ollama", baseUrl: "http://localhost:11434/v1", model: "llama3:8b" })
  expect(denied(await run(LanguageModel.generateText({ prompt: "hi" }), local, fetch, deny)).reason.description)
    .toContain("model:call:llama3:8b")
  const embedded = Effect.flatMap(Effect.service(EmbeddingModel.EmbeddingModel), (model) => model.embed("hello"))
  expect(denied(await run(embedded, Model.embed("openai:text-embedding-3-small"), fetch, deny)).reason.description)
    .toContain("model:call:text-embedding-3-small")
  const Flag = Decision.make({ input: Schema.Number, decisions: { big: Decision.probability({ instructions: "Is it big?" }) } })
  const decided = denied(await run(DecisionModel.decide(Flag, { input: 7 }), Model.decide(), fetch, deny))
  expect(decided.reason.description).toContain("model:call:typesafe-ai/jev")
  expect(sent).toHaveLength(0)
})
