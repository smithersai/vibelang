// Proof of the `health` work package (features 8 and 13; design 14 and 15.2): runs the package's validation commands
// and tests, then health itself on both fixture languages, and writes artifacts/lang-kit/health/** from what ran:
//   health.before.json  the seeded tweet fixture's failing report, the seeded.json list, each claim matched to a failure
//   health.after.json   the report after the seeded claims are removed and the language is rebuilt (passing)
//   health.eth.json     the built eth slice's passing report and its seeded `1.5 days` fence (LK0501, `cause` LK0110)
//   true-claims.json    the frozen README's report: no LK0504 on any declared domain command, every one read as a claim
//   backlog.json        the backlog of a seeded corpus, from the library and from the real bin's `health --backlog`
// The library runs use the extension list fixed in seeded.json, so the evidence does not depend on which kit packages
// other work has installed; the seeded claims are then found again with every installed extension, and the real bin
// runs (`build`, `health --write`, `--json`, `--backlog`) load every installed extension, as a user's would. Exits non-zero when a test fails, an artifact is missing, a check is vacuous (D25) or
// packages/lang-agent is over 40 kB.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { LIMIT, ROOT, runCommand, runNodeTests, scrub, writeArtifact, writeProof } from "./lib.mjs"

const ID = "health", AGENT = join(ROOT, "packages/lang-agent"), BIN = join(ROOT, "packages/lang-cli/bin/vibe-lang.mjs")
const commands = [], problems = [], artifacts = [], notRun = []
const record = (r, label) => (commands.push({ command: scrub(label ?? r.command, { [tmpdir()]: "<tmp>" }), exit: r.exit }), r)
const need = (ok, what) => ok || problems.push(what)

// 1. The validation commands of the plan entry (this script is the fourth), the package's own tests, the declarations.
need(record(runCommand("sh scripts/lang-kit/install.sh")).exit === 0, "scripts/lang-kit/install.sh failed")
const suite = record(runNodeTests("packages/lang-agent/test/run.sh"))
need(suite.exit === 0, `packages/lang-agent/test/run.sh exited ${suite.exit} (${suite.counts.fail} failing)`)
const own = readdirSync(join(AGENT, "test")).filter((f) => /^health-.*\.test\.mjs$/.test(f)).sort()
const mine = record(runNodeTests(own.map((f) => `packages/lang-agent/test/${f}`)))
need(mine.exit === 0 && mine.counts.pass > 0 && mine.counts.fail === 0, "the health tests failed or did not run")
need(mine.counts.skipped.length === 0, `the health tests skipped ${mine.counts.skipped.length} test(s)`)
const footprint = record(runCommand("node scripts/lang-kit/footprint.mjs --json"))
const fp = JSON.parse(footprint.stdout), bytes = fp.packages["packages/lang-agent"]
const area = ["src/health/index.mjs", "src/ext/health.mjs"].reduce((n, f) => n + statSync(join(AGENT, f)).size, 0)
const dts = record(runCommand("node scripts/lang-kit/dts-check.mjs"))
need(dts.exit === 0, "a kit package's declaration files do not type-check")
const runners = record(runCommand("node --test scripts/test-runners.test.mjs"))
need(runners.exit === 0, "scripts/test-runners.test.mjs failed (the health-*.test.mjs files must match the lang-agent row)")

// 2. The library on both fixtures, in scratch copies (fixtures are never written).
const S = await import(join(AGENT, "test/fixtures/health/support.mjs"))
const { inspectHealth, healthText } = await import(join(AGENT, "src/health/index.mjs"))
const line = (d) => `${d.file}:${d.line}:${d.column} ${d.code}`
const run = async (project) => {
  const { loaded, context } = await project.load()
  return inspectHealth(loaded, context)
}

