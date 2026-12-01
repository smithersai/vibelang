import { expect, test } from "bun:test"
import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Exit, Layer, Result, Schema } from "effect"
import { NodeFileSystem } from "@effect/platform-node"
import { Decision, DecisionModel } from "effect/ai"
import { Test } from "vibelang-runtime/experimental"

// VIP-71: a recorded decision call fails for the reason the live provider's
// answer gave, on the first live call and on every replay.

const Triage = Decision.make({
  input: Schema.Struct({ title: Schema.String }),
  decisions: {
    kind: Decision.classify({ instructions: "What kind?", criteria: { bug: null, feature: null } }),
    urgent: Decision.classify({ instructions: "Urgent?", criteria: { yes: null, no: null } }),
    spam: Decision.classify({ instructions: "Spam?", criteria: { yes: null, no: null } })
  }
})
const input = { input: { title: "crash on start" } }

// `kind` is answered with a label it does not have, `urgent` without
// probabilities, `spam` not at all.
const provider = Layer.effect(DecisionModel.DecisionModel, DecisionModel.make({
  decide: () =>
    Effect.succeed({
      answers: {
        kind: { _tag: "Classify", label: "spam", probabilities: { bug: 0.5, feature: 0.5 } },
        urgent: { _tag: "Classify", label: "yes" }
      },
      usage: { inputTokens: 1, outputTokens: 1 }
    })
}))

const settled = (layer: Layer.Layer<DecisionModel.DecisionModel, unknown>) =>
  Effect.runPromise(Effect.provide(DecisionModel.decideSettled(Triage, input), layer)).then((response) =>
    Object.fromEntries(Object.entries(response.outcomes).map(([name, outcome]) => [
      name,
      Result.isSuccess(outcome) ? "answered" : { reason: outcome.failure.reason, description: outcome.failure.description }
    ]))
  )
const decided = (layer: Layer.Layer<DecisionModel.DecisionModel, unknown>) =>
  Effect.runPromiseExit(Effect.provide(DecisionModel.decide(Triage, input), layer)).then((exit) =>
    Exit.isSuccess(exit) ? "answered" : String(exit)
  )

test("VIP-71: recorded and replayed decisions are unanswered for the live provider's reason", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "vibelang-record-unanswered-")), "triage.json")
  const recorder = Test.recordDecisions(path, { live: provider }).pipe(Layer.provide(NodeFileSystem.layer))
  const direct = await settled(provider)
  expect(direct.kind).toMatchObject({ reason: "Invalid" })
  expect(direct.urgent).toMatchObject({ reason: "NoDistribution" })
  expect(direct.spam).toMatchObject({ reason: "Missing" })
  // The first, live, call through the recorder.
  expect(await settled(recorder)).toEqual(direct)
  const fixture = JSON.parse(readFileSync(path, "utf8")) as Test.DecisionFixture
  // Replayed from the file, with no live model.
  expect(await settled(Test.decisions(fixture))).toEqual(direct)
  // `decide` fails as the provider's own model fails.
  const failure = await decided(provider)
  expect(failure).toContain("InvalidOutputError")
  expect(await decided(Test.recordDecisions(path, { live: provider }).pipe(Layer.provide(NodeFileSystem.layer)))).toBe(failure)
  expect(await decided(Test.decisions(fixture))).toBe(failure)
})
