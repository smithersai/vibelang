import { expect, test } from "bun:test"
import { existsSync, mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { NodeFileSystem } from "@effect/platform-node"
import { ConfigProvider, Effect, Exit, Layer, Schema } from "effect"
import { Decision, DecisionModel, LanguageModel } from "effect/ai"
import { FetchHttpClient } from "effect/http"
import { Capability, Model, Test } from "vibelang-runtime/experimental"

// VIP-71 rule 3: a call the permission kernel refused is not recorded,
// because the provider never saw it.

const seat = "cerebras:qwen-3.8-27b"
const refusing = (policy: Capability.GuardOptions) =>
  Layer.mergeAll(
    Capability.guard(policy).pipe(Layer.provideMerge(FetchHttpClient.layer)),
    ConfigProvider.layer(ConfigProvider.fromEnv({ env: { CEREBRAS_API_KEY: "k" } })),
    NodeFileSystem.layer
  )

const scratch = () => join(mkdtempSync(join(tmpdir(), "vibelang-record-refused-")), "calls.json")

test("VIP-71 rule 3: Test.record writes nothing for a model call a guard refused", async () => {
  for (const policy of [{ allow: [] }, { allow: ["*"], deny: ["net:post:https://api.cerebras.ai/**"] }] as const) {
    const path = scratch()
    const exit = await Effect.runPromiseExit(LanguageModel.generateText({ prompt: "hi" }).pipe(
      Effect.provide(Test.record(path, { live: Model.use(seat) })),
      Effect.provide(refusing(policy))
    ))
    expect(Exit.isFailure(exit)).toBe(true)
    expect(Exit.isFailure(exit) && String(exit.cause)).toMatch(/permission (required|denied)/i)
    expect(existsSync(path)).toBe(false)
  }
})

test("VIP-71 rule 3: Test.recordDecisions writes nothing for a decision a guard refused", async () => {
  const Kind = Decision.make({
    input: Schema.Struct({ title: Schema.String }),
    decisions: { bug: Decision.probability({ instructions: "Is it a bug?" }) }
  })
  const path = scratch()
  const exit = await Effect.runPromiseExit(DecisionModel.decide(Kind, { input: { title: "crash" } }).pipe(
    Effect.provide(Test.recordDecisions(path, { live: Model.decide(seat) })),
    Effect.provide(refusing({ allow: [] }))
  ))
  expect(Exit.isFailure(exit)).toBe(true)
  expect(existsSync(path)).toBe(false)
})
