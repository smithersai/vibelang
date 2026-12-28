import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"
import { TextDocument } from "vscode-languageserver-textdocument"
import { EditorWorkspace } from "../../core/editor.mjs"
import { legacyForms, portingOrder } from "../../../../scripts/legacy-forms.mjs"

const bin = fileURLToPath(new URL("../../bin/vibelang", import.meta.url))
const guide = readFileSync(new URL("../../../../docs/user/src/setup/language-plugins.md", import.meta.url), "utf8").replaceAll("\r\n", "\n")

// The first fenced block after `heading` that contains `text`, exactly as published.
function published(heading, text) {
  const section = guide.slice(guide.indexOf(heading))
  const block = [...section.matchAll(/```\w+\n([\s\S]*?)```/g)].find(([, code]) => code.includes(text))
  assert.ok(block, `no block with ${text} after ${heading}`)
  return block[1]
}

function project(t, files) {
  const root = mkdtempSync(join(tmpdir(), "vibe-guide-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, "src"))
  for (const [name, text] of Object.entries(files)) writeFileSync(join(root, name), text)
  return root
}

const eventProject = () => ({
  "package.json": '{"type":"module"}',
  "tsconfig.json": '{"compilerOptions":{"module":"NodeNext","target":"ES2022","strict":true,"lib":["ES2022","DOM"],"types":[]},"include":["src"]}',
  "vibe.config.json": '{"plugins":["./events.mjs"]}',
  "events.mjs": published("## Write a plugin", "domain-events"),
  "src/orders.vibe": published("## Write a plugin", "new OrderPlaced")
})

test("the guide's declaration plugin runs its example", t => {
  const root = project(t, eventProject())
  const result = spawnSync(process.execPath, [bin, "run", "src/orders.vibe"], { cwd: root, encoding: "utf8" })
  assert.equal(result.status, 0, result.stdout + result.stderr)
  assert.equal(result.stdout, "OrderPlaced 42\n")
})

test("the guide's plugin keeps editor features on authored names and recovers from unfinished declarations", async t => {
  const root = project(t, eventProject())
  const file = join(root, "src/orders.vibe"), source = readFileSync(file, "utf8")
  const workspace = new EditorWorkspace([root])
  t.after(() => workspace.reload())
  let version = 0
  const open = text => {
    const document = TextDocument.create(pathToFileURL(file).href, "vibe", ++version, text)
    workspace.update(document)
    return document
  }
  const at = (document, text, delta) => document.positionAt(document.getText().indexOf(text) + delta)

  const document = open(source)
  const editor = await workspace.project(file)
  assert.deepEqual(editor.diagnostics(file), [])
  assert.deepEqual(editor.completions(file, at(document, "data.total", 5)).map(item => item.label).sort(), ["id", "total"])
  assert.match(editor.hover(file, at(document, "data.total", 6)).contents[0].value, /total: number/)
  assert.match(editor.hover(file, at(document, "event OrderPlaced", 1)).contents.value, /^Declares a domain event/)
  const [definition] = editor.definitions(file, at(document, "new OrderPlaced", 5))
  assert.equal(document.offsetAt(definition.range.start), source.indexOf("OrderPlaced"))
  const renamed = TextDocument.applyEdits(document, editor.rename(file, at(document, "new OrderPlaced", 5), "OrderPaid").changes[document.uri])
  assert.equal(renamed, source.replaceAll("OrderPlaced", "OrderPaid"))

  const unfinished = open(source + "ev")
  const keyword = editor.completions(file, unfinished.positionAt(source.length + 2)).find(item => item.label === "event")
  assert.match(keyword.documentation.value, /^Declares a domain event/)

  // The word stays an ordinary name everywhere else, including at the start of a wrapped line.
  for (const text of [
    source.replaceAll("\n", "\r\n"),
    "export event Paid {\n  /*\nevent Old { id: string }\n  */\n  id: string\n}\nnew Paid({ id: \"1\" })\n",
    "export event Paid\r\n{ id: string }\r\nnew Paid({ id: \"1\" })\r\n",
    "const event: unknown = 1\nif (\n  event instanceof Error\n) event\nexport event Paid\n{ note: { text: string } }\nnew Paid({ note: { text: `\nevent Fake {` } })\n"
  ]) {
    open(text)
    assert.deepEqual(editor.diagnostics(file).map(issue => issue.message), [], text)
  }

  const total = "export function total(order: { total: number }) {\n  return order.total\n}\n"
  const rest = 'const label: string = "event Shipped {"\n'
  for (const [text, range, code] of [
    ["/* 😀 */\nexport event OrderPlaced\n" + rest, "OrderPlaced", "EVENT_BODY"],
    ["/* 😀 */\nexport event OrderPlaced { id: string\n", "OrderPlaced", "EVENT_BODY"],
    ["/* 😀 */\nevent { id: string }\n" + rest, "event", "EVENT_NAME"],
    ["/* 😀 */\nexport event Refunded { id: string\n\n" + source, "Refunded", "EVENT_BODY"],
    ["/* 😀 */\nexport event Refunded {\nexport event Paid { id: string }\nnew Paid({ id: \"1\" })\n", "Refunded", "EVENT_BODY"],
    ["/* 😀 */\nexport event Refunded { id: string\n\n" + total, "Refunded", "EVENT_BODY"],
    ["/* 😀 */\nexport event Refunded {\n  id: string\n\n" + total + "total({ total: 1 })\n", "Refunded", "EVENT_BODY"]
  ].flatMap(([text, ...rest]) => [[text, ...rest], [text.replaceAll("\n", "\r\n"), ...rest]])) {
    const broken = open(text)
    const issues = editor.diagnostics(file)
    assert.deepEqual(issues.map(issue => [broken.getText(issue.range), issue.message.split(":")[0]]), [[range, "domain-events " + code]], text)
    open(source)
    assert.deepEqual(editor.diagnostics(file), [])
  }
  // TypeScript would read this assignment as a field, so the plugin has to end the event before it.
  for (const indent of ["", "  "]) {
    const broken = open("let count = 0\nexport event Refunded { id: string\n\ncount = \"one\"\n".replace(/^(?=.)/gm, indent))
    assert.deepEqual(editor.diagnostics(file).map(issue => broken.getText(issue.range)), ["Refunded", "count"], indent)
  }
})

// Each line is one 0.0.x form. TypeScript's parser rejects every line except inline modules.
const samples = {
  "effect": ["effect function load() {}", "const x = effect { f() }", "const f = effect (id: string) => id", "class A { effect call() {} }"],
  "try": ["const x = try load()", "const x = try.all [a(), b()]", "f(try (load()))"],
  "catch": ["const x = load() catch (e) => 1", "const x = load() catch { when Missing: 1 }"],
  "A!E!R": ["type A = User!NotFound", "declare const x: number!!", "type B = string[]!Error", "type C = Option<User>!NotFound", "type D = (A | B)!Failed", "type E = { id: string }!Failed"],
  "error": ["error Missing { id: string }", "export error Timeout"],
  "schema": ['schema Code = "a"', "export schema User { id: string }"],
  "schema error": ["schema error Missing { id: string }"],
  "schema data": ["schema data Shape { Empty }"],
  "schema database": ['schema database Db (dialect: "sqlite") {}'],
  "data": ["data Delivery { Waiting; Sent { id: string } }"],
  "brand": ["brand UserId = string"],
  "service": ["service Users { find(id: string): string }"],
  "layer": ["layer Live = 1"],
  "provide": ["provide Live { f() }"],
  "match": ['const x = match (y) { when "a": 1; default: 2 }'],
  "do": ["const x = do { 1 }"],
  "|>": ["const x = y |> f(%)"],
  "fork": ["const x = fork work()", "const x = fork.in(scope) work()"],
  "join": ["const x = join fiber"],
  "for concurrent": ["for concurrent(2) (const x of xs) {}"],
  "for try": ["for try (const x of xs) {}"],
  "defer": ["defer close()", "defer { close() }"],
  "uninterruptible": ["uninterruptible { a() }", "restore { a() }"],
  "api": ['api Notes { base "/" }'],
  "task": ["task Double { }"],
  "workflow": ["workflow Twice { }"],
  "foreign": ['foreign "c" from "img" { }'],
  "module": ["module check { export const a = 1 }", "import { a } from check"]
}

test("each 0.0.x form is found on its own and has a replacement in the guide", () => {
  const rows = [...guide.slice(guide.indexOf("| Legacy form |")).matchAll(/^\| `([^`]+)` \|/gm)].map(([, form]) => form.replace("\\|", "|"))
  assert.deepEqual([...rows].sort(), Object.keys(samples).sort())
  for (const [form, lines] of Object.entries(samples)) for (const line of lines) {
    assert.deepEqual(legacyForms(line).map(found => found.form), [form], line)
  }
  assert.deepEqual(legacyForms("const x = load() catch effect (e) => g(e)").map(found => found.form), ["catch", "effect"])
  assert.deepEqual(legacyForms("const r = type / 2, e = effect { f() } / 1").map(found => found.form), ["effect"])
  assert.deepEqual(legacyForms("theorem halves(n: number)").map(found => found.form), ["other"])
})

test("ordinary TypeScript that reuses the same words has no 0.0.x forms", () => {
  for (const line of [
    "try { f() } catch (error) { g(error) } finally { h() }", "try { f() } catch { g() }",
    "do { f() } while (x)", "for (const data of rows) {}", "for await (const service of rows) {}",
    "const effect = 1, schema = 2, match = 3; effect + schema", "promise.catch((error) => error); a.fork.in(x)",
    "class effect {}\nclass A { try() { return 1 } match(x: string) { return x } }", "const o = { try: 1, catch: (e: Error) => e, do: 2 }",
    'import data from "x"; export { data as error } from "x"', "a!.b; a![0]; a!!.b; !a; if (a !== b) {}",
    "const s = 'schema User {'; // error Missing\nconst t = `task ${`do { ${1} }`} x`; const r = /service A/", "const x = a / b; const y = (a) / error",
    "const ok = <boolean>!value", "if (retries>!limit) stop()", "if (ready)!done && stop()",
    "interface Api { try(input: string): number }\nclass B { try(): number { return 1 } }"
  ]) assert.deepEqual(legacyForms(line), [], line)
  const page = "const user = try load()\nexport const A = () => <Table data loading title={try name()} />\nexport const B = () => <section><p>it's the data layer error</p>{try load()}<Row data /></section>\n"
  assert.deepEqual(legacyForms(page, "page.vibex").map(({ form }) => form), ["try", "try", "try"])
  for (const line of ["export const A = () => <p>it's from data layer error</p>", "export const B = () => <Table data loading />"]) {
    assert.deepEqual(legacyForms(line, "page.vibex"), [], line)
  }
})

test("the inventory puts imported legacy modules first and prints the guide's report", t => {
  const root = project(t, {
    "src/profile.vibe": 'import { Store } from "./store.vibe"\nimport { size } from "./size.vibe"\n\nexport effect function load(id: string): string!Error {\n  const store = try Store\n  return try store.get(id, size)\n}\n',
    "src/size.vibe": "export const size = 4\n",
    "src/store.vibe": 'import type { Profile } from "./profile.vibe"\n\nerror Missing { id: string }\n\nservice Store { get(id: string, size: number): Profile }\n'
  })
  // A type-only import back to profile.vibe makes a cycle, which must still list each module once.
  assert.equal(portingOrder(root).order.length, 2)
  writeFileSync(join(root, "src/store.vibe"), "\n\nerror Missing { id: string }\n\nservice Store { get(id: string, size: number): string }\n")
  const script = fileURLToPath(new URL("../../../../scripts/legacy-forms.mjs", import.meta.url))
  const result = spawnSync(process.execPath, [script, root], { encoding: "utf8" })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout.replaceAll("\\", "/"), published("### Migrate one module", "Port them in this order"))
})
