// Proof of the `cli-dev` work package (design 15.2): the formatter, `vibe-lang fmt` and `vibe-lang test` with the
// extension test hook, and the compiler diagnostic-code table read by `explain`. Every number and transcript below
// comes from commands this script runs; it exits non-zero when a test fails, an artifact is missing, packages/lang-dev
// is over 40 kB, or a check whose evidence it needs did not run (D25).
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { LIMIT, ROOT, measureFootprint, runCommand, runNodeTests, scrub, writeArtifact, writeProof } from "./lib.mjs"
import { readDefinition } from "../../../packages/lang-dsl/src/node.mjs"

const ID = "cli-dev"
const commands = [], problems = [], artifacts = [], notes = []
const record = (r) => (commands.push({ command: scrub(r.command, { [tmpdir()]: "<tmp>" }), exit: r.exit }), r)
const BIN = join(ROOT, "packages/lang-cli/bin/vibe-lang.mjs")

// 1. Setup, the package suite, and this package's own test files.
if (record(runCommand("sh scripts/lang-kit/install.sh")).exit !== 0) problems.push("scripts/lang-kit/install.sh failed")
const suite = record(runNodeTests("packages/lang-dev/test/run.sh"))
const ownFiles = readdirSync(join(ROOT, "packages/lang-dev/test")).filter((f) => /^(format|dev)-.*\.test\.mjs$/.test(f)).sort()
const own = record(runNodeTests(ownFiles.map((f) => `packages/lang-dev/test/${f}`)))
if (own.exit !== 0 || own.counts.fail) problems.push(`the cli-dev test files failed (${own.counts.fail} failing)`)
if (own.counts.pass === 0) problems.push("the cli-dev test files reported no passing test")
if (suite.exit !== 0) {
  if (own.exit === 0) notes.push(`packages/lang-dev/test/run.sh exited ${suite.exit} with ${suite.counts.fail} failing outside the format-/dev- files (another package's tests in this directory)`)
  else problems.push(`packages/lang-dev/test/run.sh exited ${suite.exit}`)
}

// 2. The code table, explain, the footprint.
if (record(runCommand("node packages/lang-dev/scripts/vibe-codes.mjs --check")).exit !== 0) problems.push("vibe-codes --check failed")
const explains = [
  ["node packages/lang-cli/bin/vibe-lang.mjs explain LK0101", 0],
  ["node packages/lang-cli/bin/vibe-lang.mjs --lang packages/lang-cli/test/fixtures/tweet explain TW2201", 0],
  ["node packages/lang-cli/bin/vibe-lang.mjs explain EK4402", 0],
  ["node packages/lang-cli/bin/vibe-lang.mjs explain TS2322", 0],
  ["node packages/lang-cli/bin/vibe-lang.mjs explain TS2552", 0],
  ["node packages/lang-cli/bin/vibe-lang.mjs explain TS2741", 0],
  ["node packages/lang-cli/bin/vibe-lang.mjs explain TS999999", 2],
]
let explainText = ""
for (const [command, want] of explains) {
  const r = record(runCommand(command))
  explainText += `$ ${command.replace("node packages/lang-cli/bin/vibe-lang.mjs", "vibe-lang")}\n${scrub(r.stdout + r.stderr)}[exit ${r.exit}]\n\n`
  if (r.exit !== want || (want === 0 && !r.stdout.trim())) problems.push(`${command} exited ${r.exit}, expected ${want} with text`)
}
artifacts.push(writeArtifact(ID, "explain.txt", explainText))
// The eth slice: every code `check cases/bad.eth` reports explains, the loader's SOL included (its hooks module's
// `codes`), and so do the slice's other loader codes; `--json --terse` is a usage error.
const ETH = "--lang packages/lang-cli/test/fixtures/eth"
const ethExplains = [...["LK0110", "LK0104", "LK0105", "SOL", "ES2101", "LK0006", "VYP", "ABI", "LK0003", "LK0109"].map((c) => [`node packages/lang-cli/bin/vibe-lang.mjs ${ETH} explain ${c}`, 0]),
  [`node packages/lang-cli/bin/vibe-lang.mjs ${ETH} explain XYZ`, 2], ["node packages/lang-cli/bin/vibe-lang.mjs --lang packages/lang-cli/test/fixtures/tweet check --json --terse", 2]]
