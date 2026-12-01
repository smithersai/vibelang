import { expect, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Cause, Effect, Exit, Layer, Schema } from "effect"
import { NodeFileSystem } from "@effect/platform-node"
import { Decision, DecisionModel } from "effect/ai"
import { Test } from "vibelang-runtime/experimental"

// VIP-71: `Test.recordDecisions(path, { live })` is `Test.record` for
// decision models: it replays `path`, and on a miss calls `live` and appends
// the answer, which a later `Test.decisions` replays unchanged.

const Triage = Decision.make({
  input: Schema.Struct({ title: Schema.String }),
  decisions: {
    kind: Decision.classify({ instructions: "What kind of issue is this?", criteria: { bug: null, feature: null } }),
    severity: Decision.rate({
      instructions: "How bad is it?",
      criteria: [{ label: "low", description: "cosmetic" }, { label: "high", description: "data loss" }]
    }),
    duplicate: Decision.probability({ instructions: "Is it a duplicate?" })
  }
})

const triage = (title: string) => DecisionModel.decide(Triage, { input: { title } })

// A live provider that counts its calls and answers from the title.
const liveModel = (calls: Array<unknown>, answer: (state: unknown) => DecisionModel.ProviderResponse["answers"]) =>
  Layer.effect(DecisionModel.DecisionModel, DecisionModel.make({
    decide: (options) =>
      Effect.sync(() => {
        calls.push(options.state)
        return { answers: answer(options.state), usage: { inputTokens: 10, outputTokens: 2 }, modelId: "live-1" }
      })
  }))

const bugAnswers = (): DecisionModel.ProviderResponse["answers"] => ({
  kind: { _tag: "Classify", label: "bug", probabilities: { bug: 0.75, feature: 0.25 } },
  severity: { _tag: "Rate", rating: 0.75, probabilities: { low: 0.25, high: 0.75 } },
  duplicate: { _tag: "Probability", probability: 0.125 }
})

const scratch = () => join(mkdtempSync(join(tmpdir(), "vibelang-record-decisions-")), "nested", "triage.json")

const recording = <A, E>(effect: Effect.Effect<A, E, DecisionModel.DecisionModel>, path: string, live: Layer.Layer<DecisionModel.DecisionModel>) =>
  Effect.runPromiseExit(Effect.provide(effect, Test.recordDecisions(path, { live }).pipe(Layer.provide(NodeFileSystem.layer))))

test("VIP-71: recordDecisions calls live on a miss, writes the answer, and replays it without live", async () => {
  const path = scratch()
  const calls: Array<unknown> = []
  const first = await recording(triage("Crash on start"), path, liveModel(calls, bugAnswers))
  expect(Exit.isSuccess(first)).toBe(true)
  if (!Exit.isSuccess(first)) return
  expect(first.value.answers.kind.label).toBe("bug")
  expect(first.value.answers.severity.label).toBe("high")
  expect(first.value.answers.duplicate.probability).toBe(0.125)
  expect(calls).toEqual([{ title: "Crash on start" }])
  const written = JSON.parse(readFileSync(path, "utf8")) as Test.DecisionFixture
  expect(written.calls).toHaveLength(1)
  expect(written.calls[0]!.request.state).toEqual({ title: "Crash on start" })

  // The same file again: answered from the recording, live never called.
  const again = await recording(triage("Crash on start"), path, liveModel(calls, bugAnswers))
  expect(Exit.isSuccess(again) && again.value.answers).toEqual(first.value.answers)
  expect(calls).toHaveLength(1)

  // And the strict double replays the file as written.
  const replayed = await Effect.runPromiseExit(Effect.provide(triage("Crash on start"), Test.decisions(written)))
  expect(Exit.isSuccess(replayed) && replayed.value.answers).toEqual(first.value.answers)
})

test("VIP-71: recordDecisions builds no live model when the recording answers every call", async () => {
  const path = scratch()
  await recording(triage("A"), path, liveModel([], bugAnswers))
  const broken = Layer.effect(DecisionModel.DecisionModel, Effect.die(new Error("no key in this test")))
  const exit = await recording(triage("A"), path, broken)
  expect(Exit.isSuccess(exit)).toBe(true)
})

test("VIP-71 rule 3: a refused answer replays as refused; a call that fails or is interrupted is not written", async () => {
  const path = scratch()
  const refused = await recording(
    DecisionModel.decideSettled(Triage, { input: { title: "R" } }),
    path,
    liveModel([], () => ({ ...bugAnswers(), kind: { _tag: "Refusal" } }))
  )
  expect(Exit.isSuccess(refused) && refused.value.outcomes.kind).toMatchObject({ failure: { reason: "Refused" } })
  const written = JSON.parse(readFileSync(path, "utf8")) as Test.DecisionFixture
  const replayed = await Effect.runPromiseExit(
    Effect.provide(DecisionModel.decideSettled(Triage, { input: { title: "R" } }), Test.decisions(written))
  )
  expect(Exit.isSuccess(replayed) && replayed.value.outcomes.kind).toMatchObject({ failure: { reason: "Refused" } })

  const other = scratch()
  const dying = Layer.effect(DecisionModel.DecisionModel, DecisionModel.make({ decide: () => Effect.die(new Error("provider broke")) }))
  const died = await recording(triage("D"), other, dying)
  expect(Exit.isFailure(died) && Cause.hasDies(died.cause)).toBe(true)
  const hanging = Layer.effect(DecisionModel.DecisionModel, DecisionModel.make({ decide: () => Effect.never }))
  const interrupted = await recording(Effect.timeout(triage("I"), "20 millis"), other, hanging)
  expect(Exit.isFailure(interrupted)).toBe(true)
  expect(existsSync(other)).toBe(false)
})

test("VIP-71 rule 5: a decision call holding a credential is never written", async () => {
  const path = scratch()
  const exit = await recording(triage("token ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"), path, liveModel([], bugAnswers))
  expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toBeInstanceOf(Test.CredentialInRecording)
  expect(existsSync(path)).toBe(false)
})
