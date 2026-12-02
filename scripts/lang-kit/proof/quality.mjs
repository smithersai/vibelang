// Proof of the `quality` work package (feature 12, design 10.10 and 15.2): runs the plan's validation commands, then
// produces artifacts/lang-kit/quality/** from real runs on scratch copies of both fixture languages: fuzz-report.json
// (the kit's fuzz targets through `vibe-lang quality --json`, and the control against fucorytweetlang's hand-written
// lowerer), defects.tweet.json and defects.eth.json, bench.json, eval-replay.json, the two explain transcripts and
// proof.json. Exits non-zero when a test fails, an artifact is missing, lang-quality is over 40 kB, or the control's
// repository exists and the control did not run or did not rediscover both defects (D25).
import { spawnSync } from "node:child_process"
import { existsSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { LIMIT, ROOT, measureFootprint, runCommand, runNodeTests, scrub, writeArtifact, writeProof } from "./lib.mjs"

const ID = "quality", SEED = 20261201, EXECUTIONS = 1000, CONTROL_EXECUTIONS = 5000
const commands = [], problems = [], artifacts = [], notRun = [], observations = []
const record = (r) => (commands.push({ command: scrub(r.command), exit: r.exit }), r)
const need = (ok, text) => ok || problems.push(text)

// 1. The plan's validation commands, in order (this script is the last).
need(record(runCommand("sh scripts/lang-kit/install.sh")).exit === 0, "install.sh failed")
const suite = record(runNodeTests("packages/lang-quality/test/run.sh"))
need(suite.exit === 0 && suite.counts.fail === 0 && suite.counts.pass > 0, `sh packages/lang-quality/test/run.sh: exit ${suite.exit}, ${suite.counts.fail} failing`)
const ownFiles = readdirSync(join(ROOT, "packages/lang-quality/test")).filter((f) => /^quality-.*\.test\.mjs$/.test(f)).sort()
const explain = {}
for (const [lang, code] of [["tweet", "TW2201"], ["eth", "ES2101"]]) {
  const r = record(runCommand(`node packages/lang-cli/bin/vibe-lang.mjs --lang packages/lang-cli/test/fixtures/${lang} explain ${code}`))
  explain[code] = r
  need(r.exit === 0 && /\nFails:\n {2}\S/.test(r.stdout) && /\nPasses:\n {2}\S/.test(r.stdout), `explain ${code} did not print a failing and a passing program (exit ${r.exit})`)
  artifacts.push(writeArtifact(ID, `explain.${code}.txt`, `$ ${r.command}\n# exit ${r.exit}\n${scrub(r.stdout)}`))
}
const footprint = record(runCommand("node scripts/lang-kit/footprint.mjs"))
const bytes = measureFootprint()["packages/lang-quality"]
need(bytes <= LIMIT, `packages/lang-quality is ${bytes} bytes of source, over ${LIMIT}`)
if (footprint.exit !== 0) observations.push(`node scripts/lang-kit/footprint.mjs exited ${footprint.exit}: ${footprint.stdout.split("\n").filter((l) => l.includes("OVER")).join("; ")}`)
need(record(runCommand("node scripts/lang-kit/dts-check.mjs")).exit === 0, "a kit package's declaration files do not type-check")
need(record(runCommand("node docs/tools/check-public-provenance.mjs")).exit === 0, "docs/tools/check-public-provenance.mjs failed")
const registration = record(runCommand("(cd docs/tools && bun install --frozen-lockfile) && node --test scripts/test-runners.test.mjs"))
need(registration.exit === 0, "scripts/test-runners.test.mjs failed (every quality-*.test.mjs must match the lang-quality row)")
const scanSingle = record(runCommand("node --test packages/lang/test/core-scan-single.test.mjs"))
const scanOffenders = [...(scanSingle.stdout + scanSingle.stderr).matchAll(/'(lang-[\w-]+\/src\/[^']+) matches/g)].map((m) => m[1])
need(!scanOffenders.some((f) => f.startsWith("lang-quality/")), `D26: lang-quality sources hold a classifier: ${scanOffenders.join(", ")}`)
if (scanSingle.exit !== 0) observations.push(`packages/lang/test/core-scan-single.test.mjs (D26) fails on files of other wave-3 packages, not this one: ${[...new Set(scanOffenders)].join(", ")}`)