// 2a. Seeded tweet fixture: before (exactly the seeded failures) and after (claims removed, rebuilt, passing).
const spec = S.readJson(join(S.HERE, "seeded/seeded.json"))
const tweet = await S.copy("tweet", { overlay: join(S.HERE, "seeded", spec.overlay), extensions: spec.extensions })
S.seed(tweet, spec.claims)
const misplaced = S.verifySeededLines(tweet, spec.claims)
need(!misplaced.length, `seeded text not on its declared line: ${misplaced.join(", ")}`)
const before = await run(tweet), match = S.matchSeeded(before.report.failures, spec.claims)
need(!before.report.ok && !match.missing.length && !match.unexpected.length && before.report.failures.length === spec.claims.length, `seeded report: missing ${match.missing.join(", ") || "none"}, unexpected ${match.unexpected.map(line).join(", ") || "none"}`)
const beforeArtifact = {
  fixture: "packages/lang-cli/test/fixtures/tweet with packages/lang-agent/test/fixtures/health/seeded/base copied over it, built, then seeded",
  extensions: spec.extensions, seeded: spec.claims,
  matched: match.matched.map((m) => ({ id: m.id, expect: m.expect, ...(m.cause ? { cause: m.cause } : {}), file: m.failure.file, line: m.failure.line, column: m.failure.column, code: m.failure.code, text: m.failure.text })),
  missing: match.missing, unexpected: match.unexpected, text: healthText(before.report), report: before.report,
}
S.unseed(tweet, spec.claims)
const rebuilt = await tweet.build()
const afterRun = await run(tweet)
need(afterRun.report.ok && afterRun.report.failures.length === 0, `after removing the seeded claims and rebuilding: ${afterRun.report.failures.map(line).join(", ")}`)
artifacts.push(writeArtifact(ID, "health.after.json", { steps: ["reverse each seed of seeded.json", "build (write)", "health"], built: rebuilt.files, text: healthText(afterRun.report, { backlog: true }), claims: afterRun.claims, report: afterRun.report }))

// 2b. The real bin on the same rebuilt copy: build with every installed extension, then health --write and --json.
const vibeLang = (cwd, args, label) => record(runCommand(`node ${JSON.stringify(BIN)} ${args}`, { cwd, echo: true }), `vibe-lang ${args}  (in ${label})`)
const binBuild = vibeLang(tweet.root, "build", "the rebuilt seeded copy")
const binWrite = vibeLang(tweet.root, "health --write", "the rebuilt seeded copy")
const healthFile = existsSync(join(tweet.root, "generated/health.json")) ? JSON.parse(tweet.read("generated/health.json")) : undefined
const binJson = vibeLang(tweet.root, "health --json", "the rebuilt seeded copy")
const binCheck = vibeLang(tweet.root, "build --check", "the rebuilt seeded copy")
need(binBuild.exit === 0 && binWrite.exit === 0 && healthFile?.ok === true && binJson.exit === 0 && binCheck.exit === 0, `the bin on the rebuilt tweet copy: build ${binBuild.exit}, health --write ${binWrite.exit}, --json ${binJson.exit}, build --check ${binCheck.exit}: ${scrub(binWrite.stdout + binWrite.stderr).trim()}`)
const installedExtensions = (await (await import(join(ROOT, "packages/lang-cli/src/index.mjs"))).loadExtensions(tweet.root)).map((e) => e.id)
tweet.cleanup()

// 2a'. The same seeded claims in a copy built with every installed extension: exactly the same failures are found.
const full = await S.copy("tweet", { overlay: join(S.HERE, "seeded", spec.overlay), extensions: installedExtensions })
S.seed(full, spec.claims)
// More extensions write more registry entries, so a seeded line is found by its text in this copy.
const fullClaims = spec.claims.map((c) => (c.text === undefined ? c : { ...c, line: full.read(c.file).split("\n").findIndex((l) => l.includes(c.text)) + 1 }))
const fullRun = await run(full), fullMatch = S.matchSeeded(fullRun.report.failures, fullClaims)
need(!fullMatch.missing.length && !fullMatch.unexpected.length, `seeded report with every installed extension: missing ${fullMatch.missing.join(", ") || "none"}, unexpected ${fullMatch.unexpected.map(line).join(", ") || "none"}`)
full.cleanup()

beforeArtifact.everyExtension = { extensions: installedExtensions, matched: fullMatch.matched.map((m) => ({ id: m.id, file: m.failure.file, line: m.failure.line, column: m.failure.column, code: m.failure.code })), missing: fullMatch.missing, unexpected: fullMatch.unexpected }
artifacts.unshift(writeArtifact(ID, "health.before.json", beforeArtifact))

