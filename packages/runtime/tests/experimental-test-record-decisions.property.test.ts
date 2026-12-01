import { afterAll, test } from "bun:test"
import { strict as assert } from "node:assert"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import fc from "fast-check"
import { Effect, Layer, Result, Schema } from "effect"
import { NodeFileSystem } from "@effect/platform-node"
import { Decision, DecisionModel } from "effect/ai"
import { Test } from "vibelang-runtime/experimental"
import { checkProperty } from "../../../scripts/testing/property.mjs"

// VIP-71: whatever a decision is named, whatever the live provider answers
// for it (a label, a label the decision does not have, a label with no
// probabilities, nothing) and whatever image the request carries, the
// recorder's live call and every replay of its fixture settle each decision
// exactly as the provider's own model does.

const names = ["kind", "urgent", "constructor", "__proto__", "toString", "hasOwnProperty", "valueOf", "then"] as const
const kinds = ["yes", "no", "invalid", "bare", "missing", "byImage"] as const
interface Scenario {
  readonly decisions: ReadonlyArray<{ readonly name: typeof names[number]; readonly kind: typeof kinds[number] }>
  /** Base64 image data for each call, or none: a call with no image. */
  readonly calls: ReadonlyArray<{ readonly title: string; readonly image: string | null }>
}
const scenario: fc.Arbitrary<Scenario> = fc.record({
  decisions: fc.uniqueArray(fc.record({ name: fc.constantFrom(...names), kind: fc.constantFrom(...kinds) }), {
    selector: (decision) => decision.name,
    minLength: 1,
    maxLength: 5
  }),
  calls: fc.uniqueArray(
    fc.record({ title: fc.constantFrom("a", "b"), image: fc.option(fc.constantFrom("Y2F0", "ZG9n", "Ym9n"), { nil: null }) }),
    { selector: (call) => `${call.title}/${call.image}`, minLength: 1, maxLength: 3 }
  )
})

// An object with exactly these own properties, `__proto__` included.
const own = <A>(entries: ReadonlyArray<readonly [string, A]>): { [name: string]: A } => {
  const out: { [name: string]: A } = {}
  for (const [name, value] of entries) Object.defineProperty(out, name, { value, enumerable: true, writable: true, configurable: true })
  return out
}

const scratch = mkdtempSync(join(tmpdir(), "vibelang-record-decisions-fuzz-"))
afterAll(() => rmSync(scratch, { recursive: true, force: true }))
let files = 0

const check = async (input: Scenario) => {
  const withImage = input.calls.some((call) => call.image !== null)
  const definition = Decision.make({
    input: withImage
      ? Schema.Struct({ title: Schema.String, photo: Schema.optional(Decision.Image) })
      : Schema.Struct({ title: Schema.String }),
    decisions: own(input.decisions.map(({ name }) =>
      [name, Decision.classify({ instructions: `${name}?`, criteria: { yes: null, no: null } })] as const)) as never
  })
  const label = (label: "yes" | "no") => ({ _tag: "Classify", label, probabilities: { yes: label === "yes" ? 1 : 0, no: label === "yes" ? 0 : 1 } })
  const provider = Layer.effect(DecisionModel.DecisionModel, DecisionModel.make({
    supportsImages: true,
    decide: (options) =>
      Effect.sync(() => {
        // What the model sees of the image decides `byImage` answers.
        const seen = options.images?.[0]?.image.data
        return {
          answers: own(input.decisions.flatMap(({ name, kind }): ReadonlyArray<readonly [string, unknown]> =>
            kind === "missing" ? []
              : kind === "invalid" ? [[name, { _tag: "Classify", label: "maybe", probabilities: { yes: 0.5, no: 0.5 } }]]
              : kind === "bare" ? [[name, { _tag: "Classify", label: "yes" }]]
              : kind === "byImage" ? [[name, label(seen === "Y2F0" ? "yes" : seen === undefined ? "no" : seen === "ZG9n" ? "no" : "yes")]]
              : [[name, label(kind)]])) as never,
          usage: { inputTokens: 1, outputTokens: 1 }
        }
      })
  }))
  const settle = (layer: Layer.Layer<DecisionModel.DecisionModel, unknown>) =>
    Effect.runPromise(Effect.provide(
      Effect.forEach(input.calls, (call) =>
        Effect.map(
          DecisionModel.decideSettled(definition, {
            input: (call.image === null ? { title: call.title } : { title: call.title, photo: { mediaType: "image/png", data: call.image } }) as never
          }),
          (response) =>
            Object.keys(response.outcomes).sort().map((name) => {
              const outcome = Object.getOwnPropertyDescriptor(response.outcomes, name)!.value as Result.Result<{ readonly label?: string }, Decision.Unanswered>
              return [name, Result.isSuccess(outcome) ? `answered ${outcome.success.label}` : `${outcome.failure.reason}: ${outcome.failure.description}`]
            })
        )),
      layer
    ))
  const direct = await settle(provider)
  // Every decision settled, under its own name.
  for (const outcomes of direct) assert.deepEqual(outcomes.map(([name]) => name), input.decisions.map(({ name }) => name).sort())
  const path = join(scratch, `calls-${++files}.json`)
  const recorded = await settle(Test.recordDecisions(path, { live: provider }).pipe(Layer.provide(NodeFileSystem.layer)))
  assert.deepEqual(recorded, direct, "the recorder's live call")
  const fixture = JSON.parse(readFileSync(path, "utf8")) as Test.DecisionFixture
  assert.deepEqual(await settle(Test.decisions(fixture)), direct, "a replay of the fixture")
  // A second recorder answers every call from the file, never from the provider.
  const silent = Layer.effect(DecisionModel.DecisionModel, DecisionModel.make({ supportsImages: true, decide: () => Effect.die("the fixture was complete") }))
  assert.deepEqual(await settle(Test.recordDecisions(path, { live: silent }).pipe(Layer.provide(NodeFileSystem.layer))), direct, "a second recorder")
}

test("VIP-71: a recorded decision call settles as the live provider's does, for any names, answers and images", async () => {
  await checkProperty(fc, {
    name: "record-decisions-parity",
    rule: "std-test: a recorded decision call is unanswered for the live provider's reason, and answered for the image it was shown",
    command: "bun test tests/experimental-test-record-decisions.property.test.ts",
    arbitrary: scenario,
    numRuns: 300,
    env: { ...process.env, FC_SEED: process.env.FC_SEED ?? "20261201" },
    check
  })
}, 300_000)