// 2. Scratch copies of both fixtures with recorded examples, through the real bin.
const testing = await import(join(ROOT, "packages/lang-cli/test/support/testing.mjs"))
const { loadLanguage } = await import(join(ROOT, "packages/lang-cli/src/index.mjs"))
const { seededDefects } = await import(join(ROOT, "packages/lang-quality/src/index.mjs"))
const { KINDS } = await import(join(ROOT, "packages/lang-quality/src/sample.mjs"))
const { evalFiles } = await import(join(ROOT, "packages/lang-quality/src/quality.mjs"))
const { evalReplay } = await import(join(ROOT, "packages/lang-quality/test/fixtures/eval-replay.mjs"))
const control = await import(join(ROOT, "packages/lang-quality/test/fixtures/control.mjs"))
const bin = join(ROOT, "packages/lang-cli/bin/vibe-lang.mjs")
const EXAMPLES = { tweet: ["shower-thought.tweet", "launch-thread.tweet"], eth: ["ledger.eth"] }
const fuzz = { seed: SEED, executionsPerFixture: {}, findingsOnTheKit: {}, properties: {}, replays: {} }, benches = {}, evals = {}

for (const lang of ["tweet", "eth"]) {
  const p = testing.scratchProject({ from: testing.fixtures()[lang] }), s = (t) => scrub(t ?? "", { [p.root]: "<scratch>" })
  const cli = (args) => {
    const r = spawnSync(process.execPath, [bin, ...args], { cwd: p.root, encoding: "utf8", maxBuffer: 1 << 28, timeout: 1_800_000 })
    commands.push({ command: `(scratch ${lang} copy) vibe-lang ${args.join(" ")}`, exit: r.status })
    return { code: r.status, out: r.stdout ?? "", err: r.stderr ?? "" }
  }
  try {
    for (const example of EXAMPLES[lang]) need(cli(["replay", `examples/${example}`, "--record", "--live"]).code === 0, `${lang}: recording examples/${example} failed`)
    const q = cli(["quality", "--json", "--seed", String(SEED), "--executions", String(EXECUTIONS)])
    need(q.code === 0, `${lang}: vibe-lang quality exited ${q.code}: ${s(q.err).slice(0, 400)}`)
    const report = q.code === 0 || q.out.startsWith("{") ? JSON.parse(q.out) : undefined
    if (report) {
      fuzz.executionsPerFixture[lang] = { parser: EXECUTIONS, structure: 2 * EXECUTIONS, total: report.fuzz.executions }
      fuzz.findingsOnTheKit[lang] = report.fuzz.findings
      fuzz.properties[lang] = Object.fromEntries(Object.entries(report.properties).map(([k, v]) => [k, { ...v, ...(report.problems[k] && { problems: report.problems[k] }) }]))
      fuzz.replays[lang] = report.replays
      need(report.fuzz.executions === 3 * EXECUTIONS, `${lang}: ${report.fuzz.executions} executions, ${3 * EXECUTIONS} expected`)
      need(report.replays.length === EXAMPLES[lang].length && report.replays.every((x) => x.ok), `${lang}: replays ${JSON.stringify(report.replays)}`)
      need(report.skipped.length === 0, `${lang}: checks not run: ${JSON.stringify(report.skipped)}`)
      // Every rule code, mutation kind and rejecting literal rule, each produced by exactly one mutant.
      const loaded = await loadLanguage({ cwd: p.root }), defects = seededDefects(loaded, { seed: SEED })
      const literal = (loaded.language.definition.rewrite?.literals ?? []).filter((r) => r.kind === "unit" || r.hook).map((r) => (r.kind === "unit" ? "literal:unit" : `literal:${r.id}`))
      const wanted = [...new Set(loaded.language.rules.map((r) => r.code)), ...KINDS, ...literal], counts = Object.fromEntries(wanted.map((k) => [k, defects.filter((d) => d.kind === k).length]))
      const exactlyOnce = Object.values(counts).every((n) => n === 1) && defects.length === wanted.length
      need(exactlyOnce, `${lang}: defect kinds ${JSON.stringify(counts)}`)
      need(report.defects.length === defects.length && report.defects.every((d) => d.ok), `${lang}: defects not confirmed by check: ${JSON.stringify(report.defects.filter((d) => !d.ok))}`)
      artifacts.push(writeArtifact(ID, `defects.${lang}.json`, {
        producedBy: "node scripts/lang-kit/proof/quality.mjs", language: loaded.language.name, seed: SEED,
        expected: wanted, producedOnce: counts, everyKindExactlyOnce: exactlyOnce,
        checkedBy: `vibe-lang quality --json --seed ${SEED} (each base and mutant through check in one checkVirtual invocation)`,
        defects: defects.map((d) => ({ ...d, ...report.defects.find((r) => r.kind === d.kind && r.expect === d.expect) })),
      }))
    }
    const b = cli(["bench", "--json", "--rounds", "5"])
    need(b.code === 0, `${lang}: bench exited ${b.code}`)
    benches[lang] = b.code === 0 ? JSON.parse(b.out) : { exit: b.code, stderr: s(b.err) }
    const loaded = await loadLanguage({ cwd: p.root }), e = await evalReplay(p.root, loaded, evalFiles(loaded, { seed: SEED }))
    commands.push({ command: `(scratch ${lang} copy) vibelang -p evals/tsconfig.json --noEmit (the generated eval file)`, exit: e.typecheck.exit })
    commands.push({ command: `(scratch ${lang} copy) node --import vibelang/register evals/record.mjs (Test.record over a scripted LanguageModel)`, exit: e.record.exit })
    for (const [k, label] of [["baseline", "vibelang eval --update"], ["replay", "vibelang eval"], ["flipped", "vibelang eval (one recorded answer flipped to its mutant)"]]) commands.push({ command: `(scratch ${lang} copy) ${label}`, exit: e[k].exit })
    evals[lang] = {
      evalFile: `${loaded.language.name}.eval.vibe`, cases: e.record.calls,
      typecheck: { command: "vibelang -p evals/tsconfig.json --noEmit --pretty false (published compiler 0.0.15)", exit: e.typecheck.exit, output: s(e.typecheck.output) },
      recording: { how: e.record.how, credentials: "none: the scripted layer answers each prompt with the case's reference program; no network", exit: e.record.exit, calls: e.record.calls, scores: (() => { try { return JSON.parse(e.record.output.split("\n").at(-1)) } catch { return s(e.record.output) } })() },
      baseline: { command: "vibelang eval --update", exit: e.baseline.exit },
      replay: { command: "vibelang eval", exit: e.replay.exit, output: s(e.replay.out) },
      flipped: { case: e.flipped.case, command: "vibelang eval", exit: e.flipped.exit, output: s(e.flipped.out) },
    }
    need(e.typecheck.exit === 0 && e.record.exit === 0 && e.baseline.exit === 0 && e.replay.exit === 0 && e.flipped.found && e.flipped.exit === 1, `${lang}: eval replay ${JSON.stringify({ typecheck: e.typecheck.exit, record: e.record.exit, baseline: e.baseline.exit, replay: e.replay.exit, flipped: e.flipped.exit })}`)
  } finally {
    p.cleanup()
  }
}
for (const lang of ["tweet", "eth"]) need(fuzz.findingsOnTheKit[lang]?.length === 0, `${lang}: fuzz findings on the kit: ${JSON.stringify(fuzz.findingsOnTheKit[lang])?.slice(0, 600)}`)

