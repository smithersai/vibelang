// Proof of the `convert-repo` work package (features 14 and 5; design 14, feature 14): the "Convert my repo" issue
// form, payloadFromIssue, and the durable conversion flow in .smithers/flows/convert-repo. It runs the package's
// validation commands, then converts the fixture repository itself, outside the tests: flow.ts executed twice on the
// in-memory engine (the second execution resumes) with the scripted agent, and once more on an elizaOS URL, which
// must be refused. The run directory is copied (paths scrubbed) to artifacts/lang-kit/convert-repo/run/. Everything
// recorded here really ran; what could not run is in notRun. Exits non-zero when a check fails.
import { spawnSync } from "node:child_process"
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { pathToFileURL } from "node:url"
import { artifactDir, ROOT, runCommand, runNodeTests, scrub, writeArtifact, writeProof } from "./lib.mjs"

const ID = "convert-repo"
const FLOW = join(ROOT, ".smithers/flows/convert-repo")
const render = (values) => Object.entries(values).map(([label, value]) => `### ${label}\n\n${value}`).join("\n\n") + "\n"
// The GitHub `issues` event as GitHub sends it (with its top-level `repository` object), its issue body replaced.
const GITHUB_EVENT = JSON.parse(readFileSync(join(FLOW, "test/fixtures/github/issues-labeled.json"), "utf8"))
const issueEvent = (values) => ({ ...GITHUB_EVENT, issue: { ...GITHUB_EVENT.issue, body: render(values) } })
const hasJj = spawnSync("jj", ["--version"]).status === 0
const jjWhy = "jj is not installed on this host; Record commits to a bookmark with jj"

/** The two real repositories the kit was built from, converted from an issue event over https with their own test commands. */
const REAL = {
  tweet: { Repository: "https://github.com/roninjin10/fucorytweetlang", Goal: "Compose, judge and schedule posts on X from shower thoughts.", Slice: "schedule", "Test command": "npm test" },
  // eth-lang's `npm test` also runs its e2e suites, which compile Solidity and Vyper; this machine runs no solc or vyper.
  eth: { Repository: "https://github.com/evmts/eth-lang", Goal: "Contracts and the object types of an Ethereum chain, with their ontology.", Slice: "ontology", "Test command": "npm run test:unit" },
}

/** flow.ts on the in-memory engine with its own step implementations (Record skipped without jj), twice; one execution per process, because Effect reads CONVERT_* once. */
async function executeTwice(request, runs, ids) {
  const smithersRequire = createRequire(join(ROOT, ".smithers/package.json"))
  const steps = await import(pathToFileURL(join(FLOW, "steps/index.mjs")).href)
  const [inProcess, flow, effect] = await Promise.all([
    import(pathToFileURL(join(ROOT, ".smithers/flows/in-process.ts")).href),
    import(pathToFileURL(join(FLOW, "flow.ts")).href),
    import(pathToFileURL(smithersRequire.resolve("effect")).href),
  ])
  const { Effect, Exit, Cause, Layer } = effect
  const recordLayer = hasJj ? flow.implementations.Record : flow.Record.toLayer((p) => Effect.promise(async () => {
    const outcome = await steps.skipStep("record", p, { runs }, jjWhy)
    return { step: outcome.step, resumed: outcome.resumed, summary: outcome.summary }
  }), { implementationVersion: flow.implementationVersion })
  const i = flow.implementations
  const layer = Layer.mergeAll(i.ReadRepo, i.DraftOntology, i.Gate, i.Scaffold, i.PortSlice, i.Verify, recordLayer, i.Report)
  const out = []
  for (const id of ids) {
    const started = Date.now()
    const exit = await inProcess.execute(flow.default, layer, request, id)
    out.push(Exit.isSuccess(exit) ? { exit: "success", value: exit.value, ms: Date.now() - started } : { exit: "failure", cause: Cause.pretty(exit.cause).split("\n")[0], ms: Date.now() - started })
  }
  return out
}