// 2c. The eth slice, fully built: passing; then the seeded `1.5 days` fence.
const ethSpec = S.readJson(join(S.HERE, "eth/seeded.json"))
const eth = await S.copy("eth", { extensions: ethSpec.extensions })
const ethClean = await run(eth)
need(ethClean.report.ok, `the built eth slice does not pass: ${ethClean.report.failures.map(line).join(", ")}`)
need(["README.md", "SKILL.md"].every((f) => ethClean.claims.some((c) => c.kind === "fence" && c.file === f)), "the eth README and hand-written SKILL fences were not read (vacuous)")
S.seed(eth, ethSpec.claims)
const ethSeeded = await run(eth), ethMatch = S.matchSeeded(ethSeeded.report.failures, ethSpec.claims)
const [ethFailure] = ethSeeded.report.failures
need(ethSeeded.report.failures.length === 1 && !ethMatch.missing.length && ethFailure.file === "README.md" && ethFailure.line === 10 && ethFailure.cause === "LK0110", `eth seeded: ${ethSeeded.report.failures.map((d) => `${line(d)} cause ${d.cause}`).join(", ")}`)
const ethBinBuild = vibeLang(eth.root, "build", "a copy of the eth slice with the seeded fence")
const ethBin = vibeLang(eth.root, "health", "a copy of the eth slice with the seeded fence")
const ethBinJson = vibeLang(eth.root, "health --json", "a copy of the eth slice with the seeded fence")
const ethBinFailures = ethBinJson.exit === 1 ? JSON.parse(ethBinJson.stdout).failures : []
need(ethBin.exit === 1 && /README\.md:10:\d+ - error LK0501: .*LK0110/.test(ethBin.stdout), `the bin on the seeded eth copy: exit ${ethBin.exit}`)
need(ethBinFailures.length === 1 && ethBinFailures[0].line === 10 && ethBinFailures[0].cause === "LK0110", `the bin's --json on the seeded eth copy: exit ${ethBinJson.exit}, ${JSON.stringify(ethBinFailures.map((d) => [d.line, d.code, d.cause]))}`)
artifacts.push(writeArtifact(ID, "health.eth.json", {
  fixture: "packages/lang-cli/test/fixtures/eth, built in a scratch copy", extensions: ethSpec.extensions,
  passing: { text: healthText(ethClean.report, { backlog: true }), claims: ethClean.claims, report: ethClean.report },
  seeded: {
    claims: ethSpec.claims, matched: ethMatch.matched.map((m) => ({ id: m.id, expect: m.expect, cause: m.cause, ...m.failure })), unexpected: ethMatch.unexpected, report: ethSeeded.report,
    note: "A fence that fails to check is LK0501 (design 14: `colour` -> LK0501) at the Markdown line of the diagnostic it raised; the failure's `cause` field is exactly LK0110, the literal rule's code, and its text names it. It is the only failure.",
    bin: { build: { command: "vibe-lang build", exit: ethBinBuild.exit }, health: { command: "vibe-lang health", exit: ethBin.exit, stdout: scrub(ethBin.stdout) }, json: { command: "vibe-lang health --json", exit: ethBinJson.exit, failures: ethBinFailures } },
  },
}))
eth.cleanup()

// 2d. True claims: the frozen fucorytweetlang README (bin renamed with the language) over the tweet fixture.
const trueCopy = await S.copy("tweet", { overlay: join(S.HERE, "true-claims") })
const truth = await run(trueCopy), readme = trueCopy.read("README.md").split("\n")
const domain = S.DOMAIN_COMMANDS.map((name) => {
  const claims = truth.claims.filter((c) => c.kind === "command" && c.file === "README.md" && new RegExp(`^(?:npx )?tweet-fixture ${name}(?:\\s|$)`).test(c.text))
  const lk0504 = truth.report.failures.filter((d) => d.code === "LK0504" && claims.some((c) => c.line === d.line))
  return { command: name, lines: claims.map((c) => c.line), lk0504: lk0504.map(line) }
})
need(domain.every((d) => d.lines.length > 0), `domain commands not read as claims (vacuous): ${domain.filter((d) => !d.lines.length).map((d) => d.command).join(", ")}`)
need(domain.every((d) => !d.lk0504.length), `LK0504 on a declared domain command: ${domain.flatMap((d) => d.lk0504).join(", ")}`)
artifacts.push(writeArtifact(ID, "true-claims.json", {
  fixture: "packages/lang-cli/test/fixtures/tweet with packages/lang-agent/test/fixtures/health/true-claims/README.md (fucorytweetlang's README, frozen, with the bin renamed to the fixture's `tweet-fixture`), built",
  domainCommands: domain,
  alsoFound: { note: "Recorded, not required to fail: claims of the frozen docs that the kit's command table does not hold.", failures: truth.report.failures.map((d) => ({ ...d, documented: readme[d.line - 1] })) },
  claims: truth.claims, report: truth.report,
}))
trueCopy.cleanup()

