// The LSP proxy on the tweet fixture (design 14 feature 1), through the real `vibe-lang lsp --stdio` and a scripted
// client: diagnostics at language-file positions (with the line-1 prelude shift), hover on keys, completion,
// definition and references, formatting, and a two-file project.
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { loadLanguage, lowerFile } from "vibelang-lang-cli"
import { scratchProject, tweetFixture } from "vibelang-lang-cli/testing"
import { formatProgram } from "vibelang-lang-dev/format"
import { applyEdits, at, startClient } from "./fixtures/lsp/client.mjs"

const fixture = (name) => readFileSync(new URL(`fixtures/lsp/tweet/${name}`, import.meta.url), "utf8")
const files = Object.fromEntries(["line1.tweet", "voices.tweet", "main.tweet", "complete.tweet", "messy.tweet"].map((n) => [`lsp/${n}`, fixture(n)]))
let project, client, loaded
before(async () => {
  project = scratchProject({ from: tweetFixture(), files })
  loaded = await loadLanguage({ cwd: project.root })
  client = startClient(project.root)
  await client.initialize()
})
after(async () => {
  assert.equal(await client.close(), 0)
  project.cleanup()
})
const errors = (ds) => ds.filter((d) => d.severity === 1).map((d) => `${at(d.range)} ${d.code}`)
const all = (ds) => ds.map((d) => `${at(d.range)} ${d.code}`)
const pos = (line, column) => ({ line: line - 1, character: column - 1 })

test("bad.tweet: pushed and pulled diagnostics are the eight of `check`, at language-file positions", async () => {
  client.open("cases/bad.tweet")
  const pushed = await client.published("cases/bad.tweet")
  const pulled = await client.result("textDocument/diagnostic", { textDocument: { uri: client.uri("cases/bad.tweet") } })
  const want = ["9:3 LK0101", "10:9 LK0102", "17:9 TS2322", "18:7 TW2101", "19:12 LK0102", "22:14 LK0210", "27:8 TW2201", "28:6 TW2202"]
  assert.deepEqual(errors(pushed), want)
  assert.deepEqual(errors(pulled.items), want)
  // Nothing beyond what `check` reports: no compiler hint such as TS6133 for the unused host `const s`.
  assert.deepEqual(all(pushed), want)
  assert.deepEqual(all(pulled.items), want)
  assert.ok(!pulled.items.some((d) => d.code === "TS2741"), "the compiler's TS2741 at 22:14 is suppressed by LK0210")
  const kit = pulled.items.find((d) => d.code === "LK0102" && d.range.start.line === 9)
  assert.equal(kit.source, "vibe-lang")
  assert.deepEqual(kit.range.end, pos(10, 17), "a kit diagnostic covers its token (hashtags)")
  assert.equal(pulled.items.find((d) => d.code === "TS2322").source, "ts")
})

test("a type error on line 1 behind the prelude lands on the source column", async () => {
  const text = client.open("lsp/line1.tweet")
  const lowered = await lowerFile(loaded, join(project.root, "lsp/line1.tweet"), text, { file: "lsp/line1.tweet" })
  assert.ok(lowered.preludeLength > 0, "the lowering has a prelude on line 1")
  const ds = await client.published("lsp/line1.tweet")
  const e = ds.find((d) => d.code === "TS2322")
  assert.equal(at(e.range), "1:7", `the compiler reports column ${lowered.preludeLength + 7} of the lowered line`)
  assert.deepEqual(e.range.end, pos(1, 12))
})

test("hover on a field key shows the field from the definition and the compiler's type; on a keyword, the form", async () => {
  client.open("examples/shower-thought.tweet")
  const key = await client.result("textDocument/hover", { textDocument: { uri: client.uri("examples/shower-thought.tweet") }, position: pos(11, 4) })
  assert.match(key.contents.value, /\*\*about\*\*: `string`, required/)
  assert.match(key.contents.value, /about: string/, "the compiler's answer for the mapped key is included")
  assert.equal(at(key.range), "11:3", "the native hover range maps back to the key")
  const keyword = await client.result("textDocument/hover", { textDocument: { uri: client.uri("examples/shower-thought.tweet") }, position: pos(9, 2) })
  assert.match(keyword.contents.value, /\*\*voice\*\* `Voice`/)
  assert.match(keyword.contents.value, /Who is talking/)
})

test("definition on a reference goes to the declaration; references find every use", async () => {
  const uri = client.uri("examples/shower-thought.tweet")
  const def = await client.result("textDocument/definition", { textDocument: { uri }, position: pos(25, 10) })
  const loc = [def].flat()[0]
  assert.equal(loc.uri, uri)
  assert.deepEqual(loc.range, { start: pos(9, 7), end: pos(9, 11) })
  const refs = await client.result("textDocument/references", { textDocument: { uri }, position: pos(9, 8), context: { includeDeclaration: true } })
  assert.deepEqual(refs.filter((r) => r.uri === uri).map((r) => at(r.range)).sort(), ["25:9", "9:7"])
})