// Child mode: one real repository, from its issue event, in a process of its own (CONVERT_AGENT and CONVERT_RUNS set by the parent).
if (process.argv[2] === "--real") {
  const name = process.argv[3]
  const [first, resumed] = await executeTwice(issueEvent(REAL[name]), process.env.CONVERT_RUNS, [`convert-repo-proof-${name}-1`, `convert-repo-proof-${name}-2`])
  process.stdout.write(JSON.stringify({ first, resumed }) + "\n")
  process.exit(0)
}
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
const durableHost = record(runNodeTests([".smithers/flows/test/durable-host.test.mjs"]))
check("node --test .smithers/flows/test/durable-host.test.mjs: the durable host discovers convert-repo among every flow", durableHost.exit === 0 && durableHost.counts.fail === 0)
const provenance = record(runCommand("node docs/tools/check-public-provenance.mjs"))
check("node docs/tools/check-public-provenance.mjs exits 0", provenance.exit === 0)
const publicText = ["/.github/ISSUE_TEMPLATE/convert-my-repo.yml", "/.smithers/flows/convert-repo/README.md"].map((p) => readFileSync(ROOT + p, "utf8"))
check("the issue form and the flow README say 'a durable conversion flow' and never 'Smithers flow'", publicText.every((t) => /a durable conversion flow/i.test(t) && !/smithers flow/i.test(t)) && !/smithers|smthrs/i.test(publicText[0]))

// 2. payloadFromIssue on a rendered issue body, a body with a missing field, and elizaOS URLs.
const steps = await import(pathToFileURL(join(FLOW, "steps/index.mjs")).href)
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
const placeholders = { [fixture]: "<repo>/.smithers/flows/convert-repo/test/fixtures/chat-client", [scratch]: "<scratch>" }
const clean = (text) => scrub(text, placeholders)