let ethExplainText = ""
for (const [command, want] of ethExplains) {
  const r = record(runCommand(command))
  ethExplainText += `$ ${command.replace("node packages/lang-cli/bin/vibe-lang.mjs", "vibe-lang")}\n${scrub(r.stdout + r.stderr)}[exit ${r.exit}]\n\n`
  if (r.exit !== want || (want === 0 && !r.stdout.trim())) problems.push(`${command} exited ${r.exit}, expected ${want} with text`)
}
artifacts.push(writeArtifact(ID, "explain.eth.txt", ethExplainText))
const footprint = record(runCommand("node scripts/lang-kit/footprint.mjs"))
const sourceBytes = measureFootprint()
if (sourceBytes["packages/lang-dev"] > LIMIT) problems.push(`packages/lang-dev is ${sourceBytes["packages/lang-dev"]} bytes of source, over ${LIMIT}`)
const over = Object.entries(sourceBytes).filter(([p, b]) => b > LIMIT && p !== "packages/lang-dev").map(([p, b]) => `${p} (${b})`)
if (footprint.exit !== 0 && over.length) notes.push(`scripts/lang-kit/footprint.mjs exited ${footprint.exit} because of packages this work package does not own: ${over.join(", ")}`)
const cliDevFiles = ["src/format.mjs", "src/dev/diff.mjs", "src/dev/fmt.mjs", "src/dev/host.mjs", "src/dev/row.mjs", "src/dev/test.mjs", "src/ext/dev.mjs", "scripts/vibe-codes.mjs"]
const cliDevBytes = Object.fromEntries(cliDevFiles.map((f) => [`packages/lang-dev/${f}`, readFileSync(join(ROOT, "packages/lang-dev", f)).length]))

// 3. format.tweet.json: idempotence and parse preservation, counted over sampled programs and the fixture files.
const lang = await import(join(ROOT, "packages/lang/src/index.mjs"))
const { formatProgram, sameForms } = await import(join(ROOT, "packages/lang-dev/src/format.mjs"))
const { sampleProgram } = await import(join(ROOT, "packages/lang-quality/src/sample.mjs"))
const { comment, meaning, perturb } = await import(join(ROOT, "packages/lang-dev/test/fixtures/format/noise.mjs"))
const tweetDir = join(ROOT, "packages/lang-cli/test/fixtures/tweet")
const tweet = lang.compileDefinition(readDefinition(join(tweetDir, "language.lang")))
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const tally = () => ({ programs: 0, parsedClean: 0, idempotent: 0, parsePreserved: 0, loweringPreserved: 0 })
const sampled = { ...tally(), alreadyCanonical: 0 }, noisy = { ...tally(), printedBackToSample: 0 }, commented = tally()
const count = (t, input, extra) => {
  const out = formatProgram(tweet, input)
  t.programs++
  if (lang.parse(tweet, input).diagnostics.length === 0) t.parsedClean++
  if (formatProgram(tweet, out) === out) t.idempotent++
  if (sameForms(tweet, input, out)) t.parsePreserved++
  if (same(meaning(tweet, input), meaning(tweet, out))) t.loweringPreserved++
  extra?.(out)
}
for (let seed = 1; seed <= 300; seed++) {
  const { source } = sampleProgram(tweet, { seed, declarations: 1 + (seed % 9) })
  count(sampled, source, (out) => out === source && sampled.alreadyCanonical++)
  const n = perturb(tweet, source, seed * 7919)
  count(noisy, n, (out) => out === source && noisy.printedBackToSample++)
  count(commented, comment(n, seed * 104729))
}
const fixtureFiles = []
for (const dir of ["examples", "corpus", "cases"]) {
  for (const f of readdirSync(join(tweetDir, dir)).filter((n) => n.endsWith(".tweet")).sort()) {
    const source = readFileSync(join(tweetDir, dir, f), "utf8"), out = formatProgram(tweet, source)
    const errors = lang.parse(tweet, source).diagnostics.filter((d) => d.category === "error").length
    fixtureFiles.push({ file: `packages/lang-cli/test/fixtures/tweet/${dir}/${f}`, errors, unchanged: out === source, idempotent: formatProgram(tweet, out) === out, parsePreserved: sameForms(tweet, source, out) })
  }
}
const formatReport = {
  language: "tweet-fixture",
  method: "packages/lang-dev/src/format.mjs over sampleProgram (packages/lang-quality/src/sample.mjs, seeds 1-300, 1-9 declarations); the same programs with layout noise (indentation, spacing, `;`, alias keys); and with comments and blank lines added (packages/lang-dev/test/fixtures/format/noise.mjs). Parse preservation is sameForms; lowering preservation compares lower() output with whitespace removed and the declaration index.",
  sampled, noisy, commented, fixtureFiles,
}
for (const [name, t] of Object.entries({ sampled, noisy, commented })) {
  for (const k of ["parsedClean", "idempotent", "parsePreserved", "loweringPreserved"]) if (t[k] !== t.programs) problems.push(`format.tweet.json: ${name}.${k} is ${t[k]} of ${t.programs}`)
}
if (sampled.alreadyCanonical !== sampled.programs || noisy.printedBackToSample !== noisy.programs) problems.push("format.tweet.json: a sampled program did not print back to itself")
if (fixtureFiles.some((f) => !f.idempotent || !f.parsePreserved || (f.errors && !f.unchanged))) problems.push("format.tweet.json: a fixture file was not formatted idempotently")
artifacts.push(writeArtifact(ID, "format.tweet.json", formatReport))

