import { expect, test } from "bun:test"
import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Exit, FileSystem, Layer, Schema } from "effect"
import { NodeFileSystem } from "@effect/platform-node"
import { Decision, DecisionModel } from "effect/ai"
import { Test } from "vibelang-runtime/experimental"

// VIP-71: `Test.recordDecisions` writes what the live model answered for the
// request it was given, no more and no less, whoever else writes the file.

const Triage = Decision.make({
  input: Schema.Struct({ title: Schema.String }),
  decisions: { kind: Decision.classify({ instructions: "What kind?", criteria: { bug: null, feature: null } }) }
})
const triage = (title: string) => DecisionModel.decide(Triage, { input: { title } })

const Photo = Decision.make({
  input: Schema.Struct({ photo: Decision.Image }),
  decisions: { kind: Decision.classify({ instructions: "What is shown?", criteria: { cat: null, dog: null } }) }
})

const answerKind = (label: "bug" | "feature" | "cat" | "dog"): DecisionModel.ProviderResponse =>
  ({ answers: { kind: { _tag: "Classify", label, probabilities: label === "bug" || label === "feature" ? { bug: label === "bug" ? 1 : 0, feature: label === "bug" ? 0 : 1 } : { cat: label === "cat" ? 1 : 0, dog: label === "cat" ? 0 : 1 } } }, usage: { inputTokens: 1, outputTokens: 1 } })

const live = (decide: (options: DecisionModel.ProviderOptions) => DecisionModel.ProviderResponse, supportsImages = false) =>
  Layer.effect(DecisionModel.DecisionModel, DecisionModel.make({ supportsImages, decide: (options) => Effect.sync(() => decide(options)) }))

const scratch = () => join(mkdtempSync(join(tmpdir(), "vibelang-record-decisions-review-")), "triage.json")
const calls = (path: string) => (JSON.parse(readFileSync(path, "utf8")) as Test.DecisionFixture).calls

test("VIP-71: a miss shows the live model the request's images, and records the answer it gave for them", async () => {
  const path = scratch()
  const seen: Array<unknown> = []
  // The answer depends on the image the provider was sent.
  const vision = live((options) => {
    seen.push(options.images?.map((image) => image.image))
    const data = options.images?.[0]?.image.data
    return answerKind(data === "Y2F0" ? "cat" : "dog")
  }, true)
  const layer = Test.recordDecisions(path, { live: vision }).pipe(Layer.provide(NodeFileSystem.layer))
  const ask = (base64: string) =>
    DecisionModel.decide(Photo, { input: { photo: { mediaType: "image/png", data: base64 } } })
  const exit = await Effect.runPromiseExit(Effect.provide(Effect.all([ask("Y2F0"), ask("ZG9n")]), layer))
  expect(Exit.isSuccess(exit) && exit.value.map((r) => r.answers.kind.label)).toEqual(["cat", "dog"])
  expect(seen).toEqual([[{ mediaType: "image/png", data: "Y2F0" }], [{ mediaType: "image/png", data: "ZG9n" }]])
  // Replayed with no live model, each image gets the answer recorded for it.
  const replay = await Effect.runPromiseExit(
    Effect.provide(Effect.all([ask("ZG9n"), ask("Y2F0")]), Test.decisions({ calls: calls(path) }))
  )
  expect(Exit.isSuccess(replay) ? replay.value.map((r) => r.answers.kind.label) : String(replay)).toEqual(["dog", "cat"])
})

test("VIP-71: two recorders on one path keep both recordings", async () => {
  const path = scratch()
  const model = live((options) => answerKind((options.state as { title: string }).title === "A" ? "bug" : "feature"))
  const layer = Test.recordDecisions(path, { live: model }).pipe(Layer.provide(NodeFileSystem.layer))
  const exit = await Effect.runPromiseExit(Effect.scoped(Effect.gen(function*() {
    // Both load the empty file before either records.
    const a = yield* Layer.build(layer)
    const b = yield* Layer.build(layer)
    yield* Effect.provideContext(triage("A"), a)
    yield* Effect.provideContext(triage("B"), b)
  })))
  expect(Exit.isSuccess(exit) || String(exit)).toBe(true)
  expect(calls(path).map((call) => call.request.state)).toEqual([{ title: "A" }, { title: "B" }])
})

test("VIP-71: a call whose write failed is not written by a later call that succeeds", async () => {
  const path = scratch()
  let renames = 0
  const flaky = Layer.effect(FileSystem.FileSystem, Effect.map(Effect.service(FileSystem.FileSystem), (fs) => ({
    ...fs,
    rename: (from: string, to: string) => (++renames === 1 ? fs.remove(from).pipe(Effect.andThen(Effect.die(new Error("rename lost")))) : fs.rename(from, to))
  }))).pipe(Layer.provide(NodeFileSystem.layer))
  const model = live(() => answerKind("bug"))
  const layer = Test.recordDecisions(path, { live: model }).pipe(Layer.provide(flaky))
  const exit = await Effect.runPromiseExit(Effect.provide(Effect.gen(function*() {
    const first = yield* Effect.exit(triage("A"))
    const second = yield* Effect.exit(triage("B"))
    return [Exit.isSuccess(first), Exit.isSuccess(second)]
  }), layer))
  expect(Exit.isSuccess(exit) && exit.value).toEqual([false, true])
  expect(calls(path).map((call) => call.request.state)).toEqual([{ title: "B" }])
})