// 3. The control: the same structure fuzzer aimed at fucorytweetlang's hand-written lowerer (read only).
const repo = control.tweetRepo()
if (repo.exists) {
  const history = runCommand(`git -C ${JSON.stringify(repo.path)} log --format="%h %cs %s" ${control.HISTORICAL}^..HEAD -- src/compiler/Lower.vibe`, { echo: false })
  const builds = [["dist", "dist"], [`git:${control.HISTORICAL}`, "pre-hardening source"]].map(([which, label]) => {
    const r = control.runControl(which, { seed: SEED, executions: CONTROL_EXECUTIONS })
    commands.push({ command: `node packages/lang-quality/test/fixtures/control.mjs ${which} ${SEED} ${CONTROL_EXECUTIONS}`, exit: r.error ? 1 : 0 })
    return { build: label, lowerer: r.lowerer, ran: !r.error, ...(r.error ? { reason: scrub(r.error) } : { result: r.tag, executions: r.executions, rediscovered: r.rediscovered, findings: r.findings.map((f) => ({ signature: f.signature, message: f.message.slice(0, 300), input: f.input.text })) }) }
  })
  const rediscovered = [...new Set(builds.flatMap((b) => b.rediscovered ?? []))].sort()
  fuzz.control = {
    ran: builds.every((b) => b.ran), path: repo.shown, rediscovered, builds,
    lowerVibeHistory: history.stdout.trim().split("\n").filter(Boolean),
    note: "dist/compiler/Lower.js was rebuilt after the hardening commits listed above (its outer scanner now masks strings, comments, templates and regular expressions), so on it the fuzzer rediscovers the comment-context defect only (a multi-line block comment after a bodyless declaration is rejected); brace-in-string is rediscovered on the source at the commit before them, compiled read-only in a scratch project.",
  }
  need(fuzz.control.ran, `the control did not run: ${builds.filter((b) => !b.ran).map((b) => b.reason).join("; ")}`)
  need(rediscovered.includes("brace-in-string") && rediscovered.includes("comment-context"), `the control rediscovered ${JSON.stringify(rediscovered)}, not both brace-in-string and comment-context`)
} else {
  fuzz.control = { ran: false, path: repo.shown, rediscovered: [], reason: `no repository at ${repo.shown} (set LANG_KIT_TWEET_REPO)` }
  notRun.push({ check: "fuzzer control against fucorytweetlang's lowerer", reason: fuzz.control.reason })
}
artifacts.push(writeArtifact(ID, "fuzz-report.json", { producedBy: "node scripts/lang-kit/proof/quality.mjs", command: `vibe-lang quality --json --seed ${SEED} --executions ${EXECUTIONS} (scratch copy of each fixture, examples recorded first)`, ...fuzz }))
artifacts.push(writeArtifact(ID, "bench.json", { producedBy: "node scripts/lang-kit/proof/quality.mjs", command: "vibe-lang bench --json --rounds 5 (scratch copy of each fixture; best of 5 rounds over examples/ and corpus/)", node: process.version, ...benches }))
artifacts.push(writeArtifact(ID, "eval-replay.json", { producedBy: "node scripts/lang-kit/proof/quality.mjs (packages/lang-quality/test/fixtures/eval-replay.mjs)", seed: SEED, ...evals }))
for (const a of ["fuzz-report.json", "defects.tweet.json", "defects.eth.json", "bench.json", "eval-replay.json", "explain.TW2201.txt", "explain.ES2101.txt"]) need(existsSync(join(ROOT, "artifacts/lang-kit/quality", a)), `missing artifact ${a}`)