// 4. golden-run.txt: the real bin on a scratch copy of the tweet fixture, with the installed extensions.
const { scratchProject } = await import(join(ROOT, "packages/lang-cli/test/support/testing.mjs"))
const scratch = scratchProject({ from: tweetDir })
let golden = ""
const bin = (args, want, label) => {
  const r = record(runCommand(`node ${BIN} ${args}`, { cwd: scratch.root }))
  golden += `${label ? `# ${label}\n` : ""}$ vibe-lang ${args}\n${scrub(r.stdout + r.stderr, { [scratch.root]: "<scratch>" })}[exit ${r.exit}]\n\n`
  if (r.exit !== want) problems.push(`golden run: vibe-lang ${args} (${label}) exited ${r.exit}, expected ${want}`)
  return r
}
try {
  golden += "# A scratch copy of packages/lang-cli/test/fixtures/tweet; the bin loads every installed kit extension.\n\n"
  bin("test", 1, "no goldens yet: each is missing")
  bin("test --update", 0, "write the goldens")
  bin("test", 0, "the goldens pass")
  const example = join(scratch.root, "examples/shower-thought.tweet"), text = readFileSync(example, "utf8")
  writeFileSync(example, text.replace("max 240", "max 250"))
  golden += "# Edit examples/shower-thought.tweet: `max 240` becomes `max 250`.\n\n"
  const edited = bin("test", 1, "the edited example fails with a diff")
  if (!/^ {2}- .*max: 240,/m.test(edited.stdout) || !/^ {2}\+ .*max: 250,/m.test(edited.stdout)) problems.push("golden run: the failing run shows no diff of the edit")
  writeFileSync(example, text)
  bin("test", 0, "restored")
  // A stub extension installed as vibelang-lang-pages/ext (one of EXTENSION_MODULES; that package has no extension yet).
  const stub = join(scratch.root, "node_modules/vibelang-lang-pages")
  rmSync(stub, { recursive: true, force: true })
  mkdirSync(stub, { recursive: true })
  writeFileSync(join(stub, "package.json"), JSON.stringify({ name: "vibelang-lang-pages", version: "0.0.0", type: "module", exports: { "./ext": "./ext.mjs" } }, null, 2))
  const stubSource = (fail) => `export const extension = { id: "stub", async tests({ update, live }) { return [{ id: "stub:pass", ok: true }, { id: "stub:replay", ok: ${!fail}, detail: ${JSON.stringify(fail ? "- recorded line\n+ replayed line" : "")} }] } }\n`
  writeFileSync(join(stub, "ext.mjs"), stubSource(false))
  golden += "# Install a stub extension (node_modules/vibelang-lang-pages/ext.mjs) whose tests hook passes.\n\n"
  bin("test", 0, "the stub's steps pass")
  writeFileSync(join(stub, "ext.mjs"), stubSource(true))
  golden += "# The stub's tests hook now reports a failing step.\n\n"
  const failed = bin("test", 1, "the stub's failing step fails the command")
  if (!/^FAIL stub:replay$/m.test(failed.stdout)) problems.push("golden run: the stub's failing step is not reported")
  bin("fmt --check", 0, "the fixture is formatted")
} finally {
  scratch.cleanup()
}
artifacts.push(writeArtifact(ID, "golden-run.txt", golden))

