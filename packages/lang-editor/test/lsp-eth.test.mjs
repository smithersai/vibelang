// The LSP proxy on the eth slice (code-bearing forms, a named prelude, scripted Solidity loaders, lazy ontology),
// through the real `vibe-lang lsp --stdio`: loader and kit diagnostics in source coordinates, the line-1 shift
// behind the 149-character prelude, exact positions inside islands, completion and formatting that leaves islands alone.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { loadLanguage, lowerFile } from "vibelang-lang-cli"
import { ethFixture, scratchProject } from "vibelang-lang-cli/testing"
import { formatProgram } from "vibelang-lang-dev/format"
import { applyEdits, at, startClient } from "./fixtures/lsp/client.mjs"

const fixture = (name) => readFileSync(new URL(`fixtures/lsp/eth/${name}`, import.meta.url), "utf8")
const files = Object.fromEntries(["line1.eth", "complete.eth", "messy.eth", "holders.eth", "pay.eth"].map((n) => [`lsp/${n}`, fixture(n)]))
let project, client, loaded
before(async () => {
  project = scratchProject({ from: ethFixture(), files })
  loaded = await loadLanguage({ cwd: project.root })
  client = startClient(project.root)
  await client.initialize()
})
after(async () => {
  assert.equal(await client.close(), 0)
  project.cleanup()
})
const errors = (ds) => ds.filter((d) => d.severity === 1).map((d) => `${at(d.range)} ${d.code}`)
const pos = (line, column) => ({ line: line - 1, character: column - 1 })

test("bad.eth: kit, loader (scripted Solidity) and ontology diagnostics at .eth positions; the compiler's echoes are suppressed", async () => {
  client.open("cases/bad.eth")
  const pushed = await client.published("cases/bad.eth")
  const pulled = (await client.result("textDocument/diagnostic", { textDocument: { uri: client.uri("cases/bad.eth") } })).items
  const want = ["3:14 LK0110", "4:15 LK0110", "9:8 LK0104", "12:8 LK0105", "18:5 SOL", "22:7 ES2101", "26:12 LK0006"]
  assert.deepEqual(errors(pushed), want)
  assert.deepEqual(errors(pulled), want)
  // Nothing beyond what `check` reports (no compiler hint such as TS6133).
  assert.deepEqual(pushed.map((d) => `${at(d.range)} ${d.code}`), want)
  assert.deepEqual(pulled.map((d) => `${at(d.range)} ${d.code}`), want)
  const sol = pulled.find((d) => d.code === "SOL")
  assert.equal(sol.source, "vibe-lang solidity")
  assert.match(sol.message, /ParserError: Expected ';'/)
  assert.ok(!pulled.some((d) => /^TS(2300|2304)$/.test(d.code)), "TS2300 and TS2304 on synthesised text are suppressed by the kit errors of their declarations")
})

test("a type error on line 1 behind the named prelude lands on the source column", async () => {
  const text = client.open("lsp/line1.eth")
  const lowered = await lowerFile(loaded, join(project.root, "lsp/line1.eth"), text, { file: "lsp/line1.eth" })
  assert.equal(lowered.preludeLength, 149)
  const e = (await client.published("lsp/line1.eth")).find((d) => d.code === "TS2322")
  assert.equal(at(e.range), "1:7", "lowered column 156 is source column 7")
})

test("positions inside islands are exact both ways: hover and definition in an action body and its parameters", async () => {
  const rel = "examples/ledger.eth", uri = client.uri(rel), text = client.open(rel), lines = text.split("\n")
  assert.deepEqual(errors(await client.published(rel)), [])
  const body = lines[27], params = lines[24]
  assert.equal(body, "  const receipt = try self.write.transfer(to, amount)")
  const hover = await client.result("textDocument/hover", { textDocument: { uri }, position: pos(28, 10) })
  assert.match(hover.contents.value, /receipt/)
  assert.deepEqual(hover.range, { start: pos(28, 9), end: pos(28, 16) }, "the compiler's range inside the block island maps back exactly")
  const def = [await client.result("textDocument/definition", { textDocument: { uri }, position: pos(28, body.indexOf("amount") + 2) })].flat()
  const col = params.indexOf("amount") + 1
  assert.deepEqual(def, [{ uri, range: { start: pos(25, col), end: pos(25, col + 6) } }], "amount is defined in the params island")
  const supply = await client.result("textDocument/hover", { textDocument: { uri }, position: pos(35, lines[34].indexOf("coin.supply") + 7) })
  assert.match(supply.contents.value, /supply/)
})

