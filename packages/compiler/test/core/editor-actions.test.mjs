import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"
import { TextDocument } from "vscode-languageserver-textdocument"
import { createProtocolConnection, StreamMessageReader, StreamMessageWriter } from "vscode-languageserver/node"
import { EditorWorkspace } from "../../core/editor.mjs"
import { definePlugin, pluginKeywords } from "../../core/index.mjs"

// `event` becomes `class`, `gone` is deleted, and `SEAL` becomes a value the author never wrote.
const plugin = `export default {
  name: "events", forms: ["events.declaration"],
  keywords: {
    event: "Declare a **domain event**.",
    gone: "Erased before TypeScript runs.",
    "topic::note": "Declare a note.",
    whole: "Declare everything."
  },
  transform({ source }) {
    if (source.includes("REFUSE")) throw new Error("refused")
    const text = { event: "class", gone: "", "topic::note": "const", SEAL: "missingName" }
    if (source.startsWith("export default whole Paid")) return { edits: [{ start: 0, end: 25, text: "export default class Paid {}" }] }
    return { edits: [...source.matchAll(/^(?:export )?(event|topic::note)(?= \\w)|\\bgone\\b(?= const)|\\bSEAL\\b/gm)].map(match => {
      const word = match[1] ?? match[0], end = match.index + match[0].length
      return { start: end - word.length, end, text: text[word] }
    }) }
  }
}`

