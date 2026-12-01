import { expect, test } from "bun:test"
import { ConfigProvider, Effect, Exit, Layer, Schema } from "effect"
import { Decision, LanguageModel } from "effect/ai"
import { FetchHttpClient } from "effect/http"
import { Scorer, Test } from "vibelang-runtime/experimental"

// VIP-69: once `Experimental.Model` exists, a rubric's `layer` defaults to
// `Model.use(model)` and a decision scorer's to `Model.decide(model)`.

const criteria = [{ id: "polite", question: "Is the reply polite?", low: "rude", high: "courteous" }]
const seat = "cerebras:qwen-3.8-27b"

const chatCompletion = (text: string) => ({
  id: "chatcmpl-1",
  object: "chat.completion",
  created: 1,
  model: "qwen-3.8-27b",
  choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }],
  usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 }
})

const host = (
  env: Record<string, string>,
  urls: Array<string>,
  reply = "{\"scores\": {\"polite\": 5}, \"reason\": \"Kind.\"}",
  bodies: Array<string> = []
) =>
  Layer.mergeAll(
    ConfigProvider.layer(ConfigProvider.fromEnv({ env })),
    Layer.succeed(FetchHttpClient.Fetch)((async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init)
      urls.push(request.url)
      bodies.push(await request.text())
      return new Response(JSON.stringify(chatCompletion(reply)), {
        headers: { "content-type": "application/json" }
      })
    }) as typeof globalThis.fetch)
  )

test("VIP-69: a rubric with no layer asks its seat through Experimental.Model", async () => {
  const scorer = Scorer.rubric(criteria, { model: seat })
  expect(scorer.problem).toBeUndefined()
  const urls: Array<string> = []
  const exit = await Effect.runPromiseExit(
    scorer.score({ input: "Say hello", output: "Hello!" }).pipe(Effect.provide(host({ CEREBRAS_API_KEY: "csk" }, urls)))
  )
  expect(exit).toEqual(Exit.succeed({ score: 1, reason: "Kind.", meta: { scores: { polite: 5 }, pass: true, judge: seat } }))
  expect(urls).toEqual(["https://api.cerebras.ai/v1/chat/completions"])
})

test("VIP-69: the default judge does not change the rubric's identity, and a seat that cannot resolve is inconclusive", async () => {
  const scripted = Layer.effect(LanguageModel.LanguageModel, LanguageModel.make({
    generateText: () => Effect.die("unused"),
    streamText: () => Effect.die("unused") as never
  }))
  expect(Scorer.rubric(criteria, { model: seat }).scorerKey).toBe(Scorer.rubric(criteria, { model: seat, layer: scripted }).scorerKey)
  const exit = await Effect.runPromiseExit(
    Scorer.rubric(criteria, { model: seat }).score({ input: "x", output: "y" }).pipe(Effect.provide(host({}, [])))
  )
  expect(Exit.isFailure(exit) && JSON.stringify(exit.cause)).toContain("inconclusive")
})

const Helpful = Decision.make({
  input: Schema.Struct({ context: Schema.String, focus: Schema.optional(Schema.String), output: Schema.String }),
  decisions: { helpful: Decision.probability({ instructions: "Is the output helpful?" }) }
})

test("VIP-69: a decision scorer with no layer asks Experimental.Model.decide for its seat", async () => {
  const decision = Helpful.decisions.helpful
  const scorer = Scorer.decide(decision, { model: "nosuch:model" })
  expect(scorer.problem).toBeUndefined()
  expect(scorer.scorerKey).toBe(Scorer.decide(decision, { model: "nosuch:model", layer: Test.decisions({ calls: [] }) }).scorerKey)
  // An unknown provider cannot resolve: the judge is unreachable, and the score is inconclusive.
  const exit = await Effect.runPromiseExit(scorer.score({ input: "x", output: "y" }))
  expect(Exit.isFailure(exit) && JSON.stringify(exit.cause)).toContain("inconclusive")
})

test("VIP-69: a decision scorer with no layer judges through its seat's language model, and scores its answer", async () => {
  const decision = Helpful.decisions.helpful
  const scorer = Scorer.decide(decision, { model: seat })
  const urls: Array<string> = []
  const bodies: Array<string> = []
  const reply = JSON.stringify({ answers: { verdict: { type: "boolean", probability: 0.75 } } })
  const exit = await Effect.runPromiseExit(
    scorer.score({ input: "Summarize the ticket", output: "The login page crashes." }).pipe(
      Effect.provide(host({ CEREBRAS_API_KEY: "csk" }, urls, reply, bodies))
    )
  )
  expect(exit).toEqual(Exit.succeed({ score: 0.75, meta: { probability: 0.75, judge: seat } }))
  expect(urls).toEqual(["https://api.cerebras.ai/v1/chat/completions"])
  // The judge was asked the decision's question about the scored output.
  const sent = JSON.parse(bodies[0]!) as { readonly model: string }
  expect(sent.model).toBe("qwen-3.8-27b")
  expect(bodies[0]).toContain("Is the output helpful?")
  expect(bodies[0]).toContain("The login page crashes.")
})
