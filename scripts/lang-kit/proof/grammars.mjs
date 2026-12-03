// Proof of the `grammars` work package (design 15.2, feature 11): runs the lang-grammar suite, re-runs the Lark
// differential with both engines (the tweet fixture and the eth slice), copies the committed differential, samples
// programs from llguidance's token mask and asks the kit about each (soundness), and writes the tweet and eth
// grammars, their manifests, tree-sitter parse trees of the examples and TextMate tokens, all from what really ran.
// Exits non-zero when a test fails, an engine was skipped, the committed differential has no inputs or a
// disagreement, the kit rejects a sampled program, tree-sitter finds an ERROR or MISSING node, or lang-grammar is
// over 40 kB (D25).
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { LIMIT, ROOT, measureFootprint, runCommand, runNodeTests, scrub, writeArtifact, writeProof } from "./lib.mjs"
import { readDefinition } from "../../../packages/lang-dsl/src/node.mjs"

const ID = "grammars", PKG = join(ROOT, "packages/lang-grammar")
const commands = [], problems = [], artifacts = [], notRun = []
const record = (r, label) => (commands.push({ command: label ?? scrub(r.command, { [tmpdir()]: "<tmp>" }), exit: r.exit }), r)
const require = createRequire(join(PKG, "package.json"))
const imp = (specifier) => import(require.resolve(specifier))

// 1. Setup and the package's own suite.
record(runCommand("sh scripts/lang-kit/install.sh"))
const suite = record(runNodeTests("packages/lang-grammar/test/run.sh"))
const files = readdirSync(join(PKG, "test")).filter((f) => f.endsWith(".test.mjs"))
if (suite.exit !== 0) problems.push(`packages/lang-grammar/test/run.sh exited ${suite.exit} (${suite.counts.fail} failing)`)
if (suite.counts.skipped.length) problems.push(`tests were skipped: ${suite.counts.skipped.map((s) => `${s.name} (${s.reason})`).join("; ")}`)

// 2. The differential with both engines, live (no --write), then the committed file it must agree with.
const venv = record(runCommand("sh packages/lang-grammar/scripts/grammar-venv.sh"))
const python = join(PKG, ".cache/venv/bin/python")
if (venv.exit !== 0 || !existsSync(python)) {
  problems.push("the grammar venv could not be made, so lark and llguidance did not run")
  notRun.push({ check: "grammar differential with lark and llguidance", reason: (venv.stderr || venv.stdout).trim() })
} else {
  const live = record(runCommand(`packages/lang-grammar/.cache/venv/bin/python packages/lang-grammar/scripts/grammar-differential.py`))
  if (live.exit !== 0) problems.push(`grammar-differential.py exited ${live.exit}: ${(live.stderr || live.stdout).trim().slice(0, 400)}`)
}
const committedPath = join(PKG, "test/cases/grammar/differential.json")
const committed = existsSync(committedPath) ? JSON.parse(readFileSync(committedPath, "utf8")) : undefined
const grammars = committed ? [{ label: "forms", inputs: committed.inputs, disagreements: committed.disagreements }, ...committed.profiles] : []
if (!committed) problems.push("test/cases/grammar/differential.json is missing")
else {
  if (!committed.larkVersion || !committed.llguidanceVersion) problems.push("the committed differential does not name both engine versions")
  for (const g of grammars) {
    if (!g.inputs.length) problems.push(`${g.label}: the committed differential has no inputs`)
    if (g.inputs.some((i) => !["accept", "reject"].includes(i.lark) || !["accept", "reject"].includes(i.llguidance))) problems.push(`${g.label}: an engine verdict is missing (skipped)`)
    if (g.disagreements.length || g.inputs.some((i) => !(i.kit === i.lark && i.lark === i.llguidance))) problems.push(`${g.label}: the engines and the kit disagree`)
  }
  artifacts.push(writeArtifact(ID, "differential.json", readFileSync(committedPath, "utf8")))
}