// 4. proof.json.
writeProof(ID, {
  id: ID, features: [12], commands,
  tests: { files: readdirSync(join(ROOT, "packages/lang-quality/test")).filter((f) => f.endsWith(".test.mjs")).length, ownFiles, pass: suite.counts.pass, fail: suite.counts.fail, skipped: suite.counts.skipped },
  sourceBytes: { "packages/lang-quality": bytes },
  artifacts: [...artifacts, `artifacts/lang-kit/${ID}/proof.json`],
  languages: { tweet: "covered", eth: "covered" },
  featureStatus: [{ feature: 12, status: "full", reduced: [
    "the agent eval is replayed from a recording made over a scripted LanguageModel; the run against a real model is not run (notRun)",
    "position round trip: a lowered offset maps to the source and back to an offset that maps to the same source offset; `toLowered(toSource(p)) === p` itself cannot hold where the kit emits one source span twice (a declaration's name, as the constant and as its `name` field)",
    "the control on fucorytweetlang's dist/compiler/Lower.js as built rediscovers comment-context only (that build has been hardened); brace-in-string is rediscovered on its pre-hardening source (fuzz-report.json control.builds)",
    "seeded rule defects are whole sampled programs (about four declarations), not minimized, to stay within the 40 kB source limit",
    "seededDefects reads rules with a copy of the ontology's three-valued evaluator, because lang-quality has no link to vibelang-lang-ontology (contractChanges)",
    "the seeded-defect check compares diagnostic codes, not the line they are reported on (a line check does not fit the 40 kB limit; the eth slice reports a dangling `implements` reference at the declaration header, contractChanges)",
    "the structure target's host atoms are lang-quality's own src/atoms.json, not the generator of packages/lang/test/core-scan-fuzz.test.mjs",
    "`defects --write` tasks have the agent-eval task.json key shape, but their check is test/check-defect.mjs run by node, not a `vitest run spec.test` file as .smithers/evals/agent-evals/lib.mjs expects",
  ] }],
  contractChanges: [
    { path: "packages/lang-quality/package.json, packages/lang-quality/bun.lock", change: "add the dependency \"vibelang-lang-ontology\": \"link:../lang-ontology\" (and the 4.1 import edge)", why: "seededDefects must read each rule three-valued; it carries a 1.5 kB copy of evaluatePredicate (src/defects.mjs) that could be the shared interpreter", blocking: false },
    { path: "packages/lang-quality (footprint)", change: `source is ${bytes} of 40,000 bytes; src/sample.mjs alone is about 8.4 kB against its 4 kB budget (design 4.1); reconcile-2 may move sample.mjs to its own package or split the suite`, why: "the suite needed predicate-forcing edits, two fuzz targets, the eval generator and four commands; comments moved to README.md and data to src/atoms.json and src/text.json to fit", blocking: false },
    { path: "packages/lang-cli/test/fixtures/{tweet,eth}/test/replay/", change: "commit one recorded example per fixture (vibe-lang replay <example> --record --live)", why: "quality's replays on the fixtures themselves list no example; this package's tests and proof record in scratch copies", blocking: false },
    { path: "design section 14, feature 12 (Round trip)", change: "state the property as source -> lowered -> source identity, or exclude segments whose source span is emitted more than once", why: "22 of 40 source spans of a sampled tweet program are emitted twice by the record lowering, so toLowered(toSource(p)) === p fails for one copy by construction", blocking: false },
    { path: "packages/lang-cli (diagnostic remapping) or packages/lang (spans)", change: "map a compiler diagnostic on an `implements` reference to the reference's own line, once", why: "on the eth slice, `object ObjectType4 { key address; implements MissingObjectType4 }` (reference on line 17) gives TS2304 at 15:8 twice, the declaration header; every other syntactic mutant reports on its changed line", blocking: false },
    { path: "packages/lang-quality/index.d.mts (design 10.10)", change: "runQuality also reads optional `corpus` (the Fuzz.Store directory) and defaults `programs` to 6; it returns QualityReport plus seed, problems and skipped (QualityRun); new exports passed, fuzzParser, fuzzStructure, structured, fileStore; sample.d.mts adds KINDS and rng (all additive)", why: "tests and the proof run the fuzzer in scratch directories and need the report's details", blocking: false },
  ],
  needsMaintainerReview: [],
  notRun: [
    { check: "the agent eval against a real model (vibelang eval --live, recording a model's repairs)", reason: "live model calls cannot run here (no credentials, design 3 item 10); the eval is exercised by replay only" },
    { check: "the lang-kit-quality target under smthrs", reason: "smthrs is not available on this machine" },
    ...notRun,
  ],
  observations: [
    `the kit's fuzz targets ran ${EXECUTIONS} (parser) and ${2 * EXECUTIONS} (structure) executions per fixture with seed ${SEED} and found nothing (fuzz-report.json)`,
    "D26: lang-quality classifies no text itself. The structure target classifies each sampled declaration with `runs` on its own text and checks that `runs` on the whole program and the parser agree with that construction; the scanner's correctness against the compiler is core-scan-fuzz's oracle. seededDefects finds example strings for a `matches` rule with `runs` over the definition's texts",
    "seededDefects only points a reference at an earlier declaration (each lowers to a `const`; a later one gave TS2448/TS2454 on 93 of tweet seeds 61..160); when the only one of the type is later it is moved up. quality-defects.test.mjs checks every kind on tweet seeds 1..160, 4294967200 and 4294967295 and eth seeds 1..60 through one checkVirtual",
    "lower-then-typecheck is the one batched checkVirtual; the former per-program `--estree` spawn was dropped because checkVirtual reports a lowering the compiler cannot parse (TS1109, TS1134, TS1005 on a host line `export const broken = )( 1` in both fixtures)",
    ...observations,
  ],
})
if (problems.length) {
  process.stderr.write(`quality proof: ${problems.length} problem(s)\n${problems.map((p) => `- ${p}`).join("\n")}\n`)
  process.exitCode = 1
} else process.stderr.write(`quality proof: ok (${suite.counts.pass} tests, lang-quality ${bytes} bytes)\n`)
