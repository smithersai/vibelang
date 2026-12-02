// flow.ts itself, executed on the in-memory engine (.smithers/flows/in-process.ts) with the scripted agent and a
// Record step that records itself as skipped (Record needs jj). Needs `cd .smithers && bun install
// --frozen-lockfile` and the kit install (`sh scripts/lang-kit/install.sh --runtime`); when the engine or the flow
// cannot be imported, the tests skip with the import error.
import assert from "node:assert/strict"
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { after, test } from "node:test"
import { fileURLToPath } from "node:url"
import { runDirectory, runPaths, skipStep, STEPS } from "../steps/index.mjs"

const here = path.dirname(fileURLToPath(import.meta.url))
const smithers = path.resolve(here, "../../..")
const fixture = path.join(here, "fixtures/chat-client")
const agentScript = path.join(here, "fixtures/agent/agent.sh")

let engine
try {
  const [inProcess, flow, effect] = await Promise.all([
    import(path.join(smithers, "flows/in-process.ts")),
    import(path.join(smithers, "flows/convert-repo/flow.ts")),
    import("effect"),
  ])
  engine = { execute: inProcess.execute, flow, Effect: effect.Effect, Exit: effect.Exit, Layer: effect.Layer, Cause: effect.Cause }
} catch (error) {
  engine = { error: `the in-memory engine or flow.ts did not import: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}` }
}
const skip = engine.error ?? false

// Effect reads the environment once per process (its default ConfigProvider is a snapshot of process.env), so the
// settings are fixed here, before the first execution, and each test uses its own payload and so its own run directory.
const runs = realpathSync(mkdtempSync(path.join(os.tmpdir(), "convert-flow-")))
after(() => rmSync(runs, { recursive: true, force: true }))
process.env.CONVERT_AGENT = `CONVERT_SCENARIO=repair sh '${agentScript}'`
process.env.CONVERT_RUNS = runs
delete process.env.CONVERT_SANDBOX_HOST
const runOf = (payload) => runPaths(runDirectory(payload, { runs }))

/** The flow's own layer with Record replaced: it records itself as skipped, because Record needs jj. */
function implementations() {
  const { flow, Effect, Layer } = engine
  const { implementations: steps, Record, implementationVersion } = flow
  const noRecord = Record.toLayer((payload) => Effect.promise(async () => {
    const outcome = await skipStep("record", payload, { runs }, "the test host commits nothing (Record needs jj)")
    return { step: outcome.step, resumed: outcome.resumed, summary: outcome.summary }
  }), { implementationVersion })
  return Layer.mergeAll(steps.ReadRepo, steps.DraftOntology, steps.Gate, steps.Scaffold, steps.PortSlice, steps.Verify, noRecord, steps.Report)
}

const payload = { repository: fixture, goal: "Declare support threads and the turns sent to a model provider.", slice: "threads", testCommand: "node --test test/*.test.mjs" }

test("flow.ts executes on the in-memory engine: every step's outcome, the report, and a resumed second execution", { skip }, async () => {
  const { execute, flow, Exit, Cause } = engine
  const first = await execute(flow.default, implementations(), payload, "convert-repo-test-1")
  assert.ok(Exit.isSuccess(first), Exit.isFailure(first) ? Cause.pretty(first.cause) : "")
  assert.deepEqual(first.value, { step: "report", resumed: false, summary: "report.md and explainer.html written (3 forms, 1 example)" })

  const run = runOf(payload)
  const outcomes = Object.fromEntries(STEPS.map((step) => [step, JSON.parse(readFileSync(run.outcome(step), "utf8"))]))
  assert.deepEqual(Object.keys(outcomes), STEPS)
  assert.match(outcomes.gate.summary, /^draft 2 accepted: chatops/)
  assert.equal(outcomes.record.summary, "skipped: the test host commits nothing (Record needs jj)")
  for (const file of [run.inventory, run.prompt("draft-ontology", 1), run.accepted, run.gate, run.port, run.verify, run.explainer, run.report]) assert.ok(existsSync(file), file)
  const report = readFileSync(run.report, "utf8")
  assert.match(report, /^# chatops: a language for /)
  assert.match(report, /Recorded: skipped: the test host commits nothing/)
  const calls = readFileSync(path.join(run.run, "agent-calls.log"), "utf8")
  assert.equal(calls, "draft-ontology 1\ndraft-ontology 2\nport-slice 1\n")

  const second = await execute(flow.default, implementations(), payload, "convert-repo-test-2")
  assert.ok(Exit.isSuccess(second), Exit.isFailure(second) ? Cause.pretty(second.cause) : "")
  assert.deepEqual(second.value, { step: "report", resumed: true, summary: "report.md and explainer.html written (3 forms, 1 example)" })
  assert.equal(readFileSync(path.join(run.run, "agent-calls.log"), "utf8"), calls, "the resumed execution called no agent")
})

test("the executed flow refuses an elizaOS repository in ReadRepo", { skip }, async () => {
  const { execute, flow, Exit, Cause } = engine
  const eliza = { ...payload, repository: "https://github.com/elizaOS/eliza" }
  const exit = await execute(flow.default, implementations(), eliza, "convert-repo-test-eliza")
  assert.ok(Exit.isFailure(exit), "the run fails")
  const text = Cause.pretty(exit.cause)
  assert.match(text, /StepFailed/)
  assert.match(text, /refused: https:\/\/github\.com\/elizaOS\/eliza names elizaOS/)
  const run = runOf(eliza)
  assert.ok(existsSync(run.run), "ReadRepo ran in the run directory")
  assert.equal(existsSync(run.repo), false, "nothing was fetched")
  assert.equal(existsSync(run.outcome("read-repo")), false)
})
