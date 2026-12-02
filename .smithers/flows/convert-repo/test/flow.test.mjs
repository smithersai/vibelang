// flow.ts itself, executed on the in-memory engine (.smithers/flows/in-process.ts) with the scripted agent and a
// Record step that records itself as skipped (Record needs jj), from a payload and from the issue event the trigger
// delivers; and once on the durable host (`bun .smithers/flows/host.ts convert-repo`) with the flow's own layer.
// Needs `cd .smithers && bun install --frozen-lockfile` and the kit install (`sh scripts/lang-kit/install.sh
// --runtime`); when the engine or the flow cannot be imported, the tests skip with the import error.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { cpSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { after, test } from "node:test"
import { fileURLToPath } from "node:url"
import { payloadFromEvent, runDirectory, runPaths, skipStep, STEPS } from "../steps/index.mjs"
import { commandEnv } from "../steps/run.mjs"

const here = path.dirname(fileURLToPath(import.meta.url))
const smithers = path.resolve(here, "../../..")
const fixture = path.join(here, "fixtures/chat-client")
const agentScript = path.join(here, "fixtures/agent/agent.sh")
const githubEvent = path.join(here, "fixtures/github/issues-labeled.json")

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

/**
 * The fixture as a git repository (cloned through file:// as an https URL would be) and a labelled issue event naming
 * it: a GitHub `issues` webhook payload as GitHub sends it (fixtures/github/issues-labeled.json, with the top-level
 * `repository` object every such event and every GITHUB_EVENT_PATH file carries), its body and labels replaced.
 */
function issueEvent(goal, labels = ["convert-request"]) {
  const origin = path.join(runs, `origin-${labels.join("-") || "none"}`, "chat-client")
  if (!existsSync(origin)) {
    cpSync(fixture, origin, { recursive: true })
    for (const args of [["init", "-q"], ["add", "."], ["-c", "user.name=convert", "-c", "user.email=convert@example.com", "commit", "-qm", "chat client"]]) assert.equal(spawnSync("git", args, { cwd: origin }).status, 0)
  }
  const body = [["Repository", `file://${origin}`], ["Goal", goal], ["Slice", "threads"], ["Test command", "node --test test/*.test.mjs"]].map(([label, value]) => `### ${label}\n\n${value}`).join("\n\n")
  const event = JSON.parse(readFileSync(githubEvent, "utf8"))
  const label = (name) => ({ ...event.label, name })
  return { ...event, issue: { ...event.issue, body, labels: labels.map(label) }, label: labels[0] && label(labels[0]) }
}

test("the trigger's issue event starts the flow: payloadFromEvent in every step, the clone, and the report", { skip }, async () => {
  const { execute, flow, Exit, Cause } = engine
  const event = issueEvent("Declare support threads, from the trigger's event.")
  const exit = await execute(flow.default, implementations(), event, "convert-repo-test-event")
  assert.ok(Exit.isSuccess(exit), Exit.isFailure(exit) ? Cause.pretty(exit.cause) : "")
  assert.equal(exit.value.step, "report")
  const run = runOf(payloadFromEvent(event))
  for (const step of STEPS) assert.ok(existsSync(run.outcome(step)), step)
  assert.match(JSON.parse(readFileSync(run.outcome("read-repo"), "utf8")).summary, /^cloned /)
  assert.match(readFileSync(run.report, "utf8"), /^# chatops: a language for file:\/\//)

  const unlabelled = await execute(flow.default, implementations(), issueEvent("An issue that is not a convert request.", ["question"]), "convert-repo-test-unlabelled")
  assert.ok(Exit.isFailure(unlabelled))
  assert.match(Cause.pretty(unlabelled.cause), /issue #12 is not labelled convert-request/)
})

test("the durable host runs the flow's own layer from GITHUB_EVENT_PATH, and smthrs runs list reads the run", { skip }, async (t) => {
  const root = path.join(runs, "durable-project")
  const durableRuns = path.join(runs, "durable-runs")
  const event = path.join(runs, "durable-event.json")
  writeFileSync(event, JSON.stringify(issueEvent("Declare support threads, on the durable host.")))
  const env = commandEnv({ CONVERT_AGENT: `CONVERT_SCENARIO=good sh '${agentScript}'`, CONVERT_RUNS: durableRuns, GITHUB_EVENT_PATH: event })
  delete env.CONVERT_SANDBOX_HOST
  const host = spawnSync("bun", [path.join(smithers, "flows/host.ts"), "convert-repo", "--root", root], { env, encoding: "utf8", timeout: 600_000 })
  const run = runPaths(runDirectory(payloadFromEvent(JSON.parse(readFileSync(event, "utf8"))), { runs: durableRuns }))
  const hasJj = spawnSync("jj", ["--version"]).status === 0
  if (hasJj) {
    assert.equal(host.status, 0, host.stdout + host.stderr)
    for (const step of STEPS) assert.ok(existsSync(run.outcome(step)), step)
  } else {
    // Without jj the flow's own Record refuses, after every step before it finished durably.
    assert.equal(host.status, 1, host.stdout + host.stderr)
    assert.match(host.stderr, /convert-repo: \{"_tag":"StepFailed","step":"record","message":"Record needs jj/)
    for (const step of STEPS.slice(0, STEPS.indexOf("record"))) assert.ok(existsSync(run.outcome(step)), step)
    assert.equal(existsSync(run.outcome("record")), false)
  }
  const cli = path.join(smithers, "node_modules/@smthrs/cli/package.json")
  const { bin } = JSON.parse(readFileSync(cli, "utf8"))
  const listed = spawnSync(process.execPath, [path.join(path.dirname(cli), typeof bin === "string" ? bin : bin.smthrs), "runs", "list", "--root", root, "--format", "json"], { encoding: "utf8", env: commandEnv() })
  assert.equal(listed.status, 0, listed.stderr)
  assert.deepEqual(JSON.parse(listed.stdout).items.map(({ flowId, status }) => ({ flowId, status })), [{ flowId: "convert-repo", status: hasJj ? "completed" : "failed" }])
})