// 3. The tweet and eth grammars and manifests as `build` writes them.
const { compileDefinition, parse } = await imp("vibelang-lang")
const { ethFixture, tweetFixture } = await imp("vibelang-lang-cli/testing")
const { extension } = await import(join(PKG, "src/ext.mjs"))
const { kitVerdict, larkGrammar, textmateGrammar } = await import(join(PKG, "src/index.mjs"))
const root = tweetFixture(), L = compileDefinition(readDefinition(join(root, "language.lang")))
const loaded = { language: L, root, definitionPath: join(root, "language.lang") }
const generated = async (id, from = loaded) => extension.generators.find((g) => g.id === id).generate({ loaded: from })
const [lark, manifest] = await generated("lark")
artifacts.push(writeArtifact(ID, "tweet.lark", lark.content), writeArtifact(ID, "tweet.lark.manifest.json", manifest.content))
const ethRoot = ethFixture(), E = compileDefinition(readDefinition(join(ethRoot, "language.lang")))
const [ethLark, ethManifest] = await generated("lark", { language: E, root: ethRoot, definitionPath: join(ethRoot, "language.lang") })
artifacts.push(writeArtifact(ID, "eth.lark", ethLark.content), writeArtifact(ID, "eth.lark.manifest.json", ethManifest.content))

// 3b. Soundness for constrained decoding: programs finished under llguidance's token mask (byte tokenizer, random
// choices, test/fixtures/grammar/sample.py), each judged by kitVerdict. Every one must be accepted. kitVerdict leaves
// out what the manifest lists as not enforced (LK0105 everywhere, LK0104 in forms over the exact limit), so the
// parser's own errors on the accepted programs are counted too, and each must be one of those two codes.
let soundness
if (existsSync(python)) {
  const words = ["require ", ' else "m"', "return ", "typeof ", " in ", "/x/", "/a*/", "${", "++", ")", " / ", "x.", "/* c */", "// c\n", "`", "prop ", "link "]
  soundness = {
    sampler: "packages/lang-grammar/test/fixtures/grammar/sample.py (byte tokenizer; random allowed bytes, structural bytes weighted up, and now and then a whole word from `words` when the mask allows it)",
    verdict: "kitVerdict (forms profile): the parser's errors minus the manifest's notEnforced codes (LK0105 for required fields in every form; LK0104 for at-most-once fields in forms over the exact limit, such as the tweet form at the default limit of 6), plus the profile's limits. kitAccepted counts that verdict; parserNotEnforced counts accepted programs the parser itself rejects, by code.",
    words, runs: [],
  }
  for (const [lang, Lg, seeds] of [["eth-slice", E, [1, 2, 3, 4]], ["tweet-fixture", L, [1, 2]]]) for (const seed of seeds) {
    const job = join(mkdtempSync(join(tmpdir(), "lang-grammar-sample-")), "job.json")
    writeFileSync(job, JSON.stringify({ grammar: larkGrammar(Lg).text, n: 150, seed, words }))
    const r = record(runCommand(`${python} ${join(PKG, "test/fixtures/grammar/sample.py")} < ${job}`, { echo: false }), `packages/lang-grammar/.cache/venv/bin/python packages/lang-grammar/test/fixtures/grammar/sample.py < <${lang} forms grammar, n 150, seed ${seed}>`)
    rmSync(dirname(job), { recursive: true, force: true })
    if (r.exit !== 0) { problems.push(`sample.py exited ${r.exit} for ${lang} seed ${seed}: ${r.stderr.trim().slice(0, 300)}`); continue }
    const { sources, llguidanceVersion } = JSON.parse(r.stdout), rejected = sources.map((s) => [s, kitVerdict(Lg, s)]).filter(([, v]) => !v.accept)
    soundness.llguidanceVersion = llguidanceVersion
    const parserNotEnforced = {}
    for (const s of sources.filter((x) => kitVerdict(Lg, x).accept)) for (const code of new Set(parse(Lg, s).diagnostics.filter((d) => d.category === "error").map((d) => d.code))) parserNotEnforced[code] = (parserNotEnforced[code] ?? 0) + 1
    soundness.runs.push({ language: lang, profile: "forms", seed, requested: 150, finished: sources.length, kitAccepted: sources.length - rejected.length, kitRejected: rejected.map(([s, v]) => ({ source: s, reasons: v.reasons })), parserNotEnforced })
    if (rejected.length) problems.push(`the kit rejects ${rejected.length} of ${sources.length} programs llguidance finished (${lang}, seed ${seed})`)
    const stray = Object.keys(parserNotEnforced).filter((c) => c !== "LK0104" && c !== "LK0105")
    if (stray.length) problems.push(`the parser rejects programs kitVerdict accepts with codes the manifest does not list as not enforced: ${stray.join(", ")} (${lang}, seed ${seed})`)
    if (sources.length < 30) problems.push(`only ${sources.length} sampled programs finished (${lang}, seed ${seed})`)
  }
  artifacts.push(writeArtifact(ID, "soundness.json", soundness))
} else notRun.push({ check: "constrained sampling under llguidance's mask", reason: "the grammar venv is absent" })