// 2e. Backlog of a seeded corpus: the library and the real bin's `health --backlog`.
const backlogCopy = await S.copy("tweet", { overlay: join(S.HERE, "backlog") })
const backlog = await run(backlogCopy)
need(backlog.report.corpus.backlog.length >= 3 && backlog.report.corpus.backlog[0].count > 1, "the seeded corpus gave no grouped backlog (vacuous)")
const binBacklogBuild = vibeLang(backlogCopy.root, "build", "a copy of the tweet fixture with the seeded corpus")
const binBacklog = vibeLang(backlogCopy.root, "health --backlog", "a copy of the tweet fixture with the seeded corpus")
need(binBacklog.exit === 0 && binBacklog.stdout.includes("backlog: "), `vibe-lang health --backlog exited ${binBacklog.exit}: ${scrub(binBacklog.stdout + binBacklog.stderr).trim()}`)
artifacts.push(writeArtifact(ID, "backlog.json", {
  fixture: "packages/lang-cli/test/fixtures/tweet with packages/lang-agent/test/fixtures/health/backlog/corpus copied over it, built",
  corpus: Object.fromEntries(readdirSync(join(backlogCopy.root, "corpus")).sort().map((f) => [`corpus/${f}`, backlogCopy.read(`corpus/${f}`).split("\n")[0]])),
  backlog: backlog.report.corpus, ok: backlog.report.ok,
  bin: { command: "vibe-lang health --backlog", exit: binBacklog.exit, stdout: scrub(binBacklog.stdout) },
}))
backlogCopy.cleanup()

