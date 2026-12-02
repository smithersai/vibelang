// Proof of the `convert-repo` work package (features 14 and 5; design 14, feature 14): the "Convert my repo" issue
// form, payloadFromIssue, and the durable conversion flow in .smithers/flows/convert-repo. It runs the package's
// validation commands, then converts the fixture repository itself, outside the tests: flow.ts executed twice on the
// in-memory engine (the second execution resumes) with the scripted agent, and once more on an elizaOS URL, which
// must be refused. The run directory is copied (paths scrubbed) to artifacts/lang-kit/convert-repo/run/. Everything
// recorded here really ran; what could not run is in notRun. Exits non-zero when a check fails.
import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { artifactDir, ROOT, runCommand, runNodeTests, scrub, writeArtifact, writeProof } from "./lib.mjs"

const ID = "convert-repo"
const FLOW = join(ROOT, ".smithers/flows/convert-repo")
const commands = [], problems = [], checks = {}
const record = (r, label = r.command) => (commands.push({ command: scrub(label), exit: r.exit }), r)
const check = (name, ok) => {
  checks[name] = ok
  if (!ok) problems.push(`check failed: ${name}`)
  return ok
}
const firstLines = (text, n = 6) => scrub(text).trim().split("\n").slice(-n).join("\n")
const STEPS_TEST = ".smithers/flows/convert-repo/test/steps.test.mjs"
const FLOW_TEST = ".smithers/flows/convert-repo/test/flow.test.mjs"

// 1. The validation commands of the plan entry, in order (this script is the last).
const install = record(runCommand("sh scripts/lang-kit/install.sh --runtime"))
check("install.sh --runtime exits 0", install.exit === 0)
const smithersInstall = record(runCommand("cd .smithers && bun install --frozen-lockfile"))
const smithersInstallOutcome = { command: "cd .smithers && bun install --frozen-lockfile", exit: smithersInstall.exit, ...(smithersInstall.exit === 0 ? {} : { error: firstLines(smithersInstall.stdout + smithersInstall.stderr) }) }
const tests = record(runNodeTests([STEPS_TEST, FLOW_TEST]))
check(`node --test ${STEPS_TEST} ${FLOW_TEST}: no failure`, tests.exit === 0 && tests.counts.fail === 0 && tests.counts.tests >= 18)
const projector = record(runCommand("bun .smithers/scripts/project-factory.ts --check"))
check("bun .smithers/scripts/project-factory.ts --check exits 0", projector.exit === 0)
const docsInstall = record(runCommand("cd docs/tools && bun install --frozen-lockfile"), "(cd docs/tools && bun install --frozen-lockfile)")
const runners = record(runNodeTests(["scripts/test-runners.test.mjs"]))
check("docs/tools install and node --test scripts/test-runners.test.mjs pass", docsInstall.exit === 0 && runners.exit === 0 && runners.counts.fail === 0)
const provenance = record(runCommand("node docs/tools/check-public-provenance.mjs"))
check("node docs/tools/check-public-provenance.mjs exits 0", provenance.exit === 0)
const publicText = ["/.github/ISSUE_TEMPLATE/convert-my-repo.yml", "/.smithers/flows/convert-repo/README.md"].map((p) => readFileSync(ROOT + p, "utf8"))
check("the issue form and the flow README say 'a durable conversion flow' and never 'Smithers flow'", publicText.every((t) => /a durable conversion flow/i.test(t) && !/smithers flow/i.test(t)) && !/smithers|smthrs/i.test(publicText[0]))