function open(t, files) {
  const root = mkdtempSync(join(tmpdir(), "vibe-actions-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const all = {
    "package.json": '{"type":"module"}',
    "tsconfig.json": '{"compilerOptions":{"strict":true,"module":"NodeNext","target":"ES2022","types":[]},"include":["*"]}',
    "vibe.config.json": '{"plugins":["./events.mjs"]}',
    "events.mjs": plugin,
    ...files
  }
  for (const [name, text] of Object.entries(all)) writeFileSync(join(root, name), text)
  const workspace = new EditorWorkspace([root])
  t.after(() => workspace.reload())
  let version = 0
  const edit = (name, text) => {
    const document = TextDocument.create(pathToFileURL(join(root, name)).href, "vibe", ++version, text)
    workspace.update(document)
    return document
  }
  return { root, workspace, edit, path: name => join(root, name) }
}
const at = (document, text, delta = 0) => {
  const offset = document.getText().indexOf(text)
  assert.notEqual(offset, -1, text)
  return document.positionAt(offset + delta)
}
const everything = document => ({ start: document.positionAt(0), end: document.positionAt(document.getText().length) })
const apply = (document, action) => TextDocument.applyEdits(document, action.edit.changes[document.uri])

test("TypeScript's import fix edits the authored source and leaves no error", async t => {
  const { workspace, edit, path } = open(t, { "shop.vibe": "export event Paid { id = 1 }\nexport const total = 2\n" })
  for (const newline of ["\n", "\r\n"]) {
    const source = ["/* 😀 */", "export event Sent { id = 2 }", "console.log(total)", ""].join(newline)
    const document = edit("use.vibe", source)
    const project = await workspace.project(path("use.vibe"))
    const [issue] = project.diagnostics(path("use.vibe")).filter(({ code }) => code === 2304)
    assert.equal(document.getText(issue.range), "total")
    const actions = project.codeActions(path("use.vibe"), issue.range, { diagnostics: [issue] })
    const add = actions.find(({ title }) => title.includes("import"))
    assert.equal(add.title, 'Add import from "./shop.vibe.js"')
    assert.equal(add.kind, "quickfix")
    assert.deepEqual(add.diagnostics, [issue])
    const fixed = apply(document, add)
    assert.equal(fixed.replace(/^import \{ total \} from "\.\/shop\.vibe\.js"(\r?\n)+/, ""), source)
    assert.ok(newline === "\n" ? !fixed.includes("\r") : !/[^\r]\n/.test(fixed), JSON.stringify(fixed))
    edit("use.vibe", fixed)
    assert.deepEqual(project.diagnostics(path("use.vibe")).filter(({ code }) => code === 2304), [])
  }
})

test("a fix follows the file's indentation and only covers the requested range", async t => {
  const { workspace, edit, path } = open(t, {})
  const source = "interface Shape {\n  area(): number\n}\nexport class Box implements Shape {\n}\nexport const wrong = nmae, name1 = 1\n"
  const document = edit("box.ts", source)
  const project = await workspace.project(path("box.ts"))
  const box = { start: at(document, "Box"), end: at(document, "Box", 3) }
  const [implement, ...others] = project.codeActions(path("box.ts"), box)
  assert.deepEqual(others, [])
  assert.match(apply(document, implement), /\n  area\(\): number \{\n    throw new Error/)
  const elsewhere = { start: at(document, "area"), end: at(document, "area", 4) }
  assert.deepEqual(project.codeActions(path("box.ts"), elsewhere), [])
  // A wrapped line is indented further than the unit.
  const wrapped = edit("box.ts", "export const list = [\n        1]\n" + source)
  const [again] = project.codeActions(path("box.ts"), { start: at(wrapped, "Box"), end: at(wrapped, "Box", 3) })
  assert.match(apply(wrapped, again), /\n  area\(\): number \{\n    throw new Error/)
})

test("an import goes above a file that starts with a plugin's keyword", async t => {
  const { workspace, edit, path } = open(t, { "shop.vibe": "export const total = 2\n" })
  const project = await workspace.project(path("use.vibe"))
  for (const source of ["event Sent { id = total }\n", "gone const sent = total\n"]) {
    const document = edit("use.vibe", source)
    const add = project.codeActions(path("use.vibe"), everything(document)).find(({ title }) => title.startsWith("Add import"))
    assert.ok(add, source)
    assert.equal(apply(document, add), 'import { total } from "./shop.vibe.js";\n\n' + source)
  }
})

test("a fix that would change text the plugin wrote is not offered", async t => {
  const { workspace, edit, path } = open(t, { "names.ts": "export const missingName = 1\n" })
  const project = await workspace.project(path("use.vibe"))
  // An import can sit above generated text, but a spelling fix would have to replace it.
  const generated = edit("use.vibe", "const missingNam = 1\nexport const a = SEAL + missingNam\n")
  const titles = project.codeActions(path("use.vibe"), everything(generated)).map(({ title }) => title)
  assert.ok(titles.includes('Add import from "./names.js"'), titles.join())
  assert.ok(!titles.some(title => title.includes("spelling")), titles.join())
  // The same mistake in authored text has the spelling fix.
  const authored = edit("use.vibe", "const missingNam = 1\nexport const a = missingNme + missingNam\n")
  const spelling = project.codeActions(path("use.vibe"), everything(authored)).find(({ title }) => title.includes("spelling"))
  assert.equal(apply(authored, spelling), "const missingNam = 1\nexport const a = missingNam + missingNam\n")
})

test("a plugin's keywords complete where a declaration can start and explain themselves on hover", async t => {
  const { workspace, edit, path } = open(t, {})
  const file = path("doc.vibe")
  const project = await workspace.project(file)
  const complete = (text, marker = text) => {
    const document = edit("doc.vibe", text)
    return { document, items: project.completions(file, at(document, marker, marker.length)) }
  }
  const forms = items => items.filter(({ detail }) => detail === "events").map(({ label }) => label)
  for (const text of ["ev", "export ev", "const a = 1\n  ev"]) {
    const { document, items } = complete(text)
    assert.deepEqual(forms(items), ["event"], text)
    const item = items.find(({ label }) => label === "event")
    assert.equal(document.getText(item.textEdit.range), "ev")
    assert.deepEqual(item.documentation, { kind: "markdown", value: "Declare a **domain event**." })
    assert.deepEqual(await workspace.resolveCompletion(item), item)
  }
  assert.deepEqual(forms(complete("").items), ["event", "gone", "topic::note", "whole"])
  for (const [text, marker] of [["const o = { event: 1 }\no.ev", "o.ev"], ['const s = "ev"', '"ev'], ["// ev"], ["xev"], ["let a: ev"]]) {
    assert.deepEqual(forms(complete(text, marker).items), [], text)
  }

  const text = 'export event Paid { id = 1 }\nconst event = "event Paid"\ngone const b = event\ntopic::note c = 1\n'
  const document = edit("doc.vibe", text)
  const hover = (marker, delta) => project.hover(file, at(document, marker, delta))
  for (const [marker, word, value] of [
    ["event Paid {", "event", "Declare a **domain event**."],
    ["gone const", "gone", "Erased before TypeScript runs."],
    ["topic::note", "topic::note", "Declare a note."]
  ]) {
    for (const delta of [0, 1, word.length - 1]) {
      const shown = hover(marker, delta)
      assert.deepEqual(shown?.contents, { kind: "markdown", value }, marker + " " + delta)
      assert.equal(document.getText(shown.range), word)
    }
  }
  // A plugin can replace the whole declaration, modifiers included.
  const whole = edit("doc.vibe", "export default whole Paid\nexport const b = 1, whole = 2\n")
  const shown = project.hover(file, at(whole, "whole Paid", 2))
  assert.deepEqual([shown.contents.value, whole.getText(shown.range)], ["Declare everything.", "whole"])
  assert.match(project.hover(file, at(whole, "whole = 2", 1)).contents[0].value, /const whole/)
  edit("doc.vibe", text)
  assert.match(hover('event = "', 1).contents[0].value, /const event/)
  assert.equal(hover('"event Paid"', 2), null)
})

test("keywords and fixes keep their place through two plugins, wide characters and CRLF", async t => {
  const { workspace, edit, path } = open(t, {
    "vibe.config.json": '{"plugins":["./events.mjs","./late.mjs"]}',
    "late.mjs": `export default {
      name: "late", forms: ["late.value"], keywords: { late: "Declare a late value.", lateral: "Unused." },
      transform: ({ source }) => ({ edits: [
        { start: source.indexOf("export"), end: source.indexOf("export"), text: "/* generated */ " },
        ...[...source.matchAll(/\\blate(?:Value)?(?= \\w)/g)].map(match => ({ start: match.index, end: match.index + match[0].length, text: "let /* " + match.index + " */" }))
      ] })
    }`,
    "shop.vibe": "export const total = 2\n"
  })
  const file = path("use.vibe"), project = await workspace.project(file)
  const source = '/* 😀 */ export const icon = "😀"\r\n/* 😀 */ late first = 1\r\nevent Sent { id = total }\r\nlateValue second = 2\r\n'
  const document = edit("use.vibe", source)
  for (const [marker, word, value] of [["late first", "late", "Declare a late value."], ["event Sent", "event", "Declare a **domain event**."]]) {
    const shown = project.hover(file, at(document, marker, 2))
    assert.deepEqual(shown?.contents, { kind: "markdown", value }, marker)
    assert.equal(document.getText(shown.range), word)
    assert.equal(document.offsetAt(shown.range.start), source.indexOf(marker))
  }
  // `lateValue` starts with a keyword but is another word.
  assert.equal(project.hover(file, at(document, "lateValue", 1)), null)
  const add = project.codeActions(file, everything(document)).find(({ title }) => title.startsWith("Add import"))
  const fixed = apply(document, add)
  assert.ok(fixed.endsWith(source), JSON.stringify(fixed))
  assert.match(fixed, /^import \{ total \} from "\.\/shop\.vibe\.js";?(\r\n)+/)
  const typing = edit("use.vibe", source + "/* 😀 */ la")
  const item = project.completions(file, typing.positionAt(typing.getText().length)).find(({ label }) => label === "late")
  assert.equal(typing.getText(item.textEdit.range), "la")
})

test("a fix that would break once the plugin runs again is not offered", async t => {
  const { workspace, edit, path } = open(t, {
    "events.mjs": `export default {
      name: "shapes", forms: ["shapes"],
      transform: ({ source, fileName }) => ({ edits: fileName.endsWith(".vibe")
        ? [...source.matchAll(/^shape (\\w+)|\\bSEAL\\b/gm)].map(match => ({
            start: match.index, end: match.index + match[0].length,
            text: match[1] ? "type __shape_" + match.index + " = {}; type " + match[1] + " = __shape_" + match.index : "missingName"
          }))
        : [] })
    }`,
    "globals.ts": "declare const SEAL: number\n",
    "names.ts": "export const total = 1\n"
  })
  const file = path("use.vibe"), project = await workspace.project(file)
  const titles = text => project.codeActions(file, everything(edit("use.vibe", text))).map(({ title }) => title)
  // The longer name moves the shape, so the plugin gives it another number.
  const source = "let a: __shap_17\nshape Clock\n"
  assert.equal(source.indexOf("shape Clock"), 17)
  assert.deepEqual(titles(source).filter(title => title.includes("__shape_17")), [])
  // An import moves it too, but prints no generated name.
  assert.ok(titles("export const b = total\nshape Clock\n").some(title => title.startsWith("Add import")))
  // The plugin rewrites this name wherever it appears, even in a file it has not changed yet.
  assert.deepEqual(titles("export const a = SEAl\n").filter(title => title.includes("SEAL")), [])
})

test("no fix is offered while a plugin cannot read the file", async t => {
  const { workspace, edit, path } = open(t, { "shop.vibe": "export const total = 2\n" })
  const project = await workspace.project(path("use.vibe"))
  const broken = edit("use.vibe", "console.log(total) // REFUSE\n")
  // The server reports this error and answers the request with no fixes.
  assert.throws(() => project.codeActions(path("use.vibe"), everything(broken)), /refused/)
  const repaired = edit("use.vibe", "console.log(total)\n")
  assert.ok(project.codeActions(path("use.vibe"), everything(repaired)).length)
})

test("a plugin's keywords must map words to text", () => {
  const base = { name: "check", forms: ["check.event"], transform: () => ({ edits: [] }) }
  assert.equal(definePlugin({ ...base, keywords: { event: "An event." } }).keywords.event, "An event.")
  for (const keywords of [null, "text", ["event"], { event: 1 }, { "": "Empty." }, { "two words": "Text." }]) {
    assert.throws(() => definePlugin({ ...base, keywords }), /check: keywords must map/)
  }
})

test("Project Vocabulary's configured words complete and explain themselves", async t => {
  const { workspace, edit, path } = open(t, {
    "vibe.config.json": '{"plugins":[{"package":"./dialect.mjs","options":{"topic::event":"type","topic::decision":"function"}}]}',
    "dialect.mjs": readFileSync(new URL("../../../../site/src/components/play/dialect.mjs", import.meta.url), "utf8")
  })
  const file = path("use.vibe"), project = await workspace.project(file)
  const document = edit("use.vibe", 'export topic::event Change = "Created"\ntop')
  assert.equal(project.hover(file, at(document, "topic::event", 7)).contents.value, "Compiles to `type`.")
  const { textEdit } = project.completions(file, at(document, "\ntop", 4)).find(({ label }) => label === "topic::event")
  assert.equal(document.getText(textEdit.range), "top")
  assert.throws(() => pluginKeywords({ plugin: { name: "words", keywords: () => ({ a: 1 }) } }), /words: keywords must map/)

  // A name that cannot be a keyword costs the project its keywords, not its editor.
  writeFileSync(path("vibe.config.json"), '{"plugins":[{"package":"./dialect.mjs","options":{"topic::event":"type","note to self":"type"}}]}')
  workspace.reload()
  const reloaded = await workspace.project(file)
  const notes = reloaded.diagnostics(file).filter(({ source }) => source === "vibelang")
  assert.deepEqual(notes.map(({ message, severity }) => [message, severity]), [["project-vocabulary: keywords must map each keyword to Markdown text", 2]])
  assert.match(reloaded.hover(file, at(document, "Change", 1)).contents[0].value, /type Change/)
})

test("code actions work over stdio for clients that accept them", { timeout: 30000 }, async t => {
  const { root, path } = open(t, { "shop.vibe": "export const total = 2\n" })
  const source = "export event Sent { id = 2 }\nconsole.log(total)\n"
  const document = TextDocument.create(pathToFileURL(path("use.vibe")).href, "vibe", 1, source)
  const bin = fileURLToPath(new URL("../../bin/vibelang", import.meta.url))
  for (const literals of [true, false]) {
    const child = spawn(process.execPath, [bin, "--lsp", "--stdio"], { cwd: root, stdio: ["pipe", "pipe", "pipe"] })
    const exit = once(child, "exit")
    const rpc = createProtocolConnection(new StreamMessageReader(child.stdout), new StreamMessageWriter(child.stdin))
    t.after(() => { rpc.dispose(); if (child.exitCode === null) child.kill() })
    const published = new Promise(done => rpc.onNotification("textDocument/publishDiagnostics", done))
    rpc.listen()
    const codeAction = literals ? { codeActionLiteralSupport: { codeActionKind: { valueSet: ["quickfix"] } } } : undefined
    const { capabilities } = await rpc.sendRequest("initialize", {
      processId: process.pid, rootUri: pathToFileURL(root).href, capabilities: { textDocument: {
        codeAction,
        ...(literals && { hover: { contentFormat: ["markdown"] }, completion: { completionItem: { documentationFormat: ["markdown"] } } })
      } }
    })
    assert.deepEqual(capabilities.codeActionProvider, literals ? { codeActionKinds: ["quickfix"] } : undefined)
    await rpc.sendNotification("initialized", {})
    await rpc.sendNotification("textDocument/didOpen", {
      textDocument: { uri: document.uri, languageId: "vibe", version: 1, text: source }
    })
    const kind = literals ? "markdown" : "plaintext", value = "Declare a **domain event**."
    const hover = await rpc.sendRequest("textDocument/hover", { textDocument: { uri: document.uri }, position: at(document, "event", 1) })
    assert.deepEqual(hover.contents, { kind, value })
    const items = await rpc.sendRequest("textDocument/completion", { textDocument: { uri: document.uri }, position: at(document, "console") })
    assert.deepEqual(items.find(({ label }) => label === "event").documentation, { kind, value })
    if (literals) {
      const issue = (await published).diagnostics.find(({ code }) => code === 2304)
      const request = only => rpc.sendRequest("textDocument/codeAction", {
        textDocument: { uri: document.uri }, range: issue.range, context: { diagnostics: [issue], only }
      })
      const add = (await request()).find(({ title }) => title.startsWith("Add import"))
      assert.match(apply(document, add), /^import \{ total \} from "\.\/shop\.vibe\.js"\n/)
      assert.deepEqual(add.diagnostics, [issue])
      assert.ok((await request(["quickfix"])).length)
      assert.deepEqual(await request(["refactor"]), [])
    }
    await rpc.sendRequest("shutdown")
    await rpc.sendNotification("exit")
    assert.equal((await exit)[0], 0)
  }
})