let execution
try {
  const [first, resumed] = await executeTwice(payload, runs, ["convert-repo-proof-1", "convert-repo-proof-2"])
  const [refused] = await executeTwice(eliza, runs, ["convert-repo-proof-eliza"])
  if (refused.cause) refused.cause = clean(refused.cause)
  execution = { engine: "in-memory (.smithers/flows/in-process.ts)", status: "executed", record: hasJj ? "jj" : `skipped: ${jjWhy}`, first, resumed, refused }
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
copyText(p.diff, "port.diff")
copyText(join(runDir, "agent-calls.log"), "agent-calls.log")
const inventory = existsSync(p.inventory) ? JSON.parse(readFileSync(p.inventory, "utf8")) : undefined
const gate = existsSync(p.gate) ? JSON.parse(readFileSync(p.gate, "utf8")) : undefined
const skill = readFileSync(join(ROOT, "packages/lang-skill/skills/codebase-to-language/SKILL.md"), "utf8")
check("run/ holds inventory.json, the DraftOntology prompt, the drafted language.ts, every step's outcome and report.md",
  ["run/inventory.json", "run/prompts/draft-ontology.1.md", "run/language.ts", "run/report.md", ...steps.STEPS.map((s) => `run/outcomes/${s}.json`)].every((f) => artifacts.includes(`artifacts/lang-kit/${ID}/${f}`)))
check("the DraftOntology prompt starts with the full codebase-to-language skill", existsSync(p.prompt("draft-ontology", 1)) && readFileSync(p.prompt("draft-ontology", 1), "utf8").startsWith(skill.trimEnd()))
check("the gate rejected draft 1 with LK03xx codes and accepted draft 2", gate?.accepted === 2 && gate.attempts[0].codes.every((c) => /^LK03\d\d$/.test(c)) && gate.attempts[0].codes.length > 0)

// 5. The trigger's event on the durable host: `bun .smithers/flows/host.ts convert-repo` reads the issue event from
// GITHUB_EVENT_PATH and runs the flow's own layer (Record included) in a durable store, which `smthrs runs list` reads.
const origin = join(scratch, "origin/chat-client")
cpSync(fixture, origin, { recursive: true })
for (const args of [["init", "-q"], ["add", "."], ["-c", "user.name=convert", "-c", "user.email=convert@example.com", "commit", "-qm", "chat client"]]) spawnSync("git", args, { cwd: origin })
const eventFile = join(scratch, "event.json")
writeFileSync(eventFile, JSON.stringify(issueEvent({ Repository: `file://${origin}`, Goal: "Declare support threads, on the durable host.", Slice: "threads", "Test command": "node --test test/*.test.mjs" })))
check("the issue events here are GitHub issues events as GitHub sends them, with the top-level repository object", typeof JSON.parse(readFileSync(eventFile, "utf8")).repository?.full_name === "string")
const durableRuns = join(scratch, "durable-runs"), durableRoot = join(scratch, "durable-project")
const durableEnv = { CONVERT_AGENT: `CONVERT_SCENARIO=good sh '${join(FLOW, "test/fixtures/agent/agent.sh")}'`, CONVERT_RUNS: durableRuns, GITHUB_EVENT_PATH: eventFile }
const host = record(runCommand(`bun .smithers/flows/host.ts convert-repo --root ${JSON.stringify(durableRoot)}`, { env: durableEnv }), "GITHUB_EVENT_PATH=<event.json> bun .smithers/flows/host.ts convert-repo --root <scratch>/durable-project")
const cliManifest = join(ROOT, ".smithers/node_modules/@smthrs/cli/package.json")
const cliBin = JSON.parse(readFileSync(cliManifest, "utf8")).bin
const listed = record(runCommand(`${JSON.stringify(process.execPath)} ${JSON.stringify(join(dirname(cliManifest), typeof cliBin === "string" ? cliBin : cliBin.smthrs))} runs list --root ${JSON.stringify(durableRoot)} --format json`), "smthrs runs list --root <scratch>/durable-project --format json")
const durableRun = steps.runPaths(steps.runDirectory(steps.payloadFromEvent(JSON.parse(readFileSync(eventFile, "utf8"))), { runs: durableRuns }))
let listedRuns = []
try {
  listedRuns = JSON.parse(listed.stdout).items.map(({ flowId, status }) => ({ flowId, status }))
} catch {}
const durable = {
  command: "GITHUB_EVENT_PATH=<event.json> bun .smithers/flows/host.ts convert-repo --root <scratch>/durable-project",
  layer: "the flow's own (Record included)",
  exit: host.exit,
  error: clean(host.stderr.trim().split("\n").filter((l) => l.startsWith("convert-repo:")).join("\n")),
  finished: steps.STEPS.filter((step) => existsSync(durableRun.outcome(step))),
  runsList: listedRuns,
}
check(hasJj ? "the durable host runs the issue event through every step" : "the durable host runs the issue event through Verify and stops at Record, which needs jj; smthrs runs list shows the failed run",
  hasJj ? host.exit === 0 && durable.finished.length === steps.STEPS.length
    : host.exit === 1 && /"step":"record","message":"Record needs jj/.test(durable.error) && durable.finished.join() === steps.STEPS.slice(0, steps.STEPS.indexOf("record")).join() && JSON.stringify(listedRuns) === JSON.stringify([{ flowId: "convert-repo", status: "failed" }]))

// 6. The two real repositories, cloned over https from an issue event, their dependencies installed, their own test
// commands as the baseline and the PortSlice gate. The agent is scripted (test/fixtures/agent/real/agent.sh): its
// drafts were written for these repositories and its ports are the kit's fixtures, so no code of theirs is ported.
const real = {}
for (const name of Object.keys(REAL)) {
  const realRuns = join(scratch, `real-${name}`)
  const child = runCommand(`${JSON.stringify(process.execPath)} scripts/lang-kit/proof/convert-repo.mjs --real ${name}`, { env: { CONVERT_AGENT: `CONVERT_SCENARIO=${name} sh '${join(FLOW, "test/fixtures/agent/real/agent.sh")}'`, CONVERT_RUNS: realRuns }, timeout: 40 * 60_000 })
  commands.push({ command: `node scripts/lang-kit/proof/convert-repo.mjs --real ${name}`, exit: child.exit })
  let result
  try {
    result = JSON.parse(child.stdout.trim().split("\n").at(-1))
  } catch {
    result = { error: clean(firstLines(child.stdout + child.stderr, 10)) }
  }
  const rp = steps.runPaths(steps.runDirectory(steps.requestPayload(issueEvent(REAL[name])), { runs: realRuns }))
  const realClean = (text) => scrub(text, { [rp.run]: `<scratch>/${name}`, [scratch]: "<scratch>" })
  const read = (f) => (existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : undefined)
  const inv = read(rp.inventory), port = read(rp.port), verified = read(rp.verify), gateJson = read(rp.gate)
  for (const [from, to] of [[rp.report, "report.md"], [rp.diff, "port.diff"], [rp.log("install"), "logs/install.log"], [rp.log("baseline-test"), "logs/baseline-test.log"]]) {
    if (existsSync(from)) artifacts.push(writeArtifact(ID, `real/${name}/${to}`, realClean(readFileSync(from, "utf8"))))
  }
  for (const step of steps.STEPS) if (existsSync(rp.outcome(step))) artifacts.push(writeArtifact(ID, `real/${name}/outcomes/${step}.json`, realClean(readFileSync(rp.outcome(step), "utf8"))))
  real[name] = {
    issue: REAL[name],
    first: result.first ?? result,
    resumed: result.resumed,
    acquired: inv?.acquired,
    files: inv?.files,
    install: inv?.install,
    baseline: inv?.baseline,
    testFiles: inv?.tests?.length,
    gate: gateJson && { accepted: gateJson.accepted, language: gateJson.language },
    port: port && { accepted: port.accepted, ontologyKept: port.attempts.at(-1).ontologyKept, testExit: port.attempts.at(-1).testExit, unchangedTests: port.attempts.at(-1).unchangedTests, sources: port.attempts.at(-1).sources },
    verify: verified && verified.scripts.map(({ script, exit }) => ({ script, exit })),
  }
  check(`${name}: ${REAL[name].Repository} cloned over https from an issue event, \`${inv?.install?.command}\` and \`${REAL[name]["Test command"]}\` exit 0, every step succeeds and a second execution resumes`,
    result.first?.exit === "success" && result.resumed?.exit === "success" && result.resumed.value.resumed === true && inv?.acquired === "cloned" && inv.install.exit === 0 && inv.baseline.exit === 0 && port?.attempts.at(-1).ontologyKept === true && verified?.ok === true)
}

rmSync(scratch, { recursive: true, force: true })

const flowBytes = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.name === "test" || e.name === "node_modules" ? [] : e.isDirectory() ? flowBytes(join(dir, e.name)) : /\.(mjs|ts)$/.test(e.name) ? [statSync(join(dir, e.name)).size] : [])
const proof = {
  id: ID,
  features: [14, 5],
  commands,
  tests: { files: 4, pass: tests.counts.pass + runners.counts.pass + durableHost.counts.pass, fail: tests.counts.fail + runners.counts.fail + durableHost.counts.fail, skipped: [...tests.counts.skipped, ...runners.counts.skipped, ...durableHost.counts.skipped] },
  convertTests: { command: `node --test ${STEPS_TEST} ${FLOW_TEST}`, exit: tests.exit, ...tests.counts },
  sourceBytes: {},
  sourceBytesNote: `No kit package is touched. The flow's own source (.smithers/flows/convert-repo, tests excluded) is ${flowBytes(FLOW).reduce((a, b) => a + b, 0)} bytes; it is not an npm package.`,
  smithersInstall: smithersInstallOutcome,
  flow: { file: ".smithers/flows/convert-repo/flow.ts", execution: JSON.parse(clean(JSON.stringify(execution))), durable: JSON.parse(clean(JSON.stringify(durable))) },
  realRepositories: JSON.parse(clean(JSON.stringify(real))),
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
    { feature: 14, status: "prototype", reduced: [
      "executed on the in-memory engine, and on the local durable host (host.ts) up to Record; the hosted engine, the Record step's commit (no jj) and opening the pull request are not run",
      "the agents are scripted (test/fixtures/agent/agent.sh, test/fixtures/agent/real/agent.sh): the real repositories' ports are the kit's own fixture languages, so no code of theirs is ported and the PortSlice test run shows only that the copy is intact (the report says so)",
      "the flow accepts a GitHub issues event as GitHub sends it (test/fixtures/github/issues-labeled.json, top-level repository object included), from GITHUB_EVENT_PATH on the durable host and on the in-memory engine; that the hosted engine delivers exactly that shape for issue.labeled:convert-request is not verified here",
      "the repository's own code (its tests and the dependencies they load) runs on the host that runs the flow; CONVERT_SANDBOX_HOST is declared, not verified",
    ] },
    { feature: 5, status: "full", reduced: ["the codebase-to-language skill is used verbatim as the head of the DraftOntology prompt; no live measurement of how well an agent follows it"] },
  ],
  checks,
  contractChanges: [
    { path: ".smithers/flows/test/durable-host.test.mjs", change: "\"smthrs discovers every flow\" now expects the 18 flow ids the durable host lists, convert-repo among them.", why: "The assertion was stale before this package (it expected 10 ids while the host listed checks/review, issue/poc, issue/repro, pr-triage, sandbox-auth, uphill and wiki as well); it now passes.", blocking: false },
    { path: ".smithers/flows/host.ts", change: "convert-repo is a registered flow: `bun .smithers/flows/host.ts convert-repo [--memory] --data <payload or issue event>` runs it, and without --data it reads the event from GITHUB_EVENT_PATH.", why: "So the trigger's event reaches a durable run; test/flow.test.mjs runs it on the durable host.", blocking: false },
    { path: ".smithers/flows/convert-repo/flow.ts", change: "The payload is the request payload or the GitHub issues event (issue, label, and repository as the payload's URL string or the event's repository object) as optional fields of one struct; every step resolves it with requestPayload.", why: "A factory trigger starts its flow with the event itself; the payload-only schema could not take it.", blocking: false },
  ],
  needsMaintainerReview: [
    { path: ".smithers/FACTORY.ts", what: "New S.Flow convertRepo (flow convert-repo, not featured), added to factory.flows, and the trigger \"issue.labeled:convert-request\" -> convert-repo next to issue.labeled:todo. .smithers/factory.json was re-projected with `bun .smithers/scripts/project-factory.ts --write` (one flow row, one trigger row; home.json unchanged); --check passes." },
    { path: ".smithers/FACTORY.ts (issue.opened)", what: "issue.opened still sends every new issue, a convert request included (it is opened before it is labelled), to the issue/repro flow. Whether issue/repro should skip issues labelled convert-request is a maintainer decision (design 17, question 14); issue/repro was not edited." },
    { path: ".smithers/flows/convert-repo (host safety)", what: "A conversion runs the named repository's tests and the dependencies they load on the host that runs the flow. The test command is restricted to one plain command line and installs skip lifecycle scripts, but only a sandboxed host contains the repository's own code; whether every conversion must run in one, and how the host proves it, is a maintainer decision." },
    { path: ".smithers/flows/convert-repo/**", what: "The new flow (flow.ts, steps/*.mjs, README.md, tests and fixtures). Prototype: run on the in-memory engine and on the local durable host up to Record; not on the hosted engine." },
    { path: ".github/ISSUE_TEMPLATE/convert-my-repo.yml", what: "New issue form (Repository, Goal, Slice, Test command; label convert-request). The label convert-request must exist on GitHub for the trigger to fire." },
    { path: "PACKAGE.ts", what: "New target lang-kit-convert-flow (node --test the two convert-repo test files; data: the flow, in-process.ts, host.ts, .smithers package.json and bun.lock, the issue form, create-vibelang, templates/lang, the twelve kit packages with their lockfiles, packages/runtime/src/**, scripts/lang-kit/**; timeout 10m). It needs `cd .smithers && bun install --frozen-lockfile` and `sh scripts/lang-kit/install.sh --runtime` where it runs." },
    { path: "scripts/test-runners.test.mjs", what: "Two rows, one per convert-repo test file, pointing at PACKAGE.ts." },
  ],
  notRun: [
    { check: "the flow under the hosted engine", reason: "the hosted engine cannot run here; flow.ts was executed on the in-memory engine and on the local durable host (.smithers/flows/host.ts) instead" },
    { check: "the Record step's commit to a bookmark", reason: hasJj ? "jj is installed; Record ran" : "jj is not installed on this machine (`jj --version` fails); Record was replaced by skipStep, which records it as skipped, and its refusal without jj is asserted in steps.test.mjs" },
    { check: "opening the pull request", reason: "the flow never pushes and opens no PR by design; the host opens it from the bookmark, and agents never open PRs here" },
    { check: "a live agent for DraftOntology and PortSlice, and so a port of the repository's own code", reason: "no live model calls on this machine; the tests and this proof use scripted agents, whose ports for the real repositories are the kit's fixture languages" },
    { check: "cloning over ssh", reason: "https (realRepositories) and file:// clones ran; an ssh clone needs this machine's credentials, which the flow is not given" },
    { check: "smthrs target //:lang-kit-convert-flow", reason: "smthrs targets do not run here; the target's command was run directly" },
  ],
}
proof.ok = problems.length === 0
if (problems.length) proof.problems = problems
writeProof(ID, JSON.parse(clean(JSON.stringify(proof))))
process.stderr.write(problems.length ? `proof convert-repo: ${problems.length} problem(s)\n${problems.map((x) => `  - ${x}`).join("\n")}\n` : "proof convert-repo: ok\n")
process.exitCode = problems.length ? 1 : 0