test("hover on a declaration's name is the compiler's answer for its constant, not for its quoted `name` field", async () => {
  const hover = await client.result("textDocument/hover", { textDocument: { uri: client.uri("examples/shower-thought.tweet") }, position: pos(9, 8) })
  assert.match(hover?.contents.value ?? "", /const Will: \{/)
  assert.equal(at(hover.range), "9:7")
})

test("completion offers the form's keys at a statement start, enum words after an enum key and names after a reference key", async () => {
  const rel = "lsp/complete.tweet", uri = client.uri(rel)
  let text = client.open(rel)
  await client.published(rel)
  const complete = async (line, version) => {
    const lines = text.split("\n")
    lines[6] = line
    text = lines.join("\n")
    client.notify("textDocument/didChange", { textDocument: { uri, version }, contentChanges: [{ text }] })
    return (await client.result("textDocument/completion", { textDocument: { uri }, position: pos(7, line.length + 1) })).items
  }
  const keys = await complete("  fo", 2)
  assert.ok(["voice", "format", "variants", "rubric", "model", "search", "posts", "stages"].every((k) => keys.some((i) => i.label === k)))
  assert.ok(!keys.some((i) => i.label === "max"), "max is already set and is not repeatable")
  assert.deepEqual(keys.find((i) => i.label === "format").textEdit.range, { start: pos(7, 3), end: pos(7, 5) })
  assert.deepEqual((await complete("  format ", 3)).map((i) => i.label), ["single", "thread", "long"])
  assert.deepEqual((await complete("  search x, w", 4)).map((i) => i.label), ["x", "web"])
  assert.deepEqual((await complete("  voice ", 5)).map((i) => i.label), ["Terse"])
})

test("formatting answers with formatProgram's text as line edits; host lines stay outside every edit", async () => {
  const rel = "lsp/messy.tweet", text = client.open(rel)
  const edits = await client.result("textDocument/formatting", { textDocument: { uri: client.uri(rel) }, options: { tabSize: 4, insertSpaces: true } })
  assert.equal(applyEdits(text, edits), formatProgram(loaded.language, text))
  assert.ok(edits.length >= 2)
  const host = text.split("\n").flatMap((l, i) => (l.startsWith("const keep") || l.startsWith("export function") ? [i] : []))
  for (const line of host) assert.ok(edits.every((e) => line < e.range.start.line || line >= e.range.end.line), `host line ${line + 1} is not edited`)
})

test("a two-file project: main.tweet imports Will from ./voices.tweet.vibe; definition crosses files; save writes the sibling", async () => {
  const rel = "lsp/main.tweet", uri = client.uri(rel)
  client.open(rel)
  const ds = await client.published(rel)
  assert.deepEqual(errors(ds), [], "the import resolves: no errors")
  assert.ok(existsSync(join(project.root, "lsp/voices.tweet.vibe")), "the imported file's sibling was written for the compiler")
  const def = [await client.result("textDocument/definition", { textDocument: { uri }, position: pos(6, 9) })].flat()
  assert.deepEqual(def, [{ uri: client.uri("lsp/voices.tweet"), range: { start: pos(2, 7), end: pos(2, 11) } }])
  const names = await client.result("textDocument/hover", { textDocument: { uri }, position: pos(6, 9) })
  assert.match(names.contents.value, /Will/)
  client.notify("textDocument/didSave", { textDocument: { uri } })
  await client.result("textDocument/diagnostic", { textDocument: { uri } })
  assert.ok(existsSync(join(project.root, "lsp/main.tweet.vibe")) && existsSync(join(project.root, "lsp/main.tweet.vibe.map")), "save wrote main.tweet.vibe and its map")
  assert.match(readFileSync(join(project.root, "lsp/main.tweet.vibe"), "utf8"), /\/\/# sourceMappingURL=main\.tweet\.vibe\.map/)
})

test("a named import is completed by its local alias", async () => {
  const rel = "lsp/alias.tweet", uri = client.uri(rel)
  client.open(rel, 'import { Will as Author } from "./voices.tweet.vibe"\nthought Idea "ok"\ntweet Post from Idea {\n  voice Author\n}\n')
  assert.deepEqual(errors(await client.published(rel)), [])
  const result = await client.result("textDocument/completion", { textDocument: { uri }, position: pos(4, 9) })
  assert.deepEqual(result.items.map((item) => item.label), ["Author"])
})