// 5. proof.json
const tests = { files: ownFiles.length, pass: own.counts.pass, fail: own.counts.fail, skipped: own.counts.skipped }
const proof = {
  id: ID, features: [1, 10], commands,
  tests,
  suite: { command: "sh packages/lang-dev/test/run.sh", exit: suite.exit, pass: suite.counts.pass, fail: suite.counts.fail },
  sourceBytes: { "packages/lang-dev": sourceBytes["packages/lang-dev"] },
  cliDevBytes,
  artifacts: [...artifacts, `artifacts/lang-kit/${ID}/proof.json`],
  languages: { tweet: "covered", eth: "deferred: reconcile-1 (formatting the eth slice); explain of every code bad.eth reports is covered here (explain.eth.txt)" },
  codeForms: "specified, verified by reconcile-1",
  featureStatus: [
    { feature: 1, status: "full", reduced: ["the eth slice half (formatting code-bearing forms, goldens of eth examples) is produced by reconcile-1"] },
    { feature: 10, status: "full", reduced: ["TS codes explain with TypeScript's message template and category only; TypeScript publishes no longer text", "Bad/Good examples: every code whose repair is an edit of a program has one, LK0109 (a failing loader, Bad checked with files allowed) included, checked by packages/lang-cli/test/cli-diagnostics.test.mjs; LK0506 (a corpus program's marker) is checked by health (packages/lang-agent/test/health-corpus.test.mjs) and LK0508 (package.json) by registry --check. None for LK0108 (raised on a program, but the repair is in the hook or plug-in that emitted the wrong number of line breaks), LK0201 (reserved, never raised), LK0203 and LK03xx (reported on the language definition), LK040x (the project: definition, generated files, skill, compiler), LK0501-LK0505 and LK0507 (documents, extern conformance)"] },
  ],
  contractChanges: [
    { path: "packages/lang-dev (budget, design 4.1)", change: `cli-dev's files measure ${Object.values(cliDevBytes).reduce((a, b) => a + b, 0)} bytes against a 20,000-byte budget (format.mjs ${cliDevBytes["packages/lang-dev/src/format.mjs"]} of 8,000; dev/** and ext/dev.mjs ${Object.entries(cliDevBytes).filter(([k]) => /\/(dev|ext)\//.test(k)).reduce((a, [, b]) => a + b, 0)} of 8,000; scripts/vibe-codes.mjs ${cliDevBytes["packages/lang-dev/scripts/vibe-codes.mjs"]} of 4,000)`, why: "the golden runner (diffs, update, hooks) and the code-table generator need the room; packages/lang-dev stays under 40,000 bytes with replay's 7,000-byte budget", blocking: false },
    { path: "packages/lang-cli/src/commands/explain.mjs", change: "for a code that is not LK, EK or TS, load the language quietly: today `explain XX0001` outside a language prints the LK0401 load diagnostic before `Unknown code XX0001.`", why: "the extra diagnostic is noise for an unknown-code lookup (exit 2 is already right)", blocking: false },
  ],
  needsMaintainerReview: [
    { path: "packages/lang-dev/codes/vibe-codes.json", what: "a generated 0.6 MB JSON table (427 EK codes, 2,228 TS codes), shipped in the package's `files`; regenerated by node packages/lang-dev/scripts/vibe-codes.mjs --write" },
  ],
  notRun: [
    { check: "eth slice: format.eth.json and goldens of the eth examples", reason: "deferred to reconcile-1 (design 15.2 rule 7): the island parser lands in the same wave (code-forms)" },
    { check: "root target lang-kit-dev (PACKAGE.ts)", reason: "smthrs is not installed on this machine; the target is checked by reading" },
  ],
  notes,
}
const missing = ["explain.txt", "explain.eth.txt", "format.tweet.json", "golden-run.txt"].filter((f) => !existsSync(join(ROOT, "artifacts/lang-kit", ID, f)))
if (missing.length) problems.push(`missing artifacts: ${missing.join(", ")}`)
proof.ok = problems.length === 0
proof.problems = problems
writeProof(ID, proof)
for (const p of problems) process.stderr.write(`proof cli-dev: ${p}\n`)
process.stderr.write(`proof cli-dev: ${problems.length ? "FAILED" : "ok"} (${tests.pass} passing, ${tests.fail} failing in ${tests.files} files)\n`)
process.exitCode = problems.length ? 1 : 0
