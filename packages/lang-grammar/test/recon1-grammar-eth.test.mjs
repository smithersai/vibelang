// reconcile-1: the grammars on the eth slice (design 15.4, deferred by grammars). larkGrammar generates and its
// manifest names every code-bearing form; the kit accepts what the sampler emits; lark and llguidance agree with the
// kit on the samples and the fixture's files; tree-sitter generates, builds and parses them with no ERROR node, except
// where a header value is spelled like a form keyword, a limit grammar.js states.
// The engine tests are skipped, with the reason, only when the venv or the tree-sitter CLI is absent; the reconcile-1
// proof script fails in that case instead of counting them (D25).
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { after, test } from "node:test"
import { fileURLToPath } from "node:url"
import { compileDefinition, parse } from "vibelang-lang"
import { ethFixture } from "vibelang-lang-cli/testing"
import { sampleProgram } from "vibelang-lang-quality/sample"
import { kitVerdict, larkGrammar } from "../src/index.mjs"
import { extension } from "../src/ext.mjs"
import { readDefinition } from "../../lang-dsl/src/node.mjs"

const root = ethFixture(), L = compileDefinition(readDefinition(join(root, "language.lang")))
const pkg = fileURLToPath(new URL("..", import.meta.url)), python = join(pkg, ".cache/venv/bin/python")
const files = ["examples", "corpus"].flatMap((d) => readdirSync(join(root, d)).filter((f) => f.endsWith(".eth")).sort().map((f) => `${d}/${f}`)).concat("cases/host-ledger.eth")
const samples = Array.from({ length: 40 }, (_, i) => sampleProgram(L, { seed: i + 1, declarations: 1 + (i % 8) }))

test("larkGrammar generates for the eth slice and its manifest lists every code-bearing form", () => {
  const { text, manifest } = larkGrammar(L)
  assert.equal(manifest.language, "eth-slice")
  assert.equal(manifest.hash, L.hash)
  assert.equal(manifest.bytes, Buffer.byteLength(text))
  for (const form of ["contract", "object", "action", "query"]) assert.match(text, new RegExp(`^${form}: `, "m"), form)
  const listed = (form, kind) => manifest.notEnforced.some((n) => n.form === form && n.kind === kind)
  assert.ok(listed("contract", "foreign"), "the foreign body is opaque")
  for (const form of ["object", "action", "query"]) assert.ok(listed(form, "host"), `${form}: islands are opaque host text`)
  assert.ok(manifest.notEnforced.some((n) => n.kind === "rule"), "rules (ES2101) are not enforced by the grammar")
})

test("the kit parser and kitVerdict accept every sampled eth program", () => {
  for (const [i, s] of samples.entries()) {
    assert.deepEqual(s.skipped, [])
    assert.deepEqual(parse(L, s.source).diagnostics, [], `seed ${i + 1}`)
    assert.deepEqual(kitVerdict(L, s.source), { accept: true, reasons: [] }, s.source)
  }
})

const venvMissing = existsSync(python) ? undefined : "the grammar venv is absent (sh packages/lang-grammar/scripts/grammar-venv.sh)"
test("lark (Earley) and llguidance agree with the kit on the samples and the fixture's files", { skip: venvMissing }, () => {
  const { text } = larkGrammar(L)
  const inputs = [...samples.map((s, i) => ({ id: `sample-${i + 1}`, origin: "sampled", source: s.source })), ...files.map((f) => ({ id: f, origin: "fixture", source: readFileSync(join(root, f), "utf8") }))]
    .map((x) => ({ ...x, kit: kitVerdict(L, x.source).accept ? "accept" : "reject" }))
  const r = spawnSync(python, [join(pkg, "test/fixtures/grammar/engines.py")], { input: JSON.stringify({ label: "eth-slice forms", grammar: text, inputs }), encoding: "utf8", maxBuffer: 1 << 28 })
  assert.equal(r.status, 0, r.stderr)
  const { rows } = JSON.parse(r.stdout)
  assert.equal(rows.length, inputs.length)
  for (const row of rows) assert.ok(row.kit === row.lark && row.lark === row.llguidance, `${row.id}: kit ${row.kit}, lark ${row.lark}, llguidance ${row.llguidance}`)
  assert.equal(rows.filter((x) => x.origin === "sampled" && x.kit === "accept").length, samples.length)
  assert.ok(rows.some((x) => x.kit === "reject"), "a fixture file with host code is rejected by all three, so agreement is not vacuous")
})

const cli = spawnSync("tree-sitter", ["--version"], { encoding: "utf8" }), cc = spawnSync("cc", ["--version"], { encoding: "utf8" })
const tsMissing = cli.error ? `tree-sitter CLI not found (${cli.error.code})` : cc.error ? `no C compiler (${cc.error.code})` : undefined
const dir = mkdtempSync(join(tmpdir(), "lang-grammar-eth-"))
after(() => rmSync(dir, { recursive: true, force: true }))

test("tree-sitter generates, builds and parses the eth files and samples with no ERROR or MISSING node outside the stated limit", { skip: tsMissing }, async () => {
  for (const f of await extension.generators.find((g) => g.id === "tree-sitter").generate({ loaded: { language: L, root, definitionPath: join(root, "language.lang") } })) {
    const path = join(dir, f.path.replace(/^generated\/tree-sitter\//, ""))
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, f.content)
  }
  const run = (args) => spawnSync("tree-sitter", args, { cwd: dir, encoding: "utf8", timeout: 240_000 })
  assert.equal(run(["generate"]).status, 0)
  assert.equal(run(["build", "-o", join(dir, "parser.so"), "."]).status, 0)
  const lib = ["--lib-path", join(dir, "parser.so"), "--lang-name", "eth_slice"]
  samples.forEach((s, i) => writeFileSync(join(dir, `sample-${i + 1}.eth`), s.source))
  // The stated limit of grammar.js: a header value spelled like a form keyword (`contract X abi`) is read as the
  // keyword. Those samples must show an ERROR node, and every other input none.
  const clash = (source) => /^(contract|abi) \w+ abi\b/m.test(source)
  assert.match(readFileSync(join(dir, "grammar.js"), "utf8"), /Known limit: a header value spelled like a form keyword \(`abi`\)/)
  const inputs = [...files.map((f) => [join(root, f), false]), ...samples.map((s, i) => [join(dir, `sample-${i + 1}.eth`), clash(s.source)])]
  assert.ok(inputs.filter(([, c]) => !c).length >= 30, "most samples have no clash")
  for (const [file, limit] of inputs) {
    const parsed = run(["parse", ...lib, file])
    if (limit) assert.match(parsed.stdout, /ERROR/, `${file}: the stated limit`)
    else {
      assert.equal(parsed.status, 0, `${file}: ${parsed.stdout}${parsed.stderr}`)
      assert.doesNotMatch(parsed.stdout, /ERROR|MISSING/, file)
    }
  }
  const ledger = run(["parse", ...lib, join(root, "examples/ledger.eth")]).stdout
  for (const node of ["contract", "object", "action", "query", "foreign", "code_block", "object_props", "object_links"]) assert.match(ledger, new RegExp(`\\(${node} `), node)
  // A link on the line after a prop is its own statement, not more of the prop's expression.
  assert.match(ledger, /\(object_props \[20, 2\] - \[20, 34\][\s\S]*?\(object_links \[21, 2\] - \[21, 70\]/)
  const bad = run(["parse", ...lib, join(root, "cases/bad.eth")])
  assert.match(bad.stdout, /ERROR|MISSING/, "a broken program does show ERROR nodes, so the check above is not vacuous")
})
