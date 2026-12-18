// Property: a review by goal reaches a run only when that goal names exactly
// one parked run. The cooldown is part of a run's input, so several runs can
// share a goal; a review publishes and cannot be taken back, so a goal that
// two parked runs share is refused, and a run id then picks one.
//
// fast-check generates the runs (shared and distinct goals, cooldowns, parked
// or already held or approved) and the review (approve or hold, by a goal
// that names none, one or several of them). Run `bun run build` first.
import assert from "node:assert/strict"
import * as fc from "fast-check"
import { inWorkspace, namedBy, numRuns, prepare, review, seed, stillParked } from "./in-process.mjs"

const goal = fc.oneof({ weight: 7, arbitrary: fc.constant("alpha") }, { weight: 1, arbitrary: fc.constant("beta") })
const state = fc.oneof({ weight: 8, arbitrary: fc.constant("parked") }, { weight: 1, arbitrary: fc.constantFrom("held", "approved") })
const specs = fc.uniqueArray(fc.record({ goal, cooldownMs: fc.integer({ min: 1, max: 3 }), state }), {
  minLength: 2, maxLength: 3, selector: (spec) => `${spec.goal}/${spec.cooldownMs}`
})
const command = fc.record({
  verb: fc.constantFrom("approve", "approve", "hold"),
  target: fc.oneof({ weight: 8, arbitrary: fc.constant("alpha") }, { weight: 1, arbitrary: fc.constantFrom("beta", "gamma") }),
  reviewer: fc.constantFrom("ada", "grace"),
  pick: fc.nat()
})

let ambiguous = 0
const started = Date.now()
await fc.assert(fc.asyncProperty(specs, command, (specs, command) => inWorkspace(async (directory) => {
  const runs = await prepare(directory, specs)
  const shared = namedBy(runs, command.target)
  const reached = await review(directory, runs, command)
  if (shared.length < 2) return await stillParked(directory, runs)
  // The goal was refused: every twin is still parked, and its id picks it.
  ambiguous++
  assert.equal(reached, undefined)
  const one = shared[command.pick % shared.length]
  assert.equal(await review(directory, runs, { ...command, target: one.id }), one)
  await stillParked(directory, runs)
})), { seed, numRuns, endOnFailure: true })
assert.ok(ambiguous >= numRuns / 5, `only ${ambiguous} of ${numRuns} cases reviewed a goal that parked runs share`)
console.log(`ok ${numRuns} generated sets of runs (seed ${seed}), ${ambiguous} with a goal that parked runs share: a review by goal reached the one parked run it names or none (${Date.now() - started} ms)`)
