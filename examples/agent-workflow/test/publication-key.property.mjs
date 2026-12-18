// Property: every run publishes under a key of its own. Runs that share a
// goal draft the same report, and the cooldown still makes them distinct
// runs; each approved one leaves its own receipt, naming the reviewer who
// approved that run, and its result says so. Starting a finished run again
// publishes nothing more.
//
// fast-check generates the runs (mostly one goal, distinct cooldowns), who
// reviews each, whether they approve, and the order of the reviews. Run
// `bun run build` first.
import assert from "node:assert/strict"
import * as fc from "fast-check"
import { inWorkspace, numRuns, prepare, published, publishes, report, review, run, seed } from "./in-process.mjs"

const reviewer = fc.oneof(fc.constantFrom("ada", "grace", "lin"), fc.string({ minLength: 1, maxLength: 8 }))
const spec = fc.record({
  goal: fc.oneof({ weight: 7, arbitrary: fc.constant("alpha") }, { weight: 1, arbitrary: fc.constant("beta") }),
  cooldownMs: fc.integer({ min: 1, max: 4 }),
  verb: fc.oneof({ weight: 5, arbitrary: fc.constant("approve") }, { weight: 1, arbitrary: fc.constant("hold") }),
  reviewer,
  // Reviews are sent in the order of this number.
  turn: fc.nat(1000)
})
const specs = fc.uniqueArray(spec, { minLength: 2, maxLength: 3, selector: (spec) => `${spec.goal}/${spec.cooldownMs}` })

let twins = 0
const started = Date.now()
await fc.assert(fc.asyncProperty(specs, fc.nat(), (specs, again) => inWorkspace(async (directory) => {
  const runs = await prepare(directory, specs.map((spec) => ({ ...spec, state: "parked" })))
  const reviews = runs.map((run, index) => ({ run, ...specs[index] })).sort((a, b) => a.turn - b.turn)
  const results = new Map()
  for (const { run: target, verb, reviewer } of reviews) {
    assert.equal(await review(directory, runs, { verb, target: target.id, reviewer }), target)
    const expected = verb === "approve" ? `published "${report(target.goal)}" (approved by ${reviewer})` : `held by ${reviewer}`
    // Each call is one process's worth of the program, so a run's result is
    // read as a restart reads it: by starting the same input again.
    const finished = await run(directory, ["run", target.goal], { env: { AGENT_WORKFLOW_COOLDOWN_MS: String(target.cooldownMs) } })
    assert.equal(finished.code, 0, finished.errors)
    assert.ok(finished.output.endsWith(`\nresult: ${expected}\n`), `run ${target.id} was reviewed by ${JSON.stringify(reviewer)} and must say so\n${finished.output}`)
    results.set(target.id, expected)
  }
  const approved = reviews.filter((review) => review.verb === "approve")
  if (approved.some((one) => approved.some((other) => other !== one && other.run.goal === one.run.goal))) twins++
  const receipts = published(directory)
  assert.equal(new Set(receipts.map((receipt) => receipt.key)).size, receipts.length)
  assert.deepEqual(receipts.map((receipt) => receipt.reviewer).sort(), approved.map((review) => review.reviewer).sort(), "one receipt for each approved run, naming its reviewer")
  assert.deepEqual(publishes(directory).map((attempt) => attempt.outcome), approved.map(() => "delivered"), "each approved run delivered its own publication")

  // Idempotent per run: the same input joins the finished run.
  const one = reviews[again % reviews.length].run
  const joined = await run(directory, ["run", one.goal], { env: { AGENT_WORKFLOW_COOLDOWN_MS: String(one.cooldownMs) } })
  assert.ok(joined.output.endsWith(`\nresult: ${results.get(one.id)}\n`), joined.output)
  assert.deepEqual(published(directory), receipts)
  assert.equal(publishes(directory).length, approved.length)
})), { seed, numRuns, endOnFailure: true })
assert.ok(twins >= numRuns / 4, `only ${twins} of ${numRuns} cases approved two runs that share a goal`)
console.log(`ok ${numRuns} generated sets of runs (seed ${seed}), ${twins} approving runs that share a goal: each receipt named its own run's reviewer (${Date.now() - started} ms)`)
