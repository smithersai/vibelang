// Proof of the `replay` work package (feature 16, design 13 and 15.2): runs the plan's validation commands, then
// produces artifacts/lang-kit/replay/** from real runs: the runtime evidence (service-record.json), the command on a
// scratch copy of the tweet fixture through the real bin (replay.json, compose.replay.json, compose.stdout.txt), the
// `test` hook passing, failing with a diff and passing after re-recording (test-hook.txt), and proof.json. Exits
// non-zero when a test fails, an artifact is missing, lang-dev is over 40 kB, or a check's evidence is vacuous (D25).
import { createHash } from "node:crypto"
import { spawnSync } from "node:child_process"
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"
import { LIMIT, ROOT, measureFootprint, runBunTests, runCommand, runNodeTests, scrub, writeArtifact, writeProof } from "./lib.mjs"

const ID = "replay"
const commands = [], problems = [], artifacts = [], notRun = []
const record = (r) => (commands.push({ command: scrub(r.command), exit: r.exit }), r)
const need = (ok, text) => ok || problems.push(text)
const sha = (text) => createHash("sha256").update(text).digest("hex")

// 1. The plan's validation commands, in order (this script is the last).
need(record(runCommand("sh scripts/lang-kit/install.sh --runtime-next")).exit === 0, "install.sh --runtime-next failed")
const runtimeTests = record(runBunTests(["tests/experimental-test-record.test.ts", "tests/experimental-test-service"], { cwd: join(ROOT, "packages/runtime") }))
runtimeTests.command = "(cd packages/runtime && bun test tests/experimental-test-record.test.ts tests/experimental-test-service)"
commands.at(-1).command = runtimeTests.command
need(runtimeTests.exit === 0 && runtimeTests.counts.fail === 0 && runtimeTests.counts.pass > 0, `runtime tests: ${runtimeTests.counts.fail} failing`)
const recordSuite = record(runBunTests(["tests/experimental-test-record.test.ts"], { cwd: join(ROOT, "packages/runtime") }))
commands.at(-1).command = "(cd packages/runtime && bun test tests/experimental-test-record.test.ts)"
need(recordSuite.exit === 0 && recordSuite.counts.pass === 21, `the existing Test.record suite: ${recordSuite.counts.pass} pass, ${recordSuite.counts.fail} fail (21 expected)`)
const suite = record(runNodeTests("packages/lang-dev/test/run.sh"))
const ownFiles = readdirSync(join(ROOT, "packages/lang-dev/test")).filter((f) => /^replay-.*\.test\.mjs$/.test(f)).sort()
const own = record(runNodeTests(ownFiles.map((f) => `packages/lang-dev/test/${f}`)))
need(own.exit === 0 && own.counts.pass > 0 && own.counts.fail === 0, `the replay-*.test.mjs files: ${own.counts.fail} failing`)
if (suite.exit !== 0) problems.push(`sh packages/lang-dev/test/run.sh exited ${suite.exit} (${suite.counts.fail} failing)`)
const registration = record(runCommand("(cd docs/tools && bun install --frozen-lockfile) && node --test scripts/package-test-inventory.test.mjs scripts/test-runners.test.mjs"))
need(registration.exit === 0, "the inventory or runner registration tests failed")
const footprint = record(runCommand("node scripts/lang-kit/footprint.mjs"))
const bytes = measureFootprint()["packages/lang-dev"]
need(bytes <= LIMIT, `packages/lang-dev is ${bytes} bytes of source, over ${LIMIT}`)
need(record(runCommand("node scripts/lang-kit/dts-check.mjs")).exit === 0, "a kit package's declaration files do not type-check")

