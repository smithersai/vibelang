import { afterAll, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Layer, Result, Schema } from "effect"
import { NodeFileSystem } from "@effect/platform-node"
import { Decision, DecisionModel } from "effect/ai"
import * as fc from "fast-check"
import { Test } from "vibelang-runtime/experimental"

// P0 fuzz (VIP-71, `Test.recordDecisions`): a decision call settles the same
// way asked of the provider directly, asked through the recorder on its first
// live call, and replayed from the fixture the recorder wrote. The generated
// call chooses the decisions' names (among them `constructor`, `__proto__`
// and other `Object.prototype` names), how the provider answers each (a valid
// label, a label outside the criteria, no distribution, nothing), and whether
// the input carries an image the provider's answer depends on.
//
// Review findings covered: the decision recorder drops images on live calls;
// the decision recorder changes a live provider's failure reason; replaying a
// decision named `constructor` turns success into failure.

const seed = 0x70f0222
const scratch = mkdtempSync(join(tmpdir(), "p0-fuzz-record-decisions-"))
afterAll(() => rmSync(scratch, { recursive: true, force: true }))
let files = 0

const names = ["kind", "urgent", "constructor", "__proto__", "toString", "hasOwnProperty", "valueOf"] as const
type Behaviour = "first" | "second" | "invalid" | "noDistribution" | "missing"
const behaviour = fc.constantFrom<Behaviour>("first", "second", "invalid", "noDistribution", "missing")
const image = fc.constantFrom("Y2F0", "ZG9n", "YmlyZA==", "ZmlzaA==")
const call = fc.record({
  decisions: fc.uniqueArray(fc.record({ name: fc.constantFrom(...names), behaviour }), {
    minLength: 1,
    maxLength: 4,
    selector: (decision) => decision.name
  }),
  inputs: fc.uniqueArray(fc.record({ title: fc.constantFrom("a", "b", "c"), image: fc.option(image, { nil: undefined }) }), {
    minLength: 1,
    maxLength: 3,
    selector: (input) => `${input.title}:${input.image}`
  })
})
type Call = typeof call extends fc.Arbitrary<infer A> ? A : never

// `Object.fromEntries` defines own properties, so `__proto__` is a name like any other.
const definition = ({ decisions, inputs }: Call) =>
  Decision.make({
    input: inputs.some((input) => input.image !== undefined)
      ? Schema.Struct({ title: Schema.String, photo: Schema.optional(Decision.Image) })
      : Schema.Struct({ title: Schema.String }),
    decisions: Object.fromEntries(decisions.map(({ name }) => [
      name,
      Decision.classify({ instructions: `Is it ${name}?`, criteria: { yes: null, no: null } })
    ])) as never
  })

// Whether the image flips the provider's label: the answer depends on the image it was shown.
const flips = (data: string | undefined): boolean => data !== undefined && data.charCodeAt(1) % 2 === 1
const answer = (kind: Behaviour, flip: boolean): unknown => {
  const yes = (kind === "first") !== flip
  switch (kind) {
    case "first":
    case "second":
      return { _tag: "Classify", label: yes ? "yes" : "no", probabilities: { yes: yes ? 1 : 0, no: yes ? 0 : 1 } }
    case "invalid":
      return { _tag: "Classify", label: "maybe", probabilities: { yes: 0.5, no: 0.5 } }
    case "noDistribution":
      return { _tag: "Classify", label: "yes" }
    case "missing":
      return undefined
  }
}
const provider = ({ decisions }: Call, seen: Array<unknown>) =>
  Layer.effect(DecisionModel.DecisionModel, DecisionModel.make({
    supportsImages: true,
    decide: (options) =>
      Effect.sync(() => {
        const shown = options.images?.map((entry) => entry.image.data) ?? []
        seen.push(shown)
        return {
          answers: Object.fromEntries(decisions.flatMap(({ name, behaviour }) => {
            const value = answer(behaviour, flips(shown[0]))
            return value === undefined ? [] : [[name, value]]
          })) as never,
          usage: { inputTokens: 1, outputTokens: 1 }
        }
      })
  }))

// Each decision's outcome by name: the label it was answered with, or why it was not.
const settle = (generated: Call, layer: Layer.Layer<DecisionModel.DecisionModel, unknown>) =>
  Effect.runPromise(Effect.provide(
    Effect.forEach(generated.inputs, (input) =>
      DecisionModel.decideSettled(definition(generated), {
        input: (input.image === undefined
          ? { title: input.title }
          : { title: input.title, photo: { mediaType: "image/png", data: input.image } }) as never
      })),
    layer
  )).then((responses) =>
    responses.map((response) =>
      Object.keys(response.outcomes).sort().map((name) => {
        const outcome = Object.getOwnPropertyDescriptor(response.outcomes, name)!.value as Result.Result<
          { readonly label?: string },
          Decision.Unanswered
        >
        return [name, Result.isSuccess(outcome) ? `answered ${outcome.success.label}` : `unanswered ${outcome.failure.reason}`]
      })
    )
  )

test("P0 fuzz: a decision call settles alike asked directly, recorded live and replayed", async () => {
  await fc.assert(
    fc.asyncProperty(call, async (generated) => {
      const path = join(scratch, `decisions-${++files}.json`)
      const shownDirectly: Array<unknown> = []
      const direct = await settle(generated, provider(generated, shownDirectly))
      expect(direct.map((outcomes) => outcomes.map(([name]) => name))).toEqual(
        generated.inputs.map(() => generated.decisions.map(({ name }) => name).sort())
      )
      const shownThroughRecorder: Array<unknown> = []
      const recorder = Test.recordDecisions(path, { live: provider(generated, shownThroughRecorder) }).pipe(
        Layer.provide(NodeFileSystem.layer)
      )
      expect(await settle(generated, recorder)).toEqual(direct)
      expect(shownThroughRecorder).toEqual(shownDirectly)
      const fixture = JSON.parse(readFileSync(path, "utf8")) as Test.DecisionFixture
      expect(await settle(generated, Test.decisions(fixture))).toEqual(direct)
      // A second recorder on the written file answers from it, without a live call.
      const unused: Array<unknown> = []
      const again = Test.recordDecisions(path, { live: provider(generated, unused) }).pipe(Layer.provide(NodeFileSystem.layer))
      expect(await settle(generated, again)).toEqual(direct)
      expect(unused).toEqual([])
    }),
    { seed, numRuns: 300 }
  )
}, 120_000)