test("completion in an object body: keys, the KeyKind words after `key`, contract names after `implements`", async () => {
  const rel = "lsp/complete.eth", uri = client.uri(rel)
  let text = client.open(rel)
  await client.published(rel)
  const complete = async (line, version) => {
    const lines = text.split("\n")
    lines[5] = line
    text = lines.join("\n")
    client.notify("textDocument/didChange", { textDocument: { uri, version }, contentChanges: [{ text }] })
    return (await client.result("textDocument/completion", { textDocument: { uri }, position: pos(6, line.length + 1) })).items.map((i) => i.label)
  }
  assert.deepEqual((await complete("  ", 2)).sort(), ["implements", "key", "link", "prop", "title"])
  assert.deepEqual(await complete("  key ", 3), ["address", "hash", "number", "string"])
  assert.deepEqual(await complete("  implements C", 4), ["Coin"])
  const published = await client.published(rel, 4)
  assert.ok(published.some((d) => d.code === "LK0105"), "the edited buffer is re-checked: the object still needs `key`")
})

test("formatting re-prints the forms and leaves the action's islands byte for byte", async () => {
  const rel = "lsp/messy.eth", text = client.open(rel)
  const edits = await client.result("textDocument/formatting", { textDocument: { uri: client.uri(rel) }, options: { tabSize: 2, insertSpaces: true } })
  const formatted = applyEdits(text, edits)
  assert.equal(formatted, formatProgram(loaded.language, text))
  assert.notEqual(formatted, text)
  const island = text.slice(text.indexOf("(to: Address"), text.indexOf("\n}\n\nobject Vault") + 2)
  assert.ok(formatted.includes(island), "the params and block islands are unchanged")
  const first = text.split("\n").findIndex((l) => l.startsWith("action Pay")), last = first + 4
  for (const e of edits) assert.ok(e.range.end.line <= first || e.range.start.line > last, `edit ${at(e.range)} stays outside the action`)
})

test("hover on a field key and definition on a reference (`implements Coin`) in ledger.eth", async () => {
  const uri = client.uri("examples/ledger.eth")
  const hover = await client.result("textDocument/hover", { textDocument: { uri }, position: pos(14, 4) })
  assert.match(hover.contents.value, /\*\*key\*\*: `KeyKind`, required/)
  assert.match(hover.contents.value, /One of `address`, `hash`, `number`, `string`/)
  assert.deepEqual(hover.range, { start: pos(14, 3), end: pos(14, 6) })
  const def = [await client.result("textDocument/definition", { textDocument: { uri }, position: pos(20, 15) })].flat()
  assert.deepEqual(def, [{ uri, range: { start: pos(4, 10), end: pos(4, 14) } }])
})

test("a two-file project: pay.eth imports Holder from ./holders.eth.vibe; the action's target resolves across files", async () => {
  const rel = "lsp/pay.eth", uri = client.uri(rel)
  client.open(rel)
  assert.deepEqual(errors(await client.published(rel)), [])
  const target = [await client.result("textDocument/definition", { textDocument: { uri }, position: pos(3, 16) })].flat()
  assert.deepEqual(target, [{ uri: client.uri("lsp/holders.eth"), range: { start: pos(2, 8), end: pos(2, 14) } }])
  const param = [await client.result("textDocument/definition", { textDocument: { uri }, position: pos(5, 22) })].flat()
  assert.deepEqual(param, [{ uri, range: { start: pos(3, 23), end: pos(3, 29) } }], "`amount` in the body island is the parameter in the params island")
})
