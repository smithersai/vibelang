// Proof of the `context` work package (feature 9, design 14 and 15.2): runs the package's validation commands and
// its tests, then the real `vibe-lang context` bin on the tweet fixture at budgets 60, 400, 600 and 1500, and writes
// artifacts/lang-kit/context/** from what ran. Exits non-zero when a test fails, an artifact is missing, lang-agent is
// over 40 kB, the bin and the library disagree, or the signatures could not be read (that evidence would be vacuous, D25).
import { existsSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"
import { LIMIT, ROOT, measureFootprint, runCommand, runNodeTests, scrub, writeArtifact, writeProof } from "./lib.mjs"

const ID = "context"
const commands = [], problems = [], artifacts = [], notRun = []
const record = (r) => (commands.push({ command: scrub(r.command), exit: r.exit }), r)

// 1. Validation commands of the plan entry, in order (the proof script itself is the fourth).
const install = record(runCommand("sh scripts/lang-kit/install.sh"))
if (install.exit !== 0) problems.push("scripts/lang-kit/install.sh failed")
const suite = record(runNodeTests("packages/lang-agent/test/run.sh"))
if (suite.exit !== 0) problems.push(`packages/lang-agent/test/run.sh exited ${suite.exit} (${suite.counts.fail} failing)`)
const own = readdirSync(join(ROOT, "packages/lang-agent/test")).filter((f) => /^context-.*\.test\.mjs$/.test(f)).sort()
const mine = record(runNodeTests(own.map((f) => `packages/lang-agent/test/${f}`)))
if (mine.exit !== 0 || mine.counts.pass === 0) problems.push("the context tests failed or did not run")
const footprint = record(runCommand("node scripts/lang-kit/footprint.mjs --json"))
const fp = JSON.parse(footprint.stdout)
const bytes = fp.packages["packages/lang-agent"]
if (bytes > LIMIT) problems.push(`packages/lang-agent is ${bytes} bytes of source, over ${LIMIT}`)
const others = fp.over.filter((p) => p !== "packages/lang-agent")
const area = ["src/context/index.mjs", "src/context/signatures.mjs", "src/ext/context.mjs"].reduce((n, f) => n + statSync(join(ROOT, "packages/lang-agent", f)).size, 0)
const dts = record(runCommand("node scripts/lang-kit/dts-check.mjs"))
if (dts.exit !== 0) problems.push("a kit package's declaration files do not type-check")
const runners = record(runCommand("node --test scripts/test-runners.test.mjs"))
if (runners.exit !== 0) problems.push("scripts/test-runners.test.mjs failed (the context-*.test.mjs files must match the lang-agent row)")

// 2. The real bin on the tweet fixture (read-only: `context` writes nothing), text at 600 and JSON at every budget.
const fixture = join(ROOT, "packages/lang-cli/test/fixtures/tweet"), bin = join(ROOT, "packages/lang-cli/bin/vibe-lang.mjs")
const cli = (args) => {
  const r = runCommand(`node ${bin} ${args}`, { cwd: fixture, echo: false })
  commands.push({ command: `(cd packages/lang-cli/test/fixtures/tweet && vibe-lang ${args})`, exit: r.exit })
  if (r.exit !== 0) problems.push(`vibe-lang ${args} exited ${r.exit}: ${scrub(r.stderr).trim()}`)
  return r
}
const text600 = cli("context --focus TweetSpec --budget 600").stdout
artifacts.push(writeArtifact(ID, "context-TweetSpec.md", `# context --focus TweetSpec --budget 600 (tweet fixture)\n\nProduced by \`node scripts/lang-kit/proof/context.mjs\`, which ran\n\`vibe-lang context --focus TweetSpec --budget 600\` in \`packages/lang-cli/test/fixtures/tweet\` (exit ${commands.at(-1).exit}).\nThe slice below is the command's stdout, byte for byte.\n\n\`\`\`text\n${text600}\`\`\`\n`))

const { loadLanguage } = await import(join(ROOT, "packages/lang-cli/src/index.mjs"))
const { contextSlice, signatureSource } = await import(join(ROOT, "packages/lang-agent/src/context/index.mjs"))
const loaded = await loadLanguage({ cwd: fixture })
const sig = await signatureSource(loaded)
if (sig.reason || sig.signatures.length === 0) problems.push(`the runtime signatures could not be read: ${sig.reason ?? "none found"} (vacuous, D25)`)
const budgets = {}
for (const budget of [60, 400, 600, 1500]) {
  const r = cli(`context --focus TweetSpec --budget ${budget} --json`)
  const json = JSON.parse(r.stdout), lib = await contextSlice(loaded, { focus: "TweetSpec", budget })
  if (json.text !== lib.text || JSON.stringify(json.included) !== JSON.stringify(lib.included)) problems.push(`budget ${budget}: the bin and contextSlice disagree`)
  if (budget === 600 && json.text !== text600) problems.push("the --json text at 600 differs from the plain output")
  const item = (i) => ({ id: i.id, kind: i.kind, weight: i.weight, tokens: i.tokens })
  budgets[budget] = {
    command: `vibe-lang context --focus TweetSpec --budget ${budget} --json`, exit: r.exit, tokens: json.tokens, withinBudget: json.tokens <= budget,
    included: json.included.map(item), omitted: json.omitted.map(item),
    signatures: { included: json.included.filter((i) => i.kind === "signature").map((i) => i.id), omitted: json.omitted.filter((i) => i.kind === "signature").map((i) => i.id) },
    lastLine: json.text.trimEnd().split("\n").at(-1),
  }
}
const checks = {
  "600: Voice, Thought, Rubric, FitsFormat and publish included within budget": budgets[600].withinBudget && ["link:TweetSpec.voice", "link:TweetSpec.thought", "link:TweetSpec.rubric", "rule:FitsFormat", "action:publish"].every((id) => budgets[600].included.some((i) => i.id === id)),
  "1500: signature:compose included": budgets[1500].signatures.included.includes("signature:compose"),
  "600: signature:compose among the first omitted items": budgets[600].omitted.slice(0, 2).some((i) => i.id === "signature:compose"),
  "60: only the focus, then the omitted list": budgets[60].included.length === 1 && budgets[60].lastLine.startsWith(`omitted: ${budgets[60].omitted.length} items (`),
  "lower budgets keep a prefix of the higher budgets' items": [60, 400, 600].every((b, i) => budgets[b].included.every((x, k) => budgets[[400, 600, 1500][i]].included[k]?.id === x.id)),
}
// 2b. The feature 9 audit's gaps, through the bin: a name declared in two files, test inputs under cases/ and corpus/,
// the order of instances, files given after the flags.
const raw = (args) => {
  const r = runCommand(`node ${bin} ${args}`, { cwd: fixture, echo: false })
  commands.push({ command: `(cd packages/lang-cli/test/fixtures/tweet && vibe-lang ${args})`, exit: r.exit })
  return r
}
const instances = (args) => JSON.parse(cli(`${args} --json`).stdout).included.filter((i) => i.kind === "instance").map((i) => i.id)
const ambiguous = raw("context --focus Will")
const audit = {
  "context --focus Will": { exit: ambiguous.exit, stderr: scrub(ambiguous.stderr).trim() },
  "context --focus Will@examples/launch-thread.tweet:8": instances("context --focus Will@examples/launch-thread.tweet:8"),
  "context --focus instance:Will@examples/shower-thought.tweet:9": instances("context --focus instance:Will@examples/shower-thought.tweet:9"),
  "context --focus Voice": instances("context --focus Voice"),
  "context --focus TweetSpec examples/shower-thought.tweet": instances("context --focus TweetSpec examples/shower-thought.tweet"),
}
Object.assign(checks, {
  "a name two files declare (Will) exits 2 and names both": ambiguous.exit === 2 && /Will@examples\/launch-thread\.tweet:8, Will@examples\/shower-thought\.tweet:9/.test(ambiguous.stderr),
  "Will@examples/launch-thread.tweet:8: only LaunchThread refers to it": JSON.stringify(audit["context --focus Will@examples/launch-thread.tweet:8"]) === JSON.stringify(["instance:LaunchThread"]),
  "instance:Will@examples/shower-thought.tweet:9: only ParkingLines refers to it": JSON.stringify(audit["context --focus instance:Will@examples/shower-thought.tweet:9"]) === JSON.stringify(["instance:ParkingLines"]),
  "Voice: no instance from cases/ or corpus/, ranked by name": JSON.stringify(audit["context --focus Voice"]) === JSON.stringify(["instance:Terse", "instance:Will@examples/launch-thread.tweet:8", "instance:Will@examples/shower-thought.tweet:9"]),
  "files after the flags restrict the instances": JSON.stringify(audit["context --focus TweetSpec examples/shower-thought.tweet"]) === JSON.stringify(["instance:ParkingLines"]),
})
for (const [name, ok] of Object.entries(checks)) if (!ok) problems.push(`check failed: ${name}`)
artifacts.push(writeArtifact(ID, "context.tweet.json", {
  language: "tweet-fixture", hash: loaded.language.hash, focus: "TweetSpec", tokenizer: "js-tiktoken 1.0.21 o200k_base (vibelang-lang-cli/tokens)",
  runtimeSignatures: { source: `${loaded.language.definition.runtime.dev} and its relative re-exports, read with findBinary() --estree`, count: sig.signatures.length, items: sig.signatures },
  budgets, audit, checks,
}))
if (!existsSync(join(ROOT, "artifacts/lang-kit/context/context-TweetSpec.md")) || !existsSync(join(ROOT, "artifacts/lang-kit/context/context.tweet.json"))) problems.push("a named artifact is missing")

// 3. proof.json.
const tests = { files: own.length, pass: mine.counts.pass, fail: mine.counts.fail, skipped: mine.counts.skipped }
writeProof(ID, {
  id: ID, features: [9], commands, tests,
  sourceBytes: { "packages/lang-agent": bytes },
  areaBytes: { "packages/lang-agent/src/context/** + src/ext/context.mjs": area, budget: 10_000 },
  packageSuite: { command: "sh packages/lang-agent/test/run.sh", exit: suite.exit, ...suite.counts },
  artifacts: [...artifacts, `artifacts/lang-kit/${ID}/proof.json`],
  languages: { tweet: "covered", eth: "deferred: reconcile-1" },
  featureStatus: [{ feature: 9, status: "full", reduced: ["eth slice (focus CoinToken, a type declared in source, with its props, links, Pay and the Ledger signatures) is produced by reconcile-1: it needs the island parser code-forms adds in wave 1"] }],
  contractChanges: area > 10_000 ? [{ path: "packages/lang-agent/src/context/** and src/ext/context.mjs", change: `source budget of the context area: ${area} bytes measured against the 10,000 of design 4.1 (lang-agent total ${bytes} of 40,000)`, why: "the slice builder (graph, five focus kinds, predicate printer, synopsis, budgeted prefix) and the --estree signature reader do not fit 10 kB without dropping a feature; health and mcp keep their 26 kB", blocking: false }] : [],
  needsMaintainerReview: [],
  // Gaps of the feature 9 audit left open, each with why.
  deferred: [
    { gap: "`vibe context` with the published vibelang 0.0.15 answers TS5023; the kit packages are unpublished", reason: "needs publishing the kit and a compiler release with the launcher change (D14); the launcher proof records the checkout spelling" },
    { gap: "eth slice: action parameters print without types, props and links without their bodies, and code that names CoinToken (query Balances) is not listed", reason: `a capability beyond design 9.7 (the graph keeps parameter names only) that does not fit: packages/lang-agent is ${bytes} of 40,000 bytes after the audit's bug fixes; more growth needs a package split` },
    { gap: "ranking keeps the longest prefix that fits, so a small item after one that does not fit is dropped", reason: "design feature 9 says add items in order until the budget; skipping ahead would break the nested, weight-ordered slices the tests hold, so it is a design decision for Will" },
  ],
  notRun: [
    { check: "eth slice context (context.eth.json)", reason: "deferred to reconcile-1 (design 15.2 rule 7): the eth fixture's CoinToken is a type declared in source and needs the island parser and declaredOntology's declared part, both landing in wave 1 in other packages" },
    ...(others.length ? [{ check: "node scripts/lang-kit/footprint.mjs exit 0", reason: `exits ${footprint.exit} because ${others.join(", ")} (owned by other packages in this wave) is over 40,000 bytes; packages/lang-agent is ${bytes}` }] : []),
    ...notRun,
  ],
})
if (problems.length) {
  process.stderr.write(`context proof: ${problems.length} problem(s)\n${problems.map((p) => `- ${p}`).join("\n")}\n`)
  process.exitCode = 1
} else process.stderr.write(`context proof: ok (${tests.pass} tests, lang-agent ${bytes} bytes)\n`)
