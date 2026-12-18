// Property: a run id names that run and no other. A goal is free text, so a
// later run can take an earlier run's printed id as its goal. A review that
// names a stored run's id reaches that run when it is parked and is refused
// when it has finished; it never falls through to a run with that goal.
//
// fast-check generates the runs (each goal is a word or the id of an earlier
// run; parked, held or approved) and the review (by the id of one of them, or
// by a goal). Run `bun run build` first.
import assert from "node:assert/strict"
import * as fc from "fast-check"
import { inWorkspace, namedBy, numRuns, prepare, review, seed, stillParked } from "./in-process.mjs"

const state = fc.constantFrom("parked", "parked", "held", "approved")
const first = fc.record({ goal: fc.constant("alpha"), cooldownMs: fc.integer({ min: 1, max: 3 }), state })
const later = fc.record({
  goal: fc.oneof({ weight: 4, arbitrary: fc.record({ idOf: fc.nat(1) }) }, { weight: 1, arbitrary: fc.constant("alpha") }),
  cooldownMs: fc.integer({ min: 4, max: 6 }),
  state: fc.constantFrom("parked", "parked", "parked", "held")
})
const specs = fc.tuple(first, fc.uniqueArray(later, { minLength: 1, maxLength: 2, selector: (spec) => spec.cooldownMs })).map(([first, later]) => [first, ...later])
const command = fc.record({
  verb: fc.constantFrom("approve", "approve", "hold"),
  // The id of one of the runs, most often the first; now and then a goal.
  target: fc.oneof({ weight: 5, arbitrary: fc.record({ idOf: fc.constantFrom(0, 0, 0, 1, 2) }) }, { weight: 1, arbitrary: fc.constant("alpha") }),
  reviewer: fc.constantFrom("ada", "grace")
})

let late = 0
const started = Date.now()
await fc.assert(fc.asyncProperty(specs, command, (specs, command) => inWorkspace(async (directory) => {
  const runs = await prepare(directory, specs)
  const target = typeof command.target === "string" ? command.target : runs[command.target.idOf % runs.length].id
  const byGoal = runs.filter((run) => run.goal === target && run.state === "parked")
  const finished = runs.some((run) => run.id === target && run.state !== "parked")
  // The case that published another run: the id of a finished run that a
  // parked run has as its goal.
  if (finished && byGoal.length > 0) {
    late++
    assert.deepEqual(namedBy(runs, target), [])
  }
  await review(directory, runs, { ...command, target })
  await stillParked(directory, runs)
})), { seed, numRuns, endOnFailure: true })
assert.ok(late >= numRuns / 10, `only ${late} of ${numRuns} cases reviewed a finished run's id that a parked run has as its goal`)
console.log(`ok ${numRuns} generated sets of runs (seed ${seed}), ${late} reviewing a finished run's id that a parked run has as its goal: an id reached its own run or none (${Date.now() - started} ms)`)
