// Property: a publication interrupted inside Publish is delivered at most
// once when the run resumes, also when the build that was interrupted keyed
// the receipt by the report alone. This build finds that receipt before it
// creates one: when the run is the only one that can have made it, the
// publication stands and nothing is delivered again; when another stored run
// shares the goal, and so the report, the owner cannot be told and the
// delivery is refused.
//
// fast-check generates the interruption: which build was killed (the one
// before the key change or this one), where (before the receipt was linked,
// after it and before the attempt was logged, or after both and before the
// task returned), and what else the workspace holds (runs that share the
// goal, parked or held). The killed process is this build stalled inside
// Publish; an earlier build's kill is the same journal with the files that
// build would have left. Run `bun run build` first.
import assert from "node:assert/strict"
import * as fc from "fast-check"
import { forgetPublishAttempts, forgetReceipts, inWorkspace, legacyKey, numRuns, prepare, published, publishes, report, run, seed, writeLegacyReceipt } from "./in-process.mjs"

const interruption = fc.record({
  build: fc.constantFrom("legacy", "legacy", "current"),
  window: fc.constantFrom("before the receipt", "after the receipt", "after the attempt was logged"),
  twins: fc.uniqueArray(fc.record({ cooldownMs: fc.integer({ min: 2, max: 4 }), state: fc.constantFrom("parked", "held") }), { maxLength: 2, selector: (twin) => twin.cooldownMs }),
  // Whether the runs that share the goal were stored before or after this one.
  twinsFirst: fc.boolean(),
  reviewer: fc.constantFrom("ada", "grace"),
  // Who the earlier build's receipt names.
  earlier: fc.constantFrom("ada", "grace", "lin")
})

const goal = "alpha"
const stalled = /fault: stalled after publish\n/
let unowned = 0
let kept = 0
const started = Date.now()
await fc.assert(fc.asyncProperty(interruption, ({ build, window, twins, twinsFirst, reviewer, earlier }) => inWorkspace(async (directory) => {
  const mine = { goal, cooldownMs: 1, state: "parked" }
  const others = twins.map((twin) => ({ goal, ...twin }))
  const runs = await prepare(directory, twinsFirst ? [...others, mine] : [mine, ...others])
  const id = runs[twinsFirst ? others.length : 0].id

  // The kill: inside Publish, after its receipt and its attempt were written.
  const killed = await run(directory, ["approve", id, reviewer], { killAt: stalled, env: { AGENT_WORKFLOW_FAULT: "after-publish" } })
  assert.ok(killed.killed, killed.output + killed.errors)
  assert.equal(published(directory).length, 1)
  // An earlier point, or an earlier build, left less or other files behind.
  const legacy = build === "legacy" && window !== "before the receipt"
  if (window !== "after the attempt was logged") forgetPublishAttempts(directory)
  if (window === "before the receipt" || legacy) forgetReceipts(directory)
  if (legacy) writeLegacyReceipt(directory, goal, earlier)
  const before = published(directory)
  const attempts = publishes(directory).length

  const resume = () => run(directory, ["run", goal], { env: { AGENT_WORKFLOW_COOLDOWN_MS: "1" } })
  const resumed = await resume()
  const said = `resumed ${id} after a kill of the ${build} build ${window}, with ${twins.length} other runs for the goal\n${resumed.output}${resumed.errors}`
  const receipts = published(directory)
  assert.ok(receipts.length <= 1, `two publications: ${JSON.stringify(receipts)}\n${said}`)
  if (legacy && twins.length > 0) {
    // The earlier receipt may be this run's or another's: nothing is delivered.
    unowned++
    assert.notEqual(resumed.code, 0, said)
    assert.ok(!resumed.output.includes("result: "), said)
    assert.deepEqual(receipts, before, said)
    assert.equal(publishes(directory).length, attempts, said)
    assert.notEqual((await resume()).code, 0, "a second resume must refuse as well")
    assert.deepEqual(published(directory), before)
    return
  }
  // One publication: the earlier build's when it made one, else this build's.
  const by = legacy ? earlier : reviewer
  if (legacy) kept++
  assert.equal(resumed.code, 0, said)
  assert.ok(resumed.output.endsWith(`\nresult: published "${report(goal)}" (approved by ${by})\n`), said)
  assert.equal(receipts.length, 1, said)
  assert.equal(receipts[0].reviewer, by, said)
  if (legacy) assert.deepEqual(receipts, [{ key: legacyKey(goal), reviewer: earlier }], said)
  const delivered = publishes(directory).slice(attempts).map((attempt) => attempt.outcome)
  assert.deepEqual(delivered, [window === "before the receipt" ? "delivered" : "already delivered"], said)
  const again = await resume()
  assert.equal(again.code, 0, again.errors)
  assert.deepEqual(published(directory), receipts)
  assert.equal(publishes(directory).length, attempts + 1)
})), { seed, numRuns, endOnFailure: true })
assert.ok(unowned >= numRuns / 8 && kept >= numRuns / 16, `only ${unowned} unowned and ${kept} owned earlier receipts in ${numRuns} cases`)
console.log(`ok ${numRuns} generated interruptions of Publish (seed ${seed}): each resume left at most one publication; ${kept} kept an earlier build's receipt and ${unowned} refused one whose run cannot be told (${Date.now() - started} ms)`)
