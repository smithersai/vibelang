// The conversion flow's steps by name. Each reads and writes the run directory of its payload, so it runs as a step
// of flow.ts or alone, and an execution over a run directory that already holds a step's outcome skips that step.
import { mkdirSync } from "node:fs"
import { draftOntology, gate } from "./draft.mjs"
import { record, report } from "./finish.mjs"
import { portSlice, scaffold, verify } from "./language.mjs"
import { readRepo } from "./read-repo.mjs"
import { once, runDirectory, STEPS } from "./run.mjs"

export { payloadFromIssue, refusal, SANDBOX_HOST } from "./payload.mjs"
export { runDirectory, runPaths, STEPS } from "./run.mjs"

const implementations = {
  "read-repo": readRepo,
  "draft-ontology": draftOntology,
  gate,
  scaffold,
  "port-slice": portSlice,
  verify,
  record,
  report,
}

/**
 * Runs one step for a payload. `options`: `agent` (the agent command), `runs` (the directory holding run
 * directories), `run` (an explicit run directory), `sandbox` (the declared host; SANDBOX_HOST inside a Cloudflare
 * Sandbox). Returns the step's outcome, with `resumed: true` when it had already finished.
 */
export async function flowStep(step, payload, options = {}) {
  if (!STEPS.includes(step)) throw new Error(`unknown step ${step}; steps: ${STEPS.join(", ")}`)
  const run = options.run ?? runDirectory(payload, options)
  mkdirSync(run, { recursive: true })
  return once(step, run, (p) => implementations[step](payload, options, p))
}

/**
 * Records a step as finished without running it, with the reason, so later steps can run (a host without jj
 * replaces Record with this). Later steps and the report show it as skipped; nothing pretends it ran.
 */
export async function skipStep(step, payload, options = {}, why) {
  const run = options.run ?? runDirectory(payload, options)
  mkdirSync(run, { recursive: true })
  return once(step, run, () => ({ summary: `skipped: ${why}`, skipped: true }))
}
