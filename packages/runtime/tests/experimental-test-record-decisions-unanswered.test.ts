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

// Decisions named after `Object.prototype`'s own properties are ordinary names.
const Prototype = Decision.make({
  input: Schema.Struct({ title: Schema.String }),
  decisions: {
    constructor: Decision.classify({ instructions: "Constructor?", criteria: { yes: null, no: null } }),
    ["__proto__"]: Decision.classify({ instructions: "Proto?", criteria: { yes: null, no: null } }),
    toString: Decision.classify({ instructions: "Invalid sibling", criteria: { yes: null, no: null } })
  } as never
})
const prototypeProvider = (protoValid: boolean) => Layer.effect(DecisionModel.DecisionModel, DecisionModel.make({
  decide: () =>
    Effect.succeed({
      answers: JSON.parse(JSON.stringify({ constructor: { _tag: "Classify", label: "yes", probabilities: { yes: 1, no: 0 } } }).replace(
        "}}}",
        `}}, "__proto__": ${JSON.stringify(protoValid ? { _tag: "Classify", label: "no", probabilities: { yes: 0, no: 1 } } : { _tag: "Classify", label: "maybe", probabilities: { yes: 0.5, no: 0.5 } })}, "toString": {"_tag": "Classify", "label": "nope", "probabilities": {"yes": 0.5, "no": 0.5}}}`
      )),
      usage: { inputTokens: 1, outputTokens: 1 }
    })
}))
const prototypeOutcomes = (layer: Layer.Layer<DecisionModel.DecisionModel, unknown>) =>
  Effect.runPromise(Effect.provide(DecisionModel.decideSettled(Prototype, input), layer)).then((response) =>
    Object.fromEntries(Object.keys(response.outcomes).sort().map((name) => {
      const outcome = Object.getOwnPropertyDescriptor(response.outcomes, name)!.value as Result.Result<unknown, Decision.Unanswered>
      return [name === "__proto__" ? "proto" : name, Result.isSuccess(outcome) ? "answered" : outcome.failure.reason]
    }))
  )

for (const protoValid of [true, false]) {
  test(`VIP-71: decisions named constructor and __proto__ replay as the live provider settled them (__proto__ ${protoValid ? "answered" : "invalid"})`, async () => {
    const path = join(mkdtempSync(join(tmpdir(), "vibelang-record-prototype-")), "names.json")
    const provider = prototypeProvider(protoValid)
    const direct = await prototypeOutcomes(provider)
    expect(direct).toEqual({ constructor: "answered", proto: protoValid ? "answered" : "Invalid", toString: "Invalid" })
    const recorder = Test.recordDecisions(path, { live: provider }).pipe(Layer.provide(NodeFileSystem.layer))
    expect(await prototypeOutcomes(recorder)).toEqual(direct)
    const fixture = JSON.parse(readFileSync(path, "utf8")) as Test.DecisionFixture
    expect(await prototypeOutcomes(Test.decisions(fixture))).toEqual(direct)
  })
}