// 2. Runtime evidence, in a scratch project on the checkout runtime.
const testing = await import(join(ROOT, "packages/lang-cli/test/support/testing.mjs"))
const support = await import(join(ROOT, "packages/lang-dev/test/fixtures/replay/support.mjs"))
const fixtures = join(ROOT, "packages/lang-dev/test/fixtures/replay")
const nodeIn = (root, args, env = {}) => spawnSync(process.execPath, args, { cwd: root, encoding: "utf8", env: { ...process.env, ...env } })
const evidenceProject = testing.scratchProject({ runtime: "next" })
copyFileSync(join(fixtures, "runtime-evidence.mjs"), join(evidenceProject.root, "evidence.mjs"))
const evidenceRun = nodeIn(evidenceProject.root, ["evidence.mjs"])
commands.push({ command: "node packages/lang-dev/test/fixtures/replay/runtime-evidence.mjs (in a scratch project on the checkout runtime)", exit: evidenceRun.status })
evidenceProject.cleanup()
need(evidenceRun.status === 0, `runtime evidence failed: ${scrub(evidenceRun.stderr).slice(0, 400)}`)
const evidence = evidenceRun.status === 0 ? JSON.parse(evidenceRun.stdout) : {}
const eth = support.scratch("eth")
mkdirSync(join(eth.root, "probe"))
copyFileSync(join(fixtures, "ledger-probe.mjs"), join(eth.root, "probe/ledger.mjs"))
writeFileSync(join(eth.root, "probe/tsconfig.json"), JSON.stringify({ extends: "../tsconfig.json", include: ["../src/Ledger.vibe"] }))
const register = createRequire(join(eth.root, "package.json")).resolve("vibelang/register")
const ledgerRun = nodeIn(eth.root, ["--import", register, "probe/ledger.mjs"], { VIBELANG_PROJECT: join(eth.root, "probe/tsconfig.json") })
commands.push({ command: "node --import vibelang/register packages/lang-dev/test/fixtures/replay/ledger-probe.mjs (in a scratch copy of the eth fixture)", exit: ledgerRun.status })
eth.cleanup()
need(ledgerRun.status === 0, `eth Ledger probe failed: ${scrub(ledgerRun.stderr).slice(0, 400)}`)
const ledger = ledgerRun.status === 0 ? JSON.parse(ledgerRun.stdout) : {}
const checksRuntime = {
  "bigint round trip without a schema": evidence.bigintWithoutSchema?.equal === true,
  "bigint round trip with Schema.BigInt": evidence.bigintWithSchema?.equal === true,
  "Map without a codec: NotSerializable at args[0], nothing written": evidence.notSerializable?.defect?.tag === "NotSerializable" && evidence.notSerializable.defect.path === "args[0]" && evidence.notSerializable.fileWritten === false && evidence.notSerializable.encodeServiceCall.tag === "NotSerializable",
  "eight credential rules, each refused with the file unchanged": evidence.credentials?.length === 8 && evidence.credentials.every((c) => c.refusedWith === "CredentialInRecording" && c.ruleNamed === c.rule && c.unchanged && !c.secretInDefect),
  "fifty concurrent calls: fifty distinct steps in one valid file": evidence.concurrency?.steps === 50 && evidence.concurrency.uniqueSteps === 50 && evidence.concurrency.replayEqual && evidence.concurrency.unconsumedAfterReplay === 0,
  "a failed rename leaves the old file": evidence.failedRename?.callDied === true && evidence.failedRename.oldFileIntact === true,
  "eth Ledger (src/Ledger.vibe) with and without LedgerSchema": ["withSchema", "withoutSchema"].every((k) => ledger[k] && JSON.stringify(ledger[k].recorded) === JSON.stringify(ledger[k].replayed) && ledger[k].replayed.receipt?.amount === `${2n ** 70n + 5n}n`),
}
for (const [name, ok] of Object.entries(checksRuntime)) need(ok, `runtime check failed: ${name}`)
artifacts.push(writeArtifact(ID, "service-record.json", {
  producedBy: "node scripts/lang-kit/proof/replay.mjs",
  existingRecordSuite: { command: "(cd packages/runtime && bun test tests/experimental-test-record.test.ts)", exit: recordSuite.exit, pass: recordSuite.counts.pass, fail: recordSuite.counts.fail },
  serviceSuites: { command: runtimeTests.command, exit: runtimeTests.exit, pass: runtimeTests.counts.pass, fail: runtimeTests.counts.fail },
  ...evidence,
  ethLedger: { source: "packages/lang-cli/test/fixtures/eth/src/Ledger.vibe imported directly under vibelang/register", ...ledger },
  checks: checksRuntime,
}))

