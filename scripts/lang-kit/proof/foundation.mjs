// Proof of the `foundation` work package (design 15.2, 15.5): runs the twelve kit suites and the package's checks,
// and writes artifacts/lang-kit/foundation/** from what really ran. Exits non-zero when a test fails, an artifact is
// missing, a kit package is over 40 kB, or a skip would make the evidence vacuous (D25).
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createHash } from "node:crypto"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { ROOT, LIMIT, measureFootprint, runCommand, runNodeTests, scrub, writeArtifact, writeProof } from "./lib.mjs"
import { readDefinition } from "../../../packages/lang-dsl/src/node.mjs"

const ID = "foundation"
const KIT = ["lang-syntax", "lang", "lang-code", "lang-ontology", "lang-cli", "lang-dev", "lang-grammar", "lang-editor", "lang-skill", "lang-agent", "lang-pages", "lang-quality"]
const commands = [], problems = [], artifacts = []
const record = (r) => (commands.push({ command: scrub(r.command, { [tmpdir()]: "<tmp>" }), exit: r.exit }), r)
const sha = (t) => createHash("sha256").update(t).digest("hex")

// 1. The twelve suites (the scanner fuzz writes its summary for scan-fuzz.json).
const fuzzOut = join(tmpdir(), `lang-kit-scan-fuzz-${process.pid}.json`)
const tests = { files: 0, pass: 0, fail: 0, skipped: [] }, perPackage = {}
for (const p of KIT) {
  const r = record(runNodeTests(`packages/${p}/test/run.sh`, { env: p === "lang" ? { LANG_KIT_SCAN_FUZZ_OUT: fuzzOut } : {} }))
  const files = readdirSync(join(ROOT, `packages/${p}/test`)).filter((f) => f.endsWith(".test.mjs")).length
  perPackage[`packages/${p}`] = { exit: r.exit, files: Number(files), ...r.counts }
  tests.files += Number(files)
  tests.pass += r.counts.pass
  tests.fail += r.counts.fail
  tests.skipped.push(...r.counts.skipped.map((s) => ({ ...s, name: `${p}: ${s.name}` })))
  if (r.exit !== 0) problems.push(`packages/${p}/test/run.sh exited ${r.exit} (${r.counts.fail} failing)`)
}

// 2. scan-fuzz.json: the fuzz summary; fewer than 200 oracle programs is a failure (D25).
if (existsSync(fuzzOut)) {
  const fuzz = JSON.parse(readFileSync(fuzzOut, "utf8"))
  rmSync(fuzzOut)
  artifacts.push(writeArtifact(ID, "scan-fuzz.json", { ...fuzz, disagreements: fuzz.disagreements, oracle: { ...fuzz.oracle, binary: "vibelang 0.0.15 --estree (findBinary())" } }))
  if (fuzz.oracle.parsed < 200 || fuzz.disagreements.length) problems.push("the scanner oracle parsed fewer than 200 programs or disagreed")
} else problems.push("the scanner fuzz test wrote no summary")

// 3. Scripts: eth-lang's reference (compare mode), the tweet goldens, the derived schema, the bin, the footprint.
const ethJson = join(tmpdir(), `lang-kit-eth-${process.pid}.json`)
const eth = record(runCommand(`node scripts/lang-kit/eth-reference.mjs --json ${ethJson}`))
const ethSummary = existsSync(ethJson) ? JSON.parse(readFileSync(ethJson, "utf8")) : { status: "not-run", reason: eth.stderr.trim() }
rmSync(ethJson, { force: true })
artifacts.push(writeArtifact(ID, "eth-reference.json", { command: "node scripts/lang-kit/eth-reference.mjs", exit: eth.exit, ...ethSummary }))
if (eth.exit === 1) problems.push("the committed eth-lang reference has drifted")
const notRun = []
if (eth.exit === 3) notRun.push({ check: "eth-lang reference drift check", reason: eth.stderr.trim() })
for (const c of ["node scripts/lang-kit/tweet-goldens.mjs", "node scripts/lang-kit/definition-schema.mjs", "node packages/lang-cli/bin/vibe-lang.mjs schema", "node packages/lang-cli/bin/vibe-lang.mjs explain LK0101"]) {
  const r = record(runCommand(c))
  if (r.exit !== 0 && !(c.includes("tweet-goldens") && r.exit === 3)) problems.push(`${c} exited ${r.exit}`)
  if (c.includes("tweet-goldens") && r.exit === 3) notRun.push({ check: "tweet golden drift check against fucorytweetlang", reason: r.stderr.trim() })
}
const footprint = record(runCommand("node scripts/lang-kit/footprint.mjs"))
const dts = record(runCommand("node scripts/lang-kit/dts-check.mjs"))
if (dts.exit !== 0) problems.push("a kit package's declaration files do not type-check on their own")
const sourceBytes = measureFootprint()
for (const [p, bytes] of Object.entries(sourceBytes)) if (bytes > LIMIT) problems.push(`${p} is ${bytes} bytes of source, over the ${LIMIT}-byte limit`)