// 2. payloadFromIssue on a rendered issue body, a body with a missing field, and elizaOS URLs.
const steps = await import(pathToFileURL(join(FLOW, "steps/index.mjs")).href)
const render = (values) => Object.entries(values).map(([label, value]) => `### ${label}\n\n${value}`).join("\n\n") + "\n"
const sample = { Repository: "https://github.com/example/chat-client", Goal: "Declare support threads and the turns sent to a model provider.", Slice: "threads", "Test command": "npm test" }
const { Slice: _slice, ...withoutSlice } = sample
const payloadCases = {
  rendered: { body: render(sample) },
  missingField: { body: render(withoutSlice) },
  noResponse: { body: render({ ...sample, "Test command": "_No response_" }) },
  elizaUrl: { body: render({ ...sample, Repository: "https://github.com/elizaOS/eliza" }) },
  elizaUrlInCloudflareSandbox: { body: render({ ...sample, Repository: "https://github.com/elizaOS/eliza" }), options: { sandbox: steps.SANDBOX_HOST } },
}
for (const c of Object.values(payloadCases)) c.result = steps.payloadFromIssue(c.body, c.options)
check("payloadFromIssue: the rendered body gives the payload", JSON.stringify(payloadCases.rendered.result) === JSON.stringify({ repository: sample.Repository, goal: sample.Goal, slice: "threads", testCommand: "npm test" }))
check("payloadFromIssue: a missing field is named", payloadCases.missingField.result.error === "missing field: Slice" && payloadCases.noResponse.result.error === "missing field: Test command")
check("payloadFromIssue: an elizaOS URL is refused, unless a Cloudflare Sandbox host is declared", /^refused: /.test(payloadCases.elizaUrl.result.error ?? "") && payloadCases.elizaUrlInCloudflareSandbox.result.repository === "https://github.com/elizaOS/eliza")
const manifestRefusal = steps.refusal({ repository: "https://github.com/example/chat", manifests: [{ path: "package.json", manifest: { name: "chat", dependencies: { "@elizaos/core": "1.0.0" } } }] })
check("refusal: a package.json naming @elizaos/ is refused", /^refused: package\.json \(@elizaos\/core\)/.test(manifestRefusal ?? ""))

// 3. The conversion itself: flow.ts on the in-memory engine, with the scripted agent ("repair": draft 1 is rejected).
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "convert-proof-")))
const runs = join(scratch, "runs")
const fixture = join(FLOW, "test/fixtures/chat-client")
const agent = `CONVERT_SCENARIO=repair sh '${join(FLOW, "test/fixtures/agent/agent.sh")}'`
process.env.CONVERT_AGENT = agent
process.env.CONVERT_RUNS = runs
delete process.env.CONVERT_SANDBOX_HOST
const payload = { repository: fixture, goal: "Declare support threads and the turns sent to a model provider.", slice: "threads", testCommand: "node --test test/*.test.mjs" }
const eliza = { ...payload, repository: "https://github.com/elizaOS/eliza" }
const hasJj = spawnSync("jj", ["--version"]).status === 0
const placeholders = { [fixture]: "<repo>/.smithers/flows/convert-repo/test/fixtures/chat-client", [scratch]: "<scratch>" }
const clean = (text) => scrub(text, placeholders)