// 3. The command, through the real bin, on a scratch copy of the tweet fixture whose live layers report each call.
const bin = join(ROOT, "packages/lang-cli/bin/vibe-lang.mjs")
const tweet = support.scratch("tweet", { services: "counting" }), root = tweet.root
const cli = (args) => {
  const r = nodeIn(root, [bin, ...args])
  commands.push({ command: `(scratch tweet copy) vibe-lang ${args.join(" ")}`, exit: r.status })
  return { code: r.status, out: r.stdout, err: r.stderr }
}
const lives = (r) => ({ grok: support.count(r.err, "live Grok.complete"), poster: support.count(r.err, "live Poster.post") })
const read = (path) => readFileSync(join(root, path), "utf8")
const rec = cli(["replay", "examples/shower-thought.tweet", "--record", "--live"])
const rep = cli(["replay", "examples/shower-thought.tweet"])
const again = cli(["replay", "examples/shower-thought.tweet", "--record", "--live", "--fixture", "test/replay/again.replay.json"])
const example = join(root, "examples/shower-thought.tweet"), source = readFileSync(example, "utf8")
writeFileSync(example, source.replace("max 240", "max 200"))
const changed = cli(["replay", "examples/shower-thought.tweet"])
writeFileSync(example, source)
const unrecorded = (changed.out + changed.err).split("\n").find((l) => l.includes("was never recorded")) ?? ""
// The scheduled example (Grok and Poster) with the language flag --schedule, through the real bin: the live layer
// gets the flags `run` gets, so the kit's --live leaves the Poster in its dry run (feature 16 audit).
const { extension } = support
const { loadLanguage } = await import(join(ROOT, "packages/lang-cli/src/index.mjs"))
const loaded = await loadLanguage({ cwd: root })
const composeRun = cli(["run", "examples/launch-thread.tweet", "--schedule"])
const composeRecord = cli(["replay", "examples/launch-thread.tweet", "--record", "--live", "--schedule"]), composeCode = composeRecord.code
const composeReplay = cli(["replay", "examples/launch-thread.tweet"])
const published = support.scratch("tweet", { runtime: "published" })
const old = nodeIn(published.root, [bin, "replay", "examples/shower-thought.tweet", "--record", "--live"])
commands.push({ command: "(scratch tweet copy on the published vibelang-runtime 0.0.15) vibe-lang replay examples/shower-thought.tweet --record --live", exit: old.status })
published.cleanup()
const checksCommand = {
  "record: one live Grok call; replay: none, same stdout": rec.code === 0 && lives(rec).grok === 1 && rep.code === 0 && lives(rep).grok === 0 && rep.out === rec.out && read("test/replay/shower-thought.stdout.txt") === rec.out,
  "two recordings are byte-identical": again.code === 0 && read("test/replay/again.replay.json") === read("test/replay/shower-thought.replay.json"),
  "a changed request: exit 1 with UnrecordedServiceCall naming the nearest step": changed.code === 1 && /Nearest: \S+ differs at \$\[0\]\./.test(unrecorded),
  "scheduled example: Grok x2 and Poster x1 recorded, replayed with no live call": composeCode === 0 && lives(composeRecord).grok === 2 && lives(composeRecord).poster === 1 && composeReplay.code === 0 && composeReplay.out === composeRecord.out && lives(composeReplay).grok + lives(composeReplay).poster === 0,
  "recording --schedule prints what `run --schedule` prints: the Poster's dry run, not a real post": composeRun.code === 0 && composeRecord.out === composeRun.out && /^schedule LaunchTuesday: dry-run /m.test(composeRecord.out),
  "published runtime 0.0.15: exit 2 naming Test.recordService": old.status === 2 && old.stderr.includes("Test.recordService"),
}
for (const [name, ok] of Object.entries(checksCommand)) need(ok, `command check failed: ${name}`)
const s = (text) => scrub(text, { [root]: "<scratch>" })
artifacts.push(writeArtifact(ID, "compose.replay.json", read("test/replay/launch-thread.replay.json")))
artifacts.push(writeArtifact(ID, "compose.stdout.txt", read("test/replay/launch-thread.stdout.txt")))