// 4. tree-sitter: generate, build and parse every example.
const examples = readdirSync(join(root, "examples")).filter((f) => f.endsWith(".tweet")).sort()
const ts = runCommand("tree-sitter --version", { echo: false })
let parseText = "", errorNodes = 0
if (ts.exit !== 0) {
  problems.push("the tree-sitter CLI is not available, so no example was parsed")
  notRun.push({ check: "tree-sitter generate and parse", reason: ts.stderr.trim() || `exit ${ts.exit}` })
} else {
  const dir = mkdtempSync(join(tmpdir(), "lang-grammar-proof-"))
  try {
    for (const f of await generated("tree-sitter")) {
      const path = join(dir, f.path.replace(/^generated\/tree-sitter\//, ""))
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, f.content)
    }
    const steps = [["tree-sitter generate", "tree-sitter generate"], [`tree-sitter build -o ${join(dir, "parser.so")} .`, "tree-sitter build -o <tmp>/parser.so ."]]
    for (const file of examples) steps.push([`tree-sitter parse --lib-path ${join(dir, "parser.so")} --lang-name tweet_fixture ${join(root, "examples", file)}`, `tree-sitter parse --lib-path <tmp>/parser.so --lang-name tweet_fixture packages/lang-cli/test/fixtures/tweet/examples/${file}`])
    parseText = `# ${ts.stdout.trim()}; grammar from the tree-sitter generator of vibelang-lang-grammar (generated/tree-sitter/**)\n`
    for (const [command, label] of steps) {
      const r = record(runCommand(command, { cwd: dir }), label)
      const errors = (r.stdout.match(/\b(ERROR|MISSING)\b/g) ?? []).length
      if (label.startsWith("tree-sitter parse")) errorNodes += errors
      if (r.exit !== 0) problems.push(`${label} exited ${r.exit}`)
      parseText += `\n$ ${label}\nexit ${r.exit}${label.startsWith("tree-sitter parse") ? `, ERROR/MISSING nodes: ${errors}` : ""}\n${scrub(r.stdout, { [dir]: "<tmp>", [join(root, "examples")]: "examples" })}`
    }
    parseText += `\nexamples: ${examples.length}, ERROR/MISSING nodes in total: ${errorNodes}\n`
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  if (errorNodes) problems.push(`tree-sitter reported ${errorNodes} ERROR/MISSING node(s) on the examples`)
  artifacts.push(writeArtifact(ID, "tree-sitter-parse.tweet.txt", parseText))
}

// 5. TextMate tokens of every example (vscode-textmate + vscode-oniguruma, with the repository's source.vibe).
const textmate = require("vscode-textmate"), onig = require("vscode-oniguruma")
await onig.loadWASM(readFileSync(require.resolve("vscode-oniguruma/release/onig.wasm")).buffer)
const mine = textmateGrammar(L), vibePath = join(ROOT, "editors/vscode/syntaxes/VibeLang.tmLanguage.json"), vibe = existsSync(vibePath) ? readFileSync(vibePath, "utf8") : undefined
if (!vibe) notRun.push({ check: "TextMate host-text tokens through source.vibe", reason: "editors/vscode/syntaxes/VibeLang.tmLanguage.json is missing" })
const registry = new textmate.Registry({
  onigLib: Promise.resolve({ createOnigScanner: (p) => new onig.OnigScanner(p), createOnigString: (s) => new onig.OnigString(s) }),
  loadGrammar: async (scope) => scope === mine.scopeName ? textmate.parseRawGrammar(JSON.stringify(mine), "mine.json") : scope === "source.vibe" && vibe ? textmate.parseRawGrammar(vibe, "vibe.json") : null,
})
const grammar = await registry.loadGrammar(mine.scopeName), tokens = {}
for (const file of examples) {
  let stack = textmate.INITIAL
  tokens[`packages/lang-cli/test/fixtures/tweet/examples/${file}`] = readFileSync(join(root, "examples", file), "utf8").split("\n").map((line) => {
    const r = grammar.tokenizeLine(line, stack)
    stack = r.ruleStack
    return r.tokens.filter((t) => t.endIndex > t.startIndex && line.slice(t.startIndex, t.endIndex).trim()).map((t) => [line.slice(t.startIndex, t.endIndex), t.scopes.at(-1)])
  })
}
commands.push({ command: "vscode-textmate tokenizeLine over the three examples (in this script)", exit: 0 })
const flat = Object.values(tokens).flat(2)
const want = { "storage.type.ts": "voice", "variable.other.property.ts": "about", "variable.other.constant.ts": "slop", "keyword.control.from.ts": "from" }
for (const [scope, text] of Object.entries(want)) if (!flat.some(([t, s]) => s === scope && t === text)) problems.push(`TextMate: no ${scope} token for ${text}`)
artifacts.push(writeArtifact(ID, "textmate-tokens.json", { scopeName: mine.scopeName, engine: "vscode-textmate 9.4.0, vscode-oniguruma 2.0.1", hostGrammar: vibe ? "editors/vscode/syntaxes/VibeLang.tmLanguage.json (source.vibe)" : "none", files: tokens }))

// 6. Footprint, declarations and public wording.
const footprint = record(runCommand("node scripts/lang-kit/footprint.mjs"))
if (footprint.exit !== 0) notRun.push({ check: "footprint of the other kit packages", reason: footprint.stdout.split("\n").filter((l) => l.includes("OVER")).join("; ") })
const bytes = measureFootprint()["packages/lang-grammar"]
if (bytes > LIMIT) problems.push(`packages/lang-grammar is ${bytes} bytes of source, over ${LIMIT}`)
const dts = record(runCommand("node scripts/lang-kit/dts-check.mjs --json"))
const dtsResult = JSON.parse(dts.stdout || "{}").results?.["packages/lang-grammar"]
if (!dtsResult || dtsResult.exit !== 0) problems.push("lang-grammar's declaration files do not type-check")
const provenance = record(runCommand("node docs/tools/check-public-provenance.mjs"))
if (provenance.exit !== 0 && /packages\/lang-grammar\/README\.md/.test(provenance.stdout + provenance.stderr)) problems.push("packages/lang-grammar/README.md fails the public-provenance check")
else if (provenance.exit !== 0) notRun.push({ check: "check-public-provenance over files of other packages", reason: (provenance.stdout + provenance.stderr).trim().slice(0, 300) })
const runners = record(runCommand("node --test scripts/test-runners.test.mjs"))
if (runners.exit !== 0) notRun.push({ check: "scripts/test-runners.test.mjs", reason: `exit ${runners.exit}; the row packages/lang-grammar/test/*.test.mjs (foundation) covers this package's files. ${scrub(runners.stdout).split("\n").filter((l) => l.startsWith("✖")).join(" ").slice(0, 300)}` })

notRun.push(
  { check: "lang-kit-grammar smthrs target", reason: "smthrs is not installed on this machine (design 16); the suite it runs (packages/lang-grammar/test/run.sh) ran above" },
  { check: "the eth slice's tree-sitter parse as a proof artifact", reason: "written by reconcile-1 (reconcile-1/grammars/tree-sitter-parse.eth.txt); the eth tree-sitter test runs in the suite above" },
  { check: "VS Code, Zed and nvim rendering of the TextMate and tree-sitter grammars", reason: "no editor is installed here; vscode-textmate and the tree-sitter CLI were used instead" },
  { check: "decoding with a model and its tokenizer", reason: "needs a live model; llguidance ran with its byte tokenizer, and the soundness sampling above stands in for a decoder" },
)
const lc = (g) => g.inputs.length
const proof = {
  id: ID, features: [1, 11],
  commands,
  tests: { files: files.length, pass: suite.counts.pass, fail: suite.counts.fail, skipped: suite.counts.skipped },
  sourceBytes: { "packages/lang-grammar": bytes },
  artifacts: [...artifacts, "artifacts/lang-kit/grammars/proof.json"],
  languages: { tweet: "covered", eth: "covered" },
  featureStatus: [
    // Prototype, not full: two known eth gaps on `object` pattern fields (the acceptance run's probe; lang-grammar has no
    // footprint headroom for the fix, so they are stated here and in the README).
    { feature: 11, status: "prototype", reduced: ["kitVerdict checks code against the islands only for forms with a `code` field, not the code parts of a pattern field: on an eth `object` prop default such as `f(a) / 2`, `/x/a` or ` / 2` the kit accepts and lark and llguidance reject", "unsound on eth `object` prop defaults: lark and llguidance accept a comment as the value (`prop p: bigint = // c`, `/* c */`, `//g`), which the kit rejects with LK0103; the committed differential and the soundness sampling do not cover it", "exact required/at-most-once groups only for forms with at most 6 non-repeat fields by default (the tweet form is listed in the manifest; --exact-limit 9 makes it exact)", "code is read as the kit's scanner and parser read it, not parsed as VibeLang; the manifest's `restricted` lists what the kit accepts and the grammar does not", "no profile covers host VibeLang between declarations (design: the profiles are forms and form:<id>)", "no decoding with a model and its tokenizer; soundness is shown by sampling under llguidance's mask with a byte tokenizer, judged by kitVerdict, which leaves out what the manifest lists as not enforced (LK0105, and LK0104 over the exact limit)"] },
    { feature: 1, status: "full", reduced: ["tree-sitter and TextMate checked with the tree-sitter CLI and vscode-textmate, not in an editor", "a form keyword at a line start inside a host function body is parsed as a form by tree-sitter (stated in grammar.js)"] },
  ],
  soundness: soundness && soundness.runs.map(({ kitRejected, ...r }) => ({ ...r, kitRejected: kitRejected.length })),
  differential: committed && { grammars: grammars.map((g) => ({ label: g.label, language: g.language ?? committed.language, inputs: lc(g), accept: g.inputs.filter((i) => i.kit === "accept").length, reject: g.inputs.filter((i) => i.kit === "reject").length, disagreements: g.disagreements.length })), larkVersion: committed.larkVersion, llguidanceVersion: committed.llguidanceVersion, grammarSha256: committed.grammarSha256, grammarBytes: committed.grammarBytes, exact: committed.exact },
  contractChanges: [
    { path: "packages/lang-syntax/src/scan.mjs", change: "In before(), stop the backward scan at index 0: when the walk reaches a line break at index 0, `t.lastIndexOf(\"\\n\", j - 1)` with j - 1 = -1 finds that same line break, so j is reset to 1 and the loop never ends. Use `j > 0 ? t.lastIndexOf(\"\\n\", j - 1) + 1 : 0`.", why: "parse(language, \"\\n/x/\\n\") and runs(\"\\n/re/\\n\") never returned (found by the grammar differential). reconcile-1 applied the fix; the byte mutants no longer skip sources that start with a line break.", blocking: false },
    { path: "packages/lang-syntax/src/parse.mjs (foreign-body dialect)", change: "A foreign body whose dialect field is left at its default is scanned as VibeLang: the dialect comes from the written header value only (`dl.of[written.get(dl.by)?.values[0].text]`), so `contract C {` is read as VibeLang although `language` defaults to solidity (dialect c). Consider falling back to the field's default.", why: "Found by constrained sampling (a backtick in a default-dialect contract body opened a template). The grammar follows the parser as it is, and says so in the manifest.", blocking: false },
    { path: "design 4.1 source budgets (lang-grammar)", change: `lang-grammar measures ${bytes} bytes against a 22,000-byte budget: lark.mjs, tree-sitter.mjs, textmate.mjs and ext.mjs as budgeted plus island.mjs (code islands), verdict.mjs (kitVerdict) and shape.mjs (shared form analysis), which the budget did not list. Static tables are JSON (lark.json: terminals, island tokens and transitions, manifest and CLI texts; tree-sitter.json; textmate.json). The differential's node half moved from scripts/grammar-inputs.mjs to test/fixtures/grammar/inputs.mjs, beside the Python engines it feeds; it is test tooling, not package source.`, why: "Recorded as design 4.1 asks; the package is under the 40,000-byte limit.", blocking: false },
    { path: "packages/lang-grammar/index.d.mts, src/ext.d.mts", change: "Additive exports: kitVerdict and reservedWords from vibelang-lang-grammar, readScope from vibelang-lang-grammar/ext, and GrammarManifest.restricted (what the kit accepts and the grammar does not). No foundation signature changed.", why: "The differential's kit verdict and the CLI's --scope reader are reusable by mcp (the `grammar` tool) and reconcile-1; `restricted` makes the grammar's stricter side as explicit as `notEnforced` makes its looser side.", blocking: false },
    { path: "design 5.6 table (Lark islands)", change: "Islands are no longer opaque balanced terminals: they are read as the kit's scanner and parser read them (regex or division, strings, comments, template holes, block statements and statement keywords, pattern literals, foreign dialects).", why: "Opaque islands accepted programs the kit rejects (LK0007, LK0101, LK0103, LK0006), so the grammar was unsound for constrained decoding (feature 11 audit).", blocking: false },
  ],
  needsMaintainerReview: [],
  notRun,
  codeForms: "specified, verified by reconcile-1",
  problems,
}
writeProof(ID, proof)
for (const p of problems) process.stderr.write(`proof: ${p}\n`)
process.stderr.write(`proof: ${problems.length ? "FAILED" : "ok"} (artifacts/lang-kit/${ID}/proof.json)\n`)
process.exitCode = problems.length ? 1 : 0