// 3. proof.json.
const named = ["health.before.json", "health.after.json", "health.eth.json", "true-claims.json", "backlog.json"]
need(named.every((f) => existsSync(join(ROOT, "artifacts/lang-kit/health", f))), "a named artifact is missing")
need(bytes <= LIMIT, `packages/lang-agent is ${bytes} bytes of source, over ${LIMIT}`)
const others = fp.over.filter((p) => p !== "packages/lang-agent")
writeProof(ID, {
  id: ID, features: [8, 13], commands,
  tests: { files: own.length, pass: mine.counts.pass, fail: mine.counts.fail, skipped: mine.counts.skipped },
  packageSuite: { command: "sh packages/lang-agent/test/run.sh", exit: suite.exit, ...suite.counts },
  sourceBytes: { "packages/lang-agent": bytes },
  areaBytes: { "packages/lang-agent/src/health/** + src/ext/health.mjs": area, budget: 12_000 },
  binExtensions: installedExtensions,
  artifacts: [...artifacts, `artifacts/lang-kit/${ID}/proof.json`],
  languages: { tweet: "covered", eth: "covered" },
  featureStatus: [
    { feature: 8, status: "full", reduced: ["a generator that throws during build --check is reported at line 1 of the definition (its own output has no position); the other generators' files are still compared, except package.json, whose registry field depends on the failed generator's files", "a fence that fails is LK0501 at the line of the diagnostic it raised; the underlying code (LK0101, LK0110) is its `cause` field and is named in its text, while `code` stays LK0501 as design 14 asks for the seeded `colour` fence", "prose-only claims are not machine-checkable (design 14): only commands in fences and inline spans, fences, marked regions, generated files, the registry field and the corpus are checked", "language fences are checked one by one unless a fence says `// continues` (design 10.7); docs whose later fences use names declared in earlier ones without that directive fail with TS2304 (seen on fucorytweetlang's docs/language.md)"] },
    { feature: 13, status: "full", reduced: ["health's part of feature 13 only: it runs checkRegistry (LK0508, moved to the line of the key or path it names) and writes generated/health.json, whose `badge` the registry page reads"] },
  ],
  contractChanges: [
    { path: "packages/lang-agent/src/health/index.d.mts", change: "additive: inspectHealth's report.failures are HealthFailure (Diagnostic & { cause?: string }); an LK0501 of a fence carries the code the block raised as `cause`, also in `health --json` and generated/health.json", why: "so a report names the raised code (LK0110 for the seeded eth fence) as data, not only in prose", blocking: false },
    { path: "packages/lang-skill/src/skill/fences.mjs (package skill)", change: "commandProblems/extractFences do not read commands after `VAR=value` prefixes, across `\\` continuations, or in fences indented four or more spaces (list items); health reads these itself and also keeps every LK0504 checkMarkdown reports, so health never reports less than `skill --check`, but `skill --check` reports less than health on such lines. Moving the reading into commandProblems/extractFences would make them agree", why: "the verifier found compound and prefixed command lines that one of the two missed", blocking: false },
    { path: "packages/lang-skill/src/skill/fences.mjs (package skill)", change: "checkMarkdown's LK0501 has no structured cause; health derives it by matching the block's raised diagnostic at the same line and column. checkMarkdown could set `cause` itself", why: "one source for the cause of a fence failure", blocking: false },
    { path: "packages/lang-agent", change: `source is ${bytes} of 40,000 bytes and the health area ${area} of its 12,000 budget${area > 12_000 ? ` (over it by ${area - 12_000}: the audit fixes of feature 8 need it; comments in context, mcp and the ext modules were shortened and the registry positions now reuse vibelang-lang's locateKeys to keep the package under 40,000)` : ""}; there is no room for growth in context, health or mcp without a split`, why: "the uphill 40 kB rule (amendment 4)", blocking: false },
    { path: "packages/lang-cli/index.d.mts (build)", change: "additive: build's result has `generated`, every produced file with its content, so health reports LK0402 at the first differing line", why: "LK0402 was always at line 1 of the stale file", blocking: false },
    { path: "packages/lang-cli/src/registry.mjs (checkRegistry)", change: "the `health` entry is exempt from the missing-file check only when it is generated/health.json, the one file `health --write` writes; any other missing relative path is LK0508. The LK0508 `invalid` message no longer ends in a doubled full stop", why: "`\"health\": \"generated/nope.json\"` was never reported", blocking: false },
    { path: "packages/lang-skill/src/skill/fences.mjs (commandProblems)", change: "for the language's own bin, a command declared in `cli.commands` wins over a kit row of the same name (so a bin not built on the kit can declare `compile: { flags: [\"out\"] }`); `vibe-lang` lines keep the kit row. The compiler defaults of `vibe` fences moved to text.json to stay under 40,000 bytes", why: "a declared kit-named command was silently ignored and its true flags were LK0504", blocking: false },
    ...(bytes > LIMIT ? [{ path: "packages/lang-agent", change: `split or move tables: the package measures ${bytes} bytes of source against 40,000`, why: `health stays inside its 12,000-byte budget (${area}); the context area measures over its 10,000 and mcp is being written in this wave`, blocking: false }] : []),
  ],
  needsMaintainerReview: [
    { item: "the eth seeded fence's code", detail: "the plan entry says the seeded `1.5 days` fence 'reports exactly LK0110 at that line'; design 14 has fence failures as LK0501 (the seeded tweet `colour` fence must be LK0501). health reports one failure at README.md:10 with code LK0501 and cause LK0110. If the plan wording should win, both seeded fences change to their raised codes (LK0101, LK0110)." },
  ],
  notRun: [
    { check: "the lang-kit-agent target of PACKAGE.ts", reason: "smthrs is not installed on this machine; the target's shell command (sh packages/lang-agent/test/run.sh) was run directly" },
    ...(footprint.exit !== 0 ? [{ check: "node scripts/lang-kit/footprint.mjs exit 0", reason: `exits ${footprint.exit}: over 40,000 bytes: ${fp.over.join(", ")}${others.length ? " (packages owned by other work)" : ""}; packages/lang-agent is ${bytes}` }] : []),
    ...notRun,
  ],
})
if (problems.length) {
  process.stderr.write(`health proof: ${problems.length} problem(s)\n${problems.map((p) => `- ${p}`).join("\n")}\n`)
  process.exitCode = 1
} else process.stderr.write(`health proof: ok (${mine.counts.pass} health tests, lang-agent ${bytes} bytes, health area ${area})\n`)