let execution
try {
  const smithersRequire = createRequire(join(ROOT, ".smithers/package.json"))
  const [inProcess, flow, effect] = await Promise.all([
    import(pathToFileURL(join(ROOT, ".smithers/flows/in-process.ts")).href),
    import(pathToFileURL(join(FLOW, "flow.ts")).href),
    import(pathToFileURL(smithersRequire.resolve("effect")).href),
  ])
  const { Effect, Exit, Cause, Layer } = effect
  const why = "jj is not installed on this host; Record commits to a bookmark with jj"
  const recordLayer = hasJj ? flow.implementations.Record : flow.Record.toLayer((p) => Effect.promise(async () => {
    const outcome = await steps.skipStep("record", p, { runs }, why)
    return { step: outcome.step, resumed: outcome.resumed, summary: outcome.summary }
  }), { implementationVersion: flow.implementationVersion })
  const i = flow.implementations
  const layer = Layer.mergeAll(i.ReadRepo, i.DraftOntology, i.Gate, i.Scaffold, i.PortSlice, i.Verify, recordLayer, i.Report)
  const runOnce = async (p, id) => {
    const started = Date.now()
    const exit = await inProcess.execute(flow.default, layer, p, id)
    return Exit.isSuccess(exit) ? { exit: "success", value: exit.value, ms: Date.now() - started } : { exit: "failure", cause: clean(Cause.pretty(exit.cause)).split("\n")[0], ms: Date.now() - started }
  }
  const first = await runOnce(payload, "convert-repo-proof-1")
  const resumed = await runOnce(payload, "convert-repo-proof-2")
  const refused = await runOnce(eliza, "convert-repo-proof-eliza")
  execution = { engine: "in-memory (.smithers/flows/in-process.ts)", status: "executed", record: hasJj ? "jj" : `skipped: ${why}`, first, resumed, refused }
} catch (error) {
  // The engine or flow.ts did not import: run the same steps directly so the run directory still exists, and say so.
  const message = clean(error instanceof Error ? error.message.split("\n")[0] : String(error))
  const outcomes = []
  for (const step of steps.STEPS) {
    try {
      outcomes.push(step === "record" && !hasJj ? await steps.skipStep(step, payload, { runs }, "jj is not installed") : await steps.flowStep(step, payload, { runs, agent }))
    } catch (e) {
      outcomes.push({ step, error: clean(String(e)) })
      break
    }
  }
  execution = { engine: "none", status: `declared, not executed: ${message}`, stepsRunDirectly: outcomes }
}
const executed = execution.status === "executed"
check("flow.ts executed on the in-memory engine", executed)
if (executed) {
  check("first execution succeeds with Report as its last step", execution.first.exit === "success" && execution.first.value.step === "report" && execution.first.value.resumed === false)
  check("second execution resumes: success, every step resumed", execution.resumed.exit === "success" && execution.resumed.value.resumed === true)
  check("the elizaOS URL fails the run in ReadRepo with the refusal", execution.refused.exit === "failure" && /refused: https:\/\/github\.com\/elizaOS\/eliza names elizaOS/.test(execution.refused.cause))
}

// 4. The run directory, copied with its paths scrubbed.
const runDir = steps.runDirectory(payload, { runs })
const p = steps.runPaths(runDir)
rmSync(join(artifactDir(ID), "run"), { recursive: true, force: true })
const artifacts = []
const copyText = (from, to) => existsSync(from) && artifacts.push(writeArtifact(ID, `run/${to}`, clean(readFileSync(from, "utf8"))))
copyText(p.inventory, "inventory.json")
for (const f of existsSync(p.prompts) ? readdirSync(p.prompts).sort() : []) copyText(join(p.prompts, f), `prompts/${f}`)
copyText(p.accepted, "language.ts")
copyText(p.gate, "gate.json")
copyText(join(p.language, "language.ts"), "language/language.ts")
for (const f of ["src/index.vibe", "examples/support.chat", "README.md", "test/cases/support.golden.json", "generated/skills/chatops/SKILL.md", "generated/health.json"]) copyText(join(p.language, f), `language/${f}`)
copyText(p.port, "port.json")
copyText(p.verify, "verify.json")
for (const step of steps.STEPS) copyText(p.outcome(step), `outcomes/${step}.json`)
copyText(p.explainer, "explainer.html")
copyText(p.report, "report.md")
copyText(join(runDir, "agent-calls.log"), "agent-calls.log")
const inventory = existsSync(p.inventory) ? JSON.parse(readFileSync(p.inventory, "utf8")) : undefined
const gate = existsSync(p.gate) ? JSON.parse(readFileSync(p.gate, "utf8")) : undefined
const skill = readFileSync(join(ROOT, "packages/lang-skill/skills/codebase-to-language/SKILL.md"), "utf8")
check("run/ holds inventory.json, the DraftOntology prompt, the drafted language.ts, every step's outcome and report.md",
  ["run/inventory.json", "run/prompts/draft-ontology.1.md", "run/language.ts", "run/report.md", ...steps.STEPS.map((s) => `run/outcomes/${s}.json`)].every((f) => artifacts.includes(`artifacts/lang-kit/${ID}/${f}`)))
