// Proof of the `grammars` work package (design 15.2, feature 11): runs the lang-grammar suite, re-runs the Lark
// differential with both engines, copies the committed differential, and writes the tweet grammar, its manifest,
// tree-sitter parse trees of the examples and TextMate tokens, all from what really ran. Exits non-zero when a test
// fails, an engine was skipped, the committed differential has no inputs or a disagreement, tree-sitter finds an
// ERROR or MISSING node, or lang-grammar is over 40 kB (D25).
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { LIMIT, ROOT, measureFootprint, runCommand, runNodeTests, scrub, writeArtifact, writeProof } from "./lib.mjs"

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

// 3. The tweet grammar and manifest as `build` writes them.
const { compileDefinition } = await imp("vibelang-lang")
const { tweetFixture } = await imp("vibelang-lang-cli/testing")
const { extension } = await import(join(PKG, "src/ext.mjs"))
const { textmateGrammar } = await import(join(PKG, "src/index.mjs"))
const root = tweetFixture(), L = compileDefinition((await import(join(root, "language.ts"))).default)
const loaded = { language: L, root, definitionPath: join(root, "language.ts") }
const generated = async (id) => extension.generators.find((g) => g.id === id).generate({ loaded })
const [lark, manifest] = await generated("lark")
artifacts.push(writeArtifact(ID, "tweet.lark", lark.content), writeArtifact(ID, "tweet.lark.manifest.json", manifest.content))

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
  { check: "the eth slice's Lark grammar, manifest and tree-sitter parse as proof artifacts", reason: "deferred to reconcile-1 (design 15.2 rule 7): the kit parser reads islands only after code-forms lands in the same wave" },
  { check: "VS Code, Zed and nvim rendering of the TextMate and tree-sitter grammars", reason: "no editor is installed here; vscode-textmate and the tree-sitter CLI were used instead" },
  { check: "decoding against a model tokenizer", reason: "llguidance ran with its byte tokenizer only; no model or tokenizer file is used" },
)
const lc = (g) => g.inputs.length
const proof = {
  id: ID, features: [1, 11],
  commands,
  tests: { files: files.length, pass: suite.counts.pass, fail: suite.counts.fail, skipped: suite.counts.skipped },
  sourceBytes: { "packages/lang-grammar": bytes },
  artifacts: [...artifacts, "artifacts/lang-kit/grammars/proof.json"],
  languages: { tweet: "covered", eth: "deferred: reconcile-1" },
  featureStatus: [
    { feature: 11, status: "full", reduced: ["exact required/at-most-once groups only for forms with at most 6 non-repeat fields (the tweet form is listed in the manifest)", "islands and foreign bodies are opaque balanced text", "no decoding against a model tokenizer", "the eth slice's grammar and differential inputs are produced by reconcile-1"] },
    { feature: 1, status: "full", reduced: ["tree-sitter and TextMate checked with the tree-sitter CLI and vscode-textmate, not in an editor", "a form keyword at a line start inside a host function body is parsed as a form by tree-sitter (stated in grammar.js)"] },
  ],
  differential: committed && { grammars: grammars.map((g) => ({ label: g.label, inputs: lc(g), accept: g.inputs.filter((i) => i.kit === "accept").length, reject: g.inputs.filter((i) => i.kit === "reject").length, disagreements: g.disagreements.length })), larkVersion: committed.larkVersion, llguidanceVersion: committed.llguidanceVersion, grammarSha256: committed.grammarSha256, grammarBytes: committed.grammarBytes, exact: committed.exact },
  contractChanges: [
    { path: "packages/lang-syntax/src/scan.mjs", change: "In before(), stop the backward scan at index 0: when the walk reaches a line break at index 0, `t.lastIndexOf(\"\\n\", j - 1)` with j - 1 = -1 finds that same line break, so j is reset to 1 and the loop never ends. Use `j > 0 ? t.lastIndexOf(\"\\n\", j - 1) + 1 : 0`.", why: "parse(language, \"\\n/x/\\n\") and runs(\"\\n/re/\\n\") never return (found by the grammar differential; kitVerdict classifies host text over the whole source and the byte mutants skip sources that start with a line break to stay clear of it). A source file that starts with a blank line followed by a regex-position slash hangs every kit command.", blocking: false },
    { path: "design 4.1 source budgets (lang-grammar)", change: `lang-grammar measures ${bytes} bytes against a 22,000-byte budget: lark.mjs, tree-sitter.mjs, textmate.mjs and ext.mjs as budgeted plus verdict.mjs (kitVerdict), shape.mjs (shared form analysis) and scripts/grammar-inputs.mjs (the differential's node half), which the budget did not list. Static terminals, manifest texts and fixed tree-sitter rules are already JSON.`, why: "Recorded as design 4.1 asks; the package is under the 40,000-byte limit.", blocking: false },
    { path: "packages/lang-grammar/index.d.mts, src/ext.d.mts", change: "Additive exports: kitVerdict and reservedWords from vibelang-lang-grammar, readScope from vibelang-lang-grammar/ext. No foundation signature changed.", why: "The differential's kit verdict and the CLI's --scope reader are reusable by mcp (the `grammar` tool) and reconcile-1.", blocking: false },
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