// 4. The `test` hook: pass, fail with a diff after the stdout is edited, pass after `--update --live`.
const transcript = []
const hook = async (label, update, live) => {
  const hio = testing.captureIo(root)
  const steps = await extension.tests({ loaded, io: hio, update, live })
  transcript.push(`$ ${label}`, ...hio.out.join("").split("\n").filter(Boolean), ...steps.map((x) => (x.ok ? `ok   ${x.id}${x.updated ? ` (re-recorded ${x.updated})` : ""}` : `FAIL ${x.id}\n${x.detail.split("\n").map((l) => `  ${l}`).join("\n")}`)), "")
  return steps
}
const pass1 = await hook("hook: test", false, false)
const stdoutFile = join(root, "test/replay/shower-thought.stdout.txt"), recorded = readFileSync(stdoutFile, "utf8")
writeFileSync(stdoutFile, recorded.replace("tweet ParkingLines:", "tweet ParkingSpaces:"))
transcript.push("# test/replay/shower-thought.stdout.txt edited: \"tweet ParkingLines:\" -> \"tweet ParkingSpaces:\"", "")
const failing = await hook("hook: test", false, false)
const updateOnly = await hook("hook: test --update (no --live: nothing is re-recorded)", true, false)
const rerecorded = await hook("hook: test --update --live", true, true)
const pass2 = await hook("hook: test", false, false)
const checksHook = {
  "passes": pass1.length === 2 && pass1.every((x) => x.ok),
  "fails with a diff after the edit": failing.some((x) => x.id === "replay:shower-thought" && !x.ok && /^stdout differs/.test(x.detail) && x.detail.includes("- tweet ParkingSpaces:")),
  "--update alone changes nothing": updateOnly.some((x) => x.id === "replay:shower-thought" && !x.ok),
  "--update --live re-records and passes": rerecorded.every((x) => x.ok) && readFileSync(stdoutFile, "utf8") === recorded,
  "passes again": pass2.every((x) => x.ok),
}
for (const [name, ok] of Object.entries(checksHook)) need(ok, `hook check failed: ${name}`)
// The real `vibe-lang test` (cli-dev's command, in progress in this wave) with this hook installed: an observation
// only; reconcile-1 owns the cross-package test.
const goldens = cli(["test", "--update"]), full = cli(["test"])
transcript.push("# observation: the real bin's `test` (cli-dev's command) with every installed extension", `$ vibe-lang test --update -> exit ${goldens.code}`, `$ vibe-lang test -> exit ${full.code}`, ...s(full.out).split("\n").filter((l) => /replay/.test(l) || /^test:/.test(l)), "")
artifacts.push(writeArtifact(ID, "test-hook.txt", `# The replay extension's \`tests\` hook on a scratch copy of the tweet fixture (node scripts/lang-kit/proof/replay.mjs).\n# examples/shower-thought.tweet and examples/launch-thread.tweet are recorded; examples/with-main.tweet is not.\n\n${transcript.join("\n")}`))
artifacts.push(writeArtifact(ID, "replay.json", {
  producedBy: "node scripts/lang-kit/proof/replay.mjs",
  fixture: "scratch copy of packages/lang-cli/test/fixtures/tweet with packages/lang-dev/test/fixtures/replay/{tsconfig.json,Services.counting.vibe}",
  record: { command: "vibe-lang replay examples/shower-thought.tweet --record --live", exit: rec.code, liveCalls: lives(rec), stderr: s(rec.err).trim().split("\n").filter((l) => !l.startsWith("live ")) },
  replay: { command: "vibe-lang replay examples/shower-thought.tweet", exit: rep.code, liveCalls: lives(rep), stdoutEqualsRecording: rep.out === rec.out },
  byteEquality: { first: "test/replay/shower-thought.replay.json", second: "test/replay/again.replay.json", sha256: [sha(read("test/replay/shower-thought.replay.json")), sha(read("test/replay/again.replay.json"))], equal: read("test/replay/again.replay.json") === read("test/replay/shower-thought.replay.json") },
  changedRequest: { edit: "examples/shower-thought.tweet: max 240 -> max 200", command: "vibe-lang replay examples/shower-thought.tweet", exit: changed.code, message: s(unrecorded.trim()) },
  scheduled: { run: { command: "vibe-lang run examples/launch-thread.tweet --schedule", exit: composeRun.code, schedule: composeRun.out.split("\n").find((l) => l.startsWith("schedule ")) }, record: { command: "vibe-lang replay examples/launch-thread.tweet --record --live --schedule", exit: composeCode, liveCalls: lives(composeRecord), schedule: composeRecord.out.split("\n").find((l) => l.startsWith("schedule ")), flagsFile: read("test/replay/launch-thread.flags.json") }, replay: { command: "vibe-lang replay examples/launch-thread.tweet", exit: composeReplay.code, liveCalls: lives(composeReplay), stdoutEqualsRecording: composeReplay.out === composeRecord.out } },
  publishedRuntime: { command: "vibe-lang replay examples/shower-thought.tweet --record --live (vibelang-runtime 0.0.15)", exit: old.status, stderr: s(old.stderr).trim() },
  realTestCommand: { observation: "cli-dev's `test` with this hook installed", update: goldens.code, test: full.code },
  checks: { ...checksCommand, ...Object.fromEntries(Object.entries(checksHook).map(([k, v]) => [`hook ${k}`, v])) },
}))
tweet.cleanup()
for (const a of ["service-record.json", "replay.json", "compose.replay.json", "compose.stdout.txt", "test-hook.txt"]) need(existsSync(join(ROOT, "artifacts/lang-kit/replay", a)), `missing artifact ${a}`)