// 4. Registration: the repo's runner test (needs docs/tools installed).
const docsTools = record(runCommand("cd docs/tools && bun install --frozen-lockfile"))
const runners = record(runCommand("node --test scripts/test-runners.test.mjs"))
artifacts.push(writeArtifact(ID, "test-runners.txt", `$ (cd docs/tools && bun install --frozen-lockfile)\nexit ${docsTools.exit}\n$ node --test scripts/test-runners.test.mjs\nexit ${runners.exit}\n${scrub(runners.stdout).split("\n").filter((l) => /^(✔|✖|ℹ)/.test(l)).join("\n")}\n`))
if (runners.exit !== 0) problems.push("scripts/test-runners.test.mjs failed")
const provenance = record(runCommand("node docs/tools/check-public-provenance.mjs"))
if (provenance.exit !== 0) problems.push("docs/tools/check-public-provenance.mjs failed")

// 5. Conformance with the hand-written lowerer's goldens, after the normalisation of design 5.3.
const lang = await import(join(ROOT, "packages/lang/src/index.mjs"))
const tweetDef = readDefinition(join(ROOT, "packages/lang-cli/test/fixtures/tweet/language.lang"))
const tweet = lang.compileDefinition(tweetDef)
const goldens = join(ROOT, "packages/lang/test/cases/tweet")
const conformance = { normalisation: "drop the kit's prelude and `__tweetfixture.` prefixes; drop the reference's footer imports", reference: JSON.parse(readFileSync(join(goldens, "reference.json"), "utf8")), inputs: [] }
for (const name of ["lower-test", "shower-thought", "launch-thread", "with-main"]) {
  const source = readFileSync(join(goldens, `${name}.tweet`), "utf8"), reference = readFileSync(join(goldens, `${name}.reference.vibe`), "utf8")
  const l = lang.lower(tweet, source)
  const kit = l.code.slice(l.preludeLength).replaceAll("__tweetfixture.", "")
  let ref = reference.replace(/(import (type )?\{ [^}]* \} from "fucorytweetlang"\n)+$/, "")
  if (!source.endsWith("\n")) ref = ref.replace(/\n$/, "")
  const declarations = JSON.parse(readFileSync(join(goldens, `${name}.reference.json`), "utf8")).declarations
  const index = l.declarations.map(({ kind, name: n, line, exported }) => ({ kind, name: n, line, exported }))
  const entry = { input: `packages/lang/test/cases/tweet/${name}.tweet`, kit: sha(kit), golden: sha(ref), equal: kit === ref, declarations: index.length, declarationsEqual: JSON.stringify(index) === JSON.stringify(declarations), preludeLength: l.preludeLength }
  conformance.inputs.push(entry)
  if (!entry.equal || !entry.declarationsEqual) problems.push(`${name}: the kit's lowering differs from the hand-written lowerer's`)
}
artifacts.push(writeArtifact(ID, "conformance.json", conformance))