check("the DraftOntology prompt starts with the full codebase-to-language skill", existsSync(p.prompt("draft-ontology", 1)) && readFileSync(p.prompt("draft-ontology", 1), "utf8").startsWith(skill.trimEnd()))
check("the gate rejected draft 1 with LK03xx codes and accepted draft 2", gate?.accepted === 2 && gate.attempts[0].codes.every((c) => /^LK03\d\d$/.test(c)) && gate.attempts[0].codes.length > 0)
rmSync(scratch, { recursive: true, force: true })

const flowBytes = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.name === "test" || e.name === "node_modules" ? [] : e.isDirectory() ? flowBytes(join(dir, e.name)) : /\.(mjs|ts)$/.test(e.name) ? [statSync(join(dir, e.name)).size] : [])
const proof = {
  id: ID,
  features: [14, 5],
  commands,
  tests: { files: 3, pass: tests.counts.pass + runners.counts.pass, fail: tests.counts.fail + runners.counts.fail, skipped: [...tests.counts.skipped, ...runners.counts.skipped] },
  convertTests: { command: `node --test ${STEPS_TEST} ${FLOW_TEST}`, exit: tests.exit, ...tests.counts },
  sourceBytes: {},
  sourceBytesNote: `No kit package is touched. The flow's own source (.smithers/flows/convert-repo, tests excluded) is ${flowBytes(FLOW).reduce((a, b) => a + b, 0)} bytes; it is not an npm package.`,
  smithersInstall: smithersInstallOutcome,
  flow: { file: ".smithers/flows/convert-repo/flow.ts", execution: JSON.parse(clean(JSON.stringify(execution))) },
  payloadFromIssue: Object.fromEntries(Object.entries(payloadCases).map(([k, c]) => [k, { ...(c.options ? { options: c.options } : {}), result: c.result }])),
  refusals: {
    payloadFromIssue: payloadCases.elizaUrl.result.error,
    packageJson: manifestRefusal,
    executedFlow: executed ? execution.refused.cause : "not executed",
  },
  inventory: inventory && { files: inventory.files, counts: inventory.counts, parsers: inventory.parsers, entryPoints: inventory.entryPoints.length, tests: inventory.tests.length },
  gate: gate && { accepted: gate.accepted, attempts: gate.attempts.map(({ attempt, ok, stage, codes }) => ({ attempt, ok, stage, codes })) },
  factoryPatch: null,
  factoryProjection: "bun .smithers/scripts/project-factory.ts --write rewrote .smithers/factory.json (home.json unchanged); --check exits 0, so no factory.patch was needed",
  artifacts: [...artifacts, `artifacts/lang-kit/${ID}/proof.json`],
  languages: {
    tweet: "not applicable: the subject is a fixture repository (a chat client) converted to a new language, chatops",
    eth: "not applicable: the subject is a fixture repository (a chat client) converted to a new language, chatops",
  },
  featureStatus: [
    { feature: 14, status: "prototype", reduced: ["executed on the in-memory engine only; the hosted engine, the Record step's commit (no jj), opening the pull request and a live agent are not run", "the agent is scripted (fixtures/agent/agent.sh)", "the issue trigger has no form handler: the host maps an issue to the payload with payloadFromIssue"] },
    { feature: 5, status: "full", reduced: ["the codebase-to-language skill is used verbatim as the head of the DraftOntology prompt; no live measurement of how well an agent follows it"] },
  ],
  checks,
  contractChanges: [
    { path: ".smithers/flows/test/durable-host.test.mjs", change: "Add \"convert-repo\" to the flow ids expected by \"smthrs discovers every flow\" (line 54).", why: "The durable host discovers .smithers/flows/convert-repo/flow.ts. The assertion was already stale before this change (it expects 10 ids; the host lists 17, including checks/review, issue/poc, issue/repro, pr-triage, sandbox-auth, uphill and wiki), so it fails with or without this package; convert-repo is one more id it must list.", blocking: false },
    { path: ".smithers/flows/host.ts", change: "Optionally add convert-repo to RegisteredFlowName, loadBuiltinFlow and `known`, so `bun .smithers/flows/host.ts convert-repo --memory --data <json>` runs it.", why: "The host's CLI lists its flows by name; the flow runs through in-process.ts and the durable host's discovery without it.", blocking: false },
  ],
  needsMaintainerReview: [
    { path: ".smithers/FACTORY.ts", what: "New S.Flow convertRepo (flow convert-repo, not featured), added to factory.flows, and the trigger \"issue.labeled:convert-request\" -> convert-repo next to issue.labeled:todo. .smithers/factory.json was re-projected with `bun .smithers/scripts/project-factory.ts --write` (one flow row, one trigger row; home.json unchanged); --check passes." },
    { path: ".smithers/FACTORY.ts (issue.opened)", what: "issue.opened still sends every new issue, a convert request included (it is opened before it is labelled), to the issue/repro flow. Whether issue/repro should skip issues labelled convert-request is a maintainer decision (design 17, question 14); issue/repro was not edited." },
    { path: ".smithers/flows/convert-repo/**", what: "The new flow (flow.ts, steps/*.mjs, README.md, tests and fixtures). Prototype: in-memory engine only." },
    { path: ".github/ISSUE_TEMPLATE/convert-my-repo.yml", what: "New issue form (Repository, Goal, Slice, Test command; label convert-request). The label convert-request must exist on GitHub for the trigger to fire." },
    { path: "PACKAGE.ts", what: "New target lang-kit-convert-flow (node --test the two convert-repo test files; data: the flow, in-process.ts, host.ts, .smithers package.json and bun.lock, the issue form, create-vibelang, templates/lang, the twelve kit packages with their lockfiles, packages/runtime/src/**, scripts/lang-kit/**; timeout 10m). It needs `cd .smithers && bun install --frozen-lockfile` and `sh scripts/lang-kit/install.sh --runtime` where it runs." },
    { path: "scripts/test-runners.test.mjs", what: "Two rows, one per convert-repo test file, pointing at PACKAGE.ts." },
  ],
  notRun: [
    { check: "the flow under the hosted engine (or the local durable host, `smthrs flow start convert-repo`)", reason: "the hosted engine cannot run here; flow.ts was executed on the in-memory engine of .smithers/flows/in-process.ts instead" },
    { check: "the Record step's commit to a bookmark", reason: hasJj ? "jj is installed; Record ran" : "jj is not installed on this machine (`jj --version` fails); Record was replaced by skipStep, which records it as skipped, and its refusal without jj is asserted in steps.test.mjs" },
    { check: "opening the pull request", reason: "the flow never pushes and opens no PR by design; the host opens it from the bookmark, and agents never open PRs here" },
    { check: "a live agent for DraftOntology and PortSlice", reason: "no live model calls on this machine; the tests and this proof use the scripted agent test/fixtures/agent/agent.sh" },
    { check: "cloning a repository URL (ReadRepo's git clone path)", reason: "the fixture is a local directory; nothing is fetched from the network, and the elizaOS URLs are refused before any clone" },
    { check: "smthrs target //:lang-kit-convert-flow", reason: "smthrs targets do not run here; the target's command was run directly" },
    { check: ".smithers/flows/test/durable-host.test.mjs", reason: "not in this package's validation list; its flow-list assertion fails on this checkout before and after this change (see contractChanges)" },
  ],
}
proof.ok = problems.length === 0
if (problems.length) proof.problems = problems
writeProof(ID, JSON.parse(clean(JSON.stringify(proof))))
process.stderr.write(problems.length ? `proof convert-repo: ${problems.length} problem(s)\n${problems.map((x) => `  - ${x}`).join("\n")}\n` : "proof convert-repo: ok\n")
process.exitCode = problems.length ? 1 : 0