// 4b. The shared fixtures' committed recordings (scripts/lang-kit/record-fixtures.mjs): a fresh recording equals
// them, and the real bin replays each in a scratch copy to its committed stdout. The eth slice's ledger.eth records
// Ledger.balanceOf and Ledger.transfer (bigints above 2^64 through LedgerSchema).
const fresh = record(runCommand("node scripts/lang-kit/record-fixtures.mjs --check"))
need(fresh.exit === 0, "the fixtures' committed recordings differ from a fresh recording")
const { RECORDED } = await import(join(ROOT, "scripts/lang-kit/record-fixtures.mjs"))
const committedReplays = {}
for (const [language, examples] of Object.entries(RECORDED)) {
  const copy = testing.scratchProject({ from: testing.fixtures()[language] })
  for (const [example] of examples) {
    const r = nodeIn(copy.root, [bin, "replay", `examples/${example}`]), name = example.replace(/\.\w+$/, "")
    commands.push({ command: `(scratch ${language} copy) vibe-lang replay examples/${example} (the committed recording)`, exit: r.status })
    const fixture = JSON.parse(readFileSync(join(copy.root, "test/replay", `${name}.replay.json`), "utf8"))
    committedReplays[`${language}/${example}`] = { exit: r.status, stdoutEqualsCommitted: r.stdout === readFileSync(join(copy.root, "test/replay", `${name}.stdout.txt`), "utf8"), steps: fixture.steps.map((x) => x.step.replace(/^[^#]+#/, "")) }
  }
  copy.cleanup()
}
const ledgerSteps = committedReplays["eth/ledger.eth"]?.steps ?? []
const checksFixtures = {
  "every committed recording replays through the real bin to its committed stdout": Object.values(committedReplays).length === 3 && Object.values(committedReplays).every((x) => x.exit === 0 && x.stdoutEqualsCommitted),
  "eth ledger.eth records Ledger.balanceOf and Ledger.transfer": ledgerSteps.some((x) => x.startsWith("Ledger.balanceOf@")) && ledgerSteps.some((x) => x.startsWith("Ledger.transfer@")),
  "a fresh recording equals the committed files": fresh.exit === 0,
}
for (const [name, ok] of Object.entries(checksFixtures)) need(ok, `fixture check failed: ${name}`)
artifacts.push(writeArtifact(ID, "fixtures.json", { producedBy: "node scripts/lang-kit/proof/replay.mjs", recordedBy: "node scripts/lang-kit/record-fixtures.mjs", committed: "packages/lang-cli/test/fixtures/{tweet,eth}/test/replay/", replays: committedReplays, checks: checksFixtures }))

// 5. proof.json.
const area = ["src/replay/provide.mjs", "src/replay/recording.mjs", "src/ext/replay.mjs"].reduce((n, f) => n + statSync(join(ROOT, "packages/lang-dev", f)).size, 0)
const headTest = runCommand("git show HEAD:packages/runtime/src/experimental/Test.ts | wc -c", { echo: false })
const runtimeAdded = statSync(join(ROOT, "packages/runtime/src/experimental/Test.ts")).size - Number(headTest.stdout.trim()) + statSync(join(ROOT, "packages/runtime/src/experimental/internal/recording.ts")).size
const tests = { files: ownFiles.length + 4, pass: own.counts.pass + runtimeTests.counts.pass - recordSuite.counts.pass, fail: own.counts.fail + runtimeTests.counts.fail, skipped: own.counts.skipped }
writeProof(ID, {
  id: ID, features: [16], commands, tests,
  sourceBytes: { "packages/lang-dev": bytes },
  areaBytes: { "packages/lang-dev/src/replay/** + src/ext/replay.mjs": area, budget: 7000 },
  packageSuite: { command: "sh packages/lang-dev/test/run.sh", exit: suite.exit, ...suite.counts },
  runtimeSuites: { command: runtimeTests.command, exit: runtimeTests.exit, pass: runtimeTests.counts.pass, fail: runtimeTests.counts.fail, existingRecordSuitePass: recordSuite.counts.pass },
  artifacts: [...artifacts, `artifacts/lang-kit/${ID}/proof.json`],
  languages: { tweet: "covered", eth: "covered: the committed recording of examples/ledger.eth (Ledger.balanceOf and Ledger.transfer) replays through the real bin (fixtures.json); recon1-replay-eth.test.mjs records it with and without LedgerSchema" },
  featureStatus: [{ feature: 16, status: "full", reduced: [
    "a file-backed Durable Store is not built (design 13.5)",
    "the command needs a vibelang-runtime with Test.recordService: the checkout build until the next release",
    "the language's tsconfig.json must opt in to experimental builtins, because the driver imports Test (VIP-71 is open)",
  ] }],
  contractChanges: [
    { path: "packages/lang-cli/src/cli.mjs", change: "parse the language's run.options and provideOptions flags for `replay` as for `run` (`command === \"run\" || command === \"replay\"`)", why: "a recorded example must replay under the flags it ran with (the tweet fixture calls Poster only with --schedule); the replay command already forwards them and stores them in test/replay/<name>.flags.json", blocking: false },
    { path: "packages/lang-cli/src/index.mjs", change: "export driverPath from run.mjs", why: "replayProvide places its relative imports in the driver's directory; it mirrors driverPath's formula today, and replay-provide.test.mjs asserts they agree", blocking: false },
    { path: "packages/lang-cli/test/fixtures/tweet/tsconfig.json and packages/lang-cli/test/fixtures/eth/tsconfig.json (and the scaffold template's)", change: "add \"vibe\": { \"experimental\": [\"builtins\"] }", why: "the replay driver imports Test from vibelang-runtime/experimental, which compiler 0.0.15 rejects with EK3013 without the opt-in; the replay tests add it in their scratch copies", blocking: false },
    { path: "packages/lang-cli/test/fixtures/{tweet,eth}/test/replay/ (scripts/lang-kit/record-fixtures.mjs)", change: "the shared fixtures commit recordings: tweet shower-thought and launch-thread (with flags.json { schedule: true }), eth ledger", why: "`vibe-lang test`, `quality` and the MCP run tool replay nothing on a fixture without them (feature 16 audit); replay-fixtures.test.mjs fails when they go stale. Suites that asserted their absence now assert them (quality-ext, quality-run, mcp-run, replay-command)", blocking: false },
    { path: "packages/lang-cli/test/fixtures/eth/examples/ledger.eth and src/Program.vibe", change: "a query Settle moves 400 ether to the treasury through a new prelude helper Eth.transfer (Ledger.transfer) and reads its balance again", why: "design 13.4: the eth slice records Ledger.balanceOf and Ledger.transfer from examples/ledger.eth; it called only balanceOf. A helper rather than the action Pay, so the generic ./lazy runtime (no contract binding) still runs the example. lang-grammar's differential.json regenerated by its script; cli-eth and recon1-ontology-eth expect the sixth declaration and the Settle line", blocking: false },
    { path: "packages/lang-dev/src/ext/replay.d.mts (design 10.5)", change: "replayProvide's options gain optional `file` and `flags` (additive)", why: "imports must be relative to the driver (the compiler refuses an absolute .vibe import, TS2877) and run.provide(...) takes the run flags", blocking: false },
    ...(area > 7000 ? [{ path: "packages/lang-dev/src/replay/** and src/ext/replay.mjs", change: `source budget of the replay area: ${area} bytes measured against the 7,000 of design 4.1 (lang-dev total ${bytes} of 40,000)`, why: "the command (usage, runtime check, temporary journal and atomic move), the hook (re-record, unrecorded listing) and the driver layer do not fit 7 kB without dropping a behaviour the plan names", blocking: false }] : []),
  ],
  needsMaintainerReview: [
    { path: "packages/runtime/src/experimental/Test.ts, packages/runtime/src/experimental/internal/recording.ts", what: `${runtimeAdded} bytes added to packages/runtime (Test.recordService, replayService, serviceJournal, serviceFixture, unconsumedSteps, encodeServiceCall, recordTask, replayTask, UnrecordedServiceCall, NotSerializable, @since 0.0.16); the credential rules and the writer moved to internal/recording.ts; whether this needs a VIP-71 amendment is design 17 question 5` },
    { path: "packages/test-inventory.json", what: "four runtime test files appended to the runtime group (experimental-test-service-{credentials,encoding,journal,replay}.test.ts)" },
    { path: "typescript/tsc/internal/vibelangmapper/forms_table.jsonl", what: "lists Experimental.Test members for the compiler; the new members are not in it (Go is not available here, and the file is not owned by this package)" },
  ],
  notRun: [
    { check: "a file-backed Durable Store (whole workflows replayed from a persisted journal)", reason: "out of scope (design 13.5)" },
    { check: "recording against real external services", reason: "the fixtures' live layers are scripted (no network, no credentials); live model calls cannot run here" },
    { check: "the lang-kit-dev and runtime-test targets under smthrs", reason: "smthrs is not available on this machine" },
    ...(footprint.exit !== 0 ? [{ check: "node scripts/lang-kit/footprint.mjs exit 0", reason: `exited ${footprint.exit}; packages/lang-dev is ${bytes}` }] : []),
    ...notRun,
  ],
  observations: [
    "packages/runtime tests/experimental-test-host.test.ts's property test-host-filesystem-agrees can fail on this machine for some seeds (NotFound vs BadResource); it reproduces on HEAD's runtime with FC_SEED=846739057 FC_PATH=36:3:1:5:4:7 and is not touched by this package",
    `the real \`vibe-lang test --update\` then \`vibe-lang test\` (cli-dev's command, in progress) with this hook exited ${goldens.code} and ${full.code} on the scratch copy (test-hook.txt)`,
  ],
})
if (problems.length) {
  process.stderr.write(`replay proof: ${problems.length} problem(s)\n${problems.map((p) => `- ${p}`).join("\n")}\n`)
  process.exitCode = 1
} else process.stderr.write(`replay proof: ok (${tests.pass} tests, lang-dev ${bytes} bytes, replay area ${area})\n`)