// 6. Command transcripts on scratch copies of both fixtures.
const { scratchProject, fixtures } = await import(join(ROOT, "packages/lang-cli/test/support/testing.mjs"))
const bin = join(ROOT, "packages/lang-cli/bin/vibe-lang.mjs")
function transcript(root, steps) {
  let text = ""
  for (const [argv, env] of steps) {
    const r = runCommand(`node ${bin} ${argv}`, { cwd: root, env, echo: false })
    commands.push({ command: `vibe-lang ${argv}${env ? ` (${Object.entries(env).map(([k, v]) => `${k}=${v}`).join(" ")})` : ""}`, exit: r.exit })
    text += `$ ${env ? `${Object.entries(env).map(([k, v]) => `${k}=${v}`).join(" ")} ` : ""}vibe-lang ${argv}\nexit ${r.exit}\n${r.stdout}${r.stderr ? `--- stderr\n${r.stderr}` : ""}\n`
  }
  return scrub(text, { [root]: "<scratch>", [bin]: "<vibe-lang>" })
}
const { tweet: tweetRoot, eth: ethRoot } = fixtures()
const t = scratchProject({ from: tweetRoot })
const bad = runCommand(`node ${bin} check cases/bad.tweet --json`, { cwd: t.root, echo: false })
commands.push({ command: "vibe-lang check cases/bad.tweet --json", exit: bad.exit })
const badJson = JSON.parse(bad.stdout)
artifacts.push(writeArtifact(ID, "diagnostics-bad.json", { command: "vibe-lang check cases/bad.tweet --json", exit: bad.exit, ...badJson }))
const terse = runCommand(`node ${bin} check cases/bad.tweet --terse`, { cwd: t.root, echo: false })
commands.push({ command: "vibe-lang check cases/bad.tweet --terse", exit: terse.exit })
artifacts.push(writeArtifact(ID, "diagnostics-bad.terse.txt", terse.stdout))
const expected = ["LK0101 9:3", "LK0102 10:9", "TS2322 17:9", "TW2101 18:7", "LK0102 19:12", "LK0210 22:14", "TW2201 27:8", "TW2202 28:6"]
if (JSON.stringify(badJson.diagnostics.map((d) => `${d.code} ${d.line}:${d.column}`)) !== JSON.stringify(expected)) problems.push("bad.tweet does not give exactly the eight expected diagnostics")
// Feature 10's goldens are compared byte for byte with what the bin prints (packages/lang-cli/test/cases).
const caseText = (name) => readFileSync(join(ROOT, "packages/lang-cli/test/cases", name), "utf8")
if (bad.stdout !== caseText("bad.json") || terse.stdout !== caseText("bad.terse.txt")) problems.push("check cases/bad.tweet --json / --terse differs from its committed golden")
// The eth slice's bad.eth: every defect kind the slice raises, a loader's own code (SOL) included, in one pass.
const ethBadScratch = scratchProject({ from: ethRoot })
const ethBad = runCommand(`node ${bin} check cases/bad.eth --json`, { cwd: ethBadScratch.root, echo: false })
commands.push({ command: "vibe-lang check cases/bad.eth --json", exit: ethBad.exit })
const ethBadJson = JSON.parse(ethBad.stdout)
artifacts.push(writeArtifact(ID, "diagnostics-bad.eth.json", { command: "vibe-lang check cases/bad.eth --json", exit: ethBad.exit, ...ethBadJson }))
const ethTerse = runCommand(`node ${bin} check cases/bad.eth --terse`, { cwd: ethBadScratch.root, echo: false })
commands.push({ command: "vibe-lang check cases/bad.eth --terse", exit: ethTerse.exit })
artifacts.push(writeArtifact(ID, "diagnostics-bad.eth.terse.txt", ethTerse.stdout))
ethBadScratch.cleanup()
const ethExpected = ["LK0110 3:14", "LK0110 4:15", "LK0104 9:8", "LK0105 12:8", "SOL 18:5", "ES2101 22:7", "LK0006 26:12"]
if (JSON.stringify(ethBadJson.diagnostics.map((d) => `${d.code} ${d.line}:${d.column}`)) !== JSON.stringify(ethExpected)) problems.push("bad.eth does not give exactly the seven expected diagnostics")
if (ethBad.exit !== 1 || ethBad.stdout !== caseText("bad.eth.json") || ethTerse.stdout !== caseText("bad.eth.terse.txt")) problems.push("check cases/bad.eth --json / --terse differs from its committed golden")
const tweetRun = transcript(t.root, [
  ["run examples/shower-thought.tweet"], ["run examples/launch-thread.tweet --schedule --live"],
  ["run cases/boom.tweet"], ["run cases/boom.tweet", { VIBE_LANG_FRAME_PROBE: "1" }], ["run cases/boom-line1.tweet"],
  ["compile --stdout examples/shower-thought.tweet"], ["compile --out-dir out examples/shower-thought.tweet examples/launch-thread.tweet"], ["compile examples/with-main.tweet"],
  ["build"], ["build --check"], ["registry --check"],
])
// Recovery and usage: one diagnostic per defect (D4, 7.1), also for a defaulted repeat field, a line-leading division,
// a regex after a comment, a BOM and a missing required field; a division after `a++`; a missing file (exit 2).
const recoveryCases = {
  "adv/kinds.tweet": "voice Will {\n  about 3\n}\nschedule S {\n  post Nope\n  at 5\n}\n",
  "adv/unclosed.tweet": "voice Open {\n  about \"never closed\"\n\nthought T \"x\"\ntweet A from T {\n  voice Open\n}\n",
  "adv/header.tweet": "voice Will x {\n  about \"x\"\n}\nthought T \"x\"\n",
  "adv/incr.tweet": "let a = 1\nexport function f() { return a++ / 2 }\nvoice Will { about \"x\" }\n",
  "adv/gates.tweet": "rubric R {\n  hook >= banana\n}\nconst bad: number = \"x\"\ntweet X from Nope {\n  variants 3\n}\n",
  "adv/empty-rubric.tweet": "rubric R {\n}\nconst bad: number = \"x\"\n",
  "adv/divline.tweet": "function f(a: number, b: number): number {\n  return (a + 1\n    / (b)) + g(\"x/y\", 2)\n}\nfunction g(s: string, n: number): number { return n }\nvoice Will {\n  about \"x\"\n  colour \"y\"\n}\n",
  "adv/regex-comment.tweet": "export function f(s: string) { return /* c */ /[\"{]/.test(s) }\nvoice Will {\n  about \"x\"\n  colour \"y\"\n}\n",
  "adv/bom.tweet": "\uFEFFvoice Will {\n  about \"x\"\n  colour \"y\"\n}\n",
  "adv/missing-at.tweet": "thought T \"x\"\ntweet P from T { stages gate }\nschedule S { post P }\n",
}
mkdirSync(join(t.root, "adv"), { recursive: true })
for (const [name, text] of Object.entries(recoveryCases)) writeFileSync(join(t.root, name), text)
const recovery = transcript(t.root, [
  ["check adv/kinds.tweet --terse"], ["check adv/unclosed.tweet --terse"], ["compile --stdout adv/unclosed.tweet"], ["check adv/header.tweet --terse"],
  ["check adv/incr.tweet"], ["compile --stdout adv/incr.tweet"], ["check nonexist.tweet"], ["compile --stdout nonexist.tweet"],
  ["check adv/gates.tweet --terse"], ["check adv/empty-rubric.tweet --terse"], ["compile --stdout adv/empty-rubric.tweet"], ["check adv/divline.tweet --terse"],
  ["check adv/regex-comment.tweet --terse"], ["check adv/bom.tweet --terse"], ["check adv/missing-at.tweet --terse"],
])
// A template literal nested past the scanner's 1,000-deep cap (design 6.1 totality): no crash, the rest is template text.
const nested = (d) => `${"`a${".repeat(d)}x${"}`".repeat(d)}`
writeFileSync(join(t.root, "adv/deep.tweet"), `export const s = ${nested(1500)}\nvoice Will {\n  about "x"\n  colour "y"\n}\n`)
const deep = transcript(t.root, [["check adv/deep.tweet --terse --no-typecheck"]])
if (!/exit 0\n/.test(deep) || /RangeError|at .*scan\.mjs/.test(deep)) problems.push("a 1,500-deep nested template literal crashed `vibe-lang check`")
artifacts.push(writeArtifact(ID, "recovery.tweet.txt", `${Object.entries(recoveryCases).map(([n, x]) => `# ${n}\n${x}`).join("\n")}\n# adv/deep.tweet: \`export const s = \` and a template literal nested 1,500 deep, then the voice form of adv/bom.tweet\n\n${recovery}${deep}`))
const terseCodes = (argv) => (recovery.split(`$ vibe-lang ${argv}\n`)[1] ?? "").split("\n$ ")[0].split("\n").slice(1).filter((l) => /^adv\//.test(l)).map((l) => l.split(" ").slice(0, 2).join(" "))
const wantRecovery = { "check adv/kinds.tweet --terse": ["adv/kinds.tweet:2:9 LK0102", "adv/kinds.tweet:5:8 TS2304", "adv/kinds.tweet:6:6 LK0102"], "check adv/unclosed.tweet --terse": ["adv/unclosed.tweet:1:12 LK0006"], "check adv/header.tweet --terse": ["adv/header.tweet:1:12 LK0001"],
  "check adv/gates.tweet --terse": ["adv/gates.tweet:2:11 LK0103", "adv/gates.tweet:4:7 TS2322", "adv/gates.tweet:5:14 TS2304"], "check adv/empty-rubric.tweet --terse": ["adv/empty-rubric.tweet:3:7 TS2322"],
  "check adv/divline.tweet --terse": ["adv/divline.tweet:8:3 LK0101"], "check adv/regex-comment.tweet --terse": ["adv/regex-comment.tweet:4:3 LK0101"], "check adv/bom.tweet --terse": ["adv/bom.tweet:3:3 LK0101"],
  "check adv/missing-at.tweet --terse": ["adv/missing-at.tweet:3:10 LK0105"] }
for (const [argv, want] of Object.entries(wantRecovery)) if (JSON.stringify(terseCodes(argv)) !== JSON.stringify(want)) problems.push(`\`vibe-lang ${argv}\` did not give one diagnostic per defect`)
if (!/\$ vibe-lang check adv\/incr\.tweet\nexit 0\n/.test(recovery) || !/\$ vibe-lang check nonexist\.tweet\nexit 2\n/.test(recovery)) problems.push("the division after a++ or the missing-file usage error did not behave as specified")
writeFileSync(join(t.root, "language.ts"), readFileSync(join(t.root, "language.ts"), "utf8").replace("variants: { type: \"int\", default: 6 }", "variants: { type: \"int\", default: 5 }"))
const tweetStale = transcript(t.root, [["build --check"]])
const listing = runCommand("find out -type f | sort", { cwd: t.root, echo: false }).stdout
artifacts.push(writeArtifact(ID, "run.tweet.txt", `${tweetRun}$ find out -type f | sort\n${listing}\n# after editing language.ts (variants default 6 -> 5)\n${tweetStale}`))
if (!/cases\/boom\.tweet:11:1/.test(tweetRun) || /boom\.tweet\.vibe:/.test(tweetRun) || !/frame-probe: .*\/cases\/boom\.tweet:11:1/.test(tweetRun) || !/cases\/boom-line1\.tweet:1:47/.test(tweetRun)) problems.push("a tweet boom frame does not name the language file and column")
if (!/\$ vibe-lang build --check\nexit 0/.test(tweetRun) || !/exit 1\n.*LK0402/s.test(tweetStale)) problems.push("build / build --check did not behave as specified on the tweet fixture")
t.cleanup()
const e = scratchProject({ from: ethRoot })
const ethRun = transcript(e.root, [
  ["run cases/host-ledger.eth"], ["run cases/boom.eth"], ["run cases/boom-line1.eth"],
  ["check examples/ledger.eth --no-typecheck --terse"], ["compile --stdout cases/boom-line1.eth"], ["build"], ["build --check"], ["registry --check"],
])
artifacts.push(writeArtifact(ID, "run.eth.txt", ethRun))
if (!/cases\/boom\.eth:6:1/.test(ethRun) || !/cases\/boom-line1\.eth:1:47/.test(ethRun) || /\.eth\.vibe:\d/.test(ethRun)) problems.push("an eth boom frame does not name the language file and column")
if (!/bob 1000036893488147419103232n/.test(ethRun)) problems.push("the eth host program did not print its bigints")
e.cleanup()

// 7. The proof.
const proof = {
  id: ID, features: [1, 2, 10, 13], commands, tests, perPackage, sourceBytes, limit: LIMIT,
  budgets: { "packages/lang-syntax": 35000, "packages/lang": 35000, "packages/lang-cli": 37200, "packages/lang-ontology": 7000, "packages/lang-quality": 4000 },
  artifacts: [...artifacts, `artifacts/lang-kit/${ID}/proof.json`],
  languages: {
    tweet: "covered",
    eth: "deferred: code-forms (lowering of code-bearing forms needs vibelang-lang-code; the definition, scanner dialects, named prelude, frame chain, runtime and eth-lang reference are covered here)",
  },
  featureStatus: [
    { feature: 1, status: "prototype", reduced: ["code-bearing forms lower only once vibelang-lang-code lands (wave 1); without it they are LK0309 and blank lines"] },
    { feature: 2, status: "prototype", reduced: ["compile-time graph, LK0210/LK0211 and three-valued rules only; guards, Durable.task actions, conformance and the declared graph are ontology-runtime's (wave 1)", "no `service` lowering (design D23)"] },
    { feature: 10, status: "full", reduced: ["explain of TS/EK codes needs vibelang-lang-dev's code table (cli-dev); without it explain exits 2 with that reason", "--terse keeps each message's first sentence only, as design 8.2 specifies: repair hints (Did you mean, valid keys, a rule's evidence) are in the default and --json output", "compiler (TS) diagnostics carry a start position only: vibelang 0.0.15 reports no end", "the eth slice's SOL diagnostic comes from the slice's scripted solidity loader, not a real solc"] },
    { feature: 13, status: "full", reduced: ["the registry page and its data are registry-site's (wave 1)"] },
  ],
  contractChanges: [
    { path: "packages/lang-syntax (new package) + packages/lang (amendment 5)", change: `Applied: vibelang-lang is split. packages/lang-syntax (vibelang-lang-syntax 0.0.1: private, zero dependencies, browser-safe, no bun.lock since it has nothing to lock) holds scan.mjs, map.mjs, diagnostics.mjs (with the non-LK03xx texts of messages.json), parse.mjs and lower.mjs: ${sourceBytes["packages/lang-syntax"]} bytes. vibelang-lang keeps definition.mjs (shape.json, definition-schema.json, the LK03xx texts and a local say), registry.mjs, sha256.mjs and sourcemap.mjs: ${sourceBytes["packages/lang"]} bytes. It depends on vibelang-lang-syntax through link:../lang-syntax and re-exports it from index.mjs and a one-line src/scan.mjs (src/scan.d.mts re-exports its types), so every import path of design section 10 is unchanged and index.d.mts still declares every signature. Registered as the twelfth kit package: a lang-kit-syntax target in PACKAGE.ts (every other lang-kit-* target lists it as a sibling), a runner row, the ci.sh install loop, scripts/lang-kit/install.sh and footprint.mjs.`, why: "Wave 0 measured vibelang-lang at 50,412 bytes against the 40,000-byte limit; the maintainer authorised the split (amendment 5). code-forms now owns packages/lang-syntax/src/{scan,parse,lower}.mjs instead of the packages/lang copies.", blocking: false },
    { path: "design section 3 budget table (lang)", change: "The wave-0 total of 33 kB for packages/lang is replaced by one budget per half: 35,000 bytes each before code-forms (40,000 less code-forms' 5 kB), so both stay under 40,000 after code-forms adds its parser features.", why: "Amendment 5: both packages must stay under 40 kB after code-forms adds its parser features.", blocking: false },
    { path: "design 6.1 (scanner totality and regex preceders)", change: "Template literals nested more than 1,000 deep are scanned as template text to the end of the file instead of recursing further, so the scanner never overflows the stack; `instanceof`, `new` and `delete` are regex preceders (not after a `.`). `{} / 2` is still read as a regex, because the design's preceder table lists `}` and a block followed by a regex is the more common shape.", why: "A 5,000-deep nested template threw RangeError and crashed `vibe-lang check`; `x instanceof /}/` hid a brace from the bracket count.", blocking: false },
    { path: "packages/lang/src/parse.mjs (code-forms, wave 1)", change: "The core parser no longer reads header.parts, code:params islands, code:foreign bodies under their dialect, optional pattern groups or the host statements of a code:block body. For a code-bearing form it finds the body (findTopLevel to the first `{` at depth 0, then matchClose in the vibe dialect) and reports no LK0007, so the declaration is LK0309 and blank lines without the plug-in.", why: "The plan lists these as code-forms' core additions (at most 5 kB over the four core files); the foundation had implemented them early, over its 33 kB budget. Every foundation test, both fixtures and the eth slice's LK0309 lines are unchanged.", blocking: false },
    { path: "design 6.1 (vibe dialect regex preceders)", change: "Whether a `/` starts a regex is decided by the last code character before it, across blanks, line breaks and comments (a line's trailing `//` comment is found by scanning that line); a line start is no longer a regex preceder by itself. A leading U+FEFF counts as indentation on line 1.", why: "A line that starts with `/` continues the expression above it (a division) in JavaScript, and `return /* c */ /x/` is a regex; both were misclassified and hid later forms. A BOM hid a form on line 1.", blocking: false },
    { path: "design 9.3 (Unknown) and 8.4 LK0101", change: "A required field that was not written (already LK0105) is Unknown to the rules instead of Absent; LK0101 in a form with no keyed field appends the keyless pattern field's `error` text instead of an empty key list (messages.json: LK0101 takes %more, new LK0101.keys).", why: "One defect gave LK0105 and a rule error (TW2202) at the same position, and `rubric R { nonsense <= 3 }` printed `Valid keys: .`.", blocking: false },
    { path: "packages/*/package.json (the twelve)", change: "Additive: a `files` list covering every exports target and bin; only lang-cli ships test/support and test/fixtures (for ./testing). The only bun.lock change is packages/lang's new link: edge to ../lang-syntax; every frozen install passes.", why: "Without it a published package would ship its tests; the fixture README is now the fixture's own text.", blocking: false },
    { path: "packages/lang-cli", change: `Budget: vibelang-lang-cli measures ${sourceBytes["packages/lang-cli"]} bytes against its 37,200-byte budget (under the 40,000 limit).`, why: "Loading, check, run with the frame hook, build, the registry check, the dispatcher and seven commands.", blocking: false },
    { path: "packages/lang-ontology/src/ontology.mjs", change: `Budget: ${sourceBytes["packages/lang-ontology"]} bytes against the 7,000-byte budget of ontology.mjs.`, why: "Three-valued evaluation with anchoring, related positions and undecided reporting.", blocking: false },
    { path: "packages/lang-quality/src/sample.mjs", change: `Budget: ${sourceBytes["packages/lang-quality"]} bytes against the 4,000-byte budget of sample.mjs (before code-forms adds code-bearing forms).`, why: "Nine mutation kinds and a ref-aware sampler.", blocking: false },
    { path: "design 7.4 (run project)", change: "The run project is written as <root>/.vibelang-run-<pid>.tsconfig.json for the duration of the run (and removed after), not .vibelang/run/tsconfig.json; scaffolded .gitignore files should list `.vibelang-run-*` (scaffold package).", why: "vibelang/register 0.0.15 (workspaceProject) gives VIBELANG_PROJECT only the modules under that config's own directory, so a config under .vibelang/run cannot own examples/*.tweet.vibe (ERR_VIBELANG_PROJECT).", blocking: false },
    { path: "design 7.2 (key segments)", change: "An emitted field key (`voice: `) maps to its value token, not to its key token.", why: "The compiler reports an object-literal property mismatch at the property name; mapping the key to the value gives acceptance test 1's positions (TS2322 17:9, the suppressed TS2741 at 22:14) and TS2552 9:9 of test 3.", blocking: false },
    { path: "design 6 rule 10 and 7.1 (recovery)", change: "An unclosed `{` (LK0006) or an unreadable header (LK0001) takes the following indented, blank and `}` lines into the broken declaration (instead of only the rest of its line), parses the statements of an unclosed body, and reports no LK0105 for it; a declaration with kit errors is still emitted as a record (so references to it do not become TS2304), and a required field that is absent or wrong there is emitted as `null!`, so the compiler adds no TS2741.", why: "One defect, one diagnostic (D4): previously the body lines leaked into host text (TS1435) and the record cascaded TS2741 / LK0105.", blocking: false },
    { path: "design 6.1 (vibe dialect regex preceders)", change: "A `/` after a postfix `++` or `--` is a division; a `/` after `)` starts a regex only when that parenthesis closes the condition of `if`, `while`, `for` or `with`.", why: "`a++ / 2` was read as a regex that hid every later form; `if (x) /re/` disagreed with the compiler's --estree oracle.", blocking: false },
    { path: "design 8.3 (exit codes)", change: "`check`, `compile` and `run` given a file that does not exist print `No such file: <path>.` and exit 2 (usage error), before loading the language.", why: "It used to throw an uncaught ENOENT and exit 1.", blocking: false },
    { path: "packages/lang-editor/src/lsp/index.d.mts (design 10.6)", change: "serveLsp's streams are typed structurally (`LspStreams`: input `AsyncIterable<Uint8Array | string>`, output `{ write(chunk) }`) instead of NodeJS.ReadableStream / NodeJS.WritableStream; process.stdin and process.stdout fit.", why: "lang-editor does not depend on @types/node, so the NodeJS namespace did not type-check; scripts/lang-kit/dts-check.mjs now type-checks every package's declarations on their own.", blocking: false },
    { path: "packages/lang-cli/index.d.mts, packages/lang-ontology/index.d.mts", change: "Additive: RunOptions.args (arguments after `--`); evaluatePredicate's optional third parameter `visit`.", why: "`run <file> -- args` and rule messages that show the deciding values.", blocking: false },
    { path: "packages/lang-cli/test/fixtures/eth (code-forms, wave 1)", change: "cases/boom.eth throws from host code under the named prelude (and cases/boom-line1.eth on line 1); the throw inside a `query` body and the expected diagnostics of cases/bad.eth need the code-forms plug-in and are left to code-forms, which owns the eth fixture in wave 1.", why: "Without vibelang-lang-code a code-bearing declaration lowers to blank lines (LK0309).", blocking: false },
  ],
  needsMaintainerReview: [
    { path: "PACKAGE.ts", what: "Twelve S.Shell.Test targets lang-kit-syntax, lang-kit-lang ... lang-kit-quality (helper langKitTest), each running packages/<dir>/test/run.sh with its lockfile (lang-syntax has none), its link: siblings (lang-syntax is one of every other target's), the shared fixtures and scripts/lang-kit as data; dev, agent and quality also list packages/runtime/src/**. Not executed here (no smthrs)." },
    { path: "scripts/test-runners.test.mjs", what: "Twelve `runs` rows [packages/<dir>/test/*.test.mjs, packages/<dir>/test/run.sh, test/*.test.mjs]; each matches a test file that exists in wave 0." },
    { path: "scripts/ci.sh", what: "The twelve kit directories join the frozen install loop, followed by `sh scripts/lang-kit/install.sh --link-only --runtime`. The kit pins Effect 4.1.1 (what language repos use) while the repo's runtime develops on 4.1.6 and CI shares one Effect for packages/runtime; --runtime builds packages/runtime with tsc and copies it into packages/lang-cli/node_modules/vibelang-runtime, so an existing runtime target that runs `rm -rf dist` in packages/runtime must not run concurrently with that copy." },
  ],
  notRun: [
    ...notRun,
    { check: "smthrs targets lang-kit-* (PACKAGE.ts)", reason: "smthrs is not installed on this machine; the targets are checked by reading" },
    { check: "uphill footprint metric", reason: "uphill is not installed; scripts/lang-kit/footprint.mjs implements the same selection and ran" },
    { check: "scripts/ci.sh end to end", reason: "needs smthrs and the Go compiler build; the edited install lines were not executed through ci.sh (the same installs ran through scripts/lang-kit/install.sh --runtime)" },
    { check: "scripts/e2e.sh and anything that builds the Go compiler", reason: "Go is not installed; the published vibelang 0.0.15 is used throughout" },
    { check: "solc, vyper and any chain", reason: "the eth slice's loaders are scripted (as eth-lang's own tests script its Compiler service)" },
  ],
  problems,
}
writeProof(ID, proof)
console.log(`foundation proof: ${tests.pass} passed, ${tests.fail} failed across ${tests.files} test files; ${problems.length ? `${problems.length} problem(s):\n- ${problems.join("\n- ")}` : "no problems"}`)
process.exitCode = problems.length ? 1 : 0
