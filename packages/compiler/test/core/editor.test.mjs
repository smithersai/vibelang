import test from "node:test"
import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { once } from "node:events"
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { TextDocument } from "vscode-languageserver-textdocument"
import { createProtocolConnection, DocumentHighlightKind, FileChangeType, StreamMessageReader, StreamMessageWriter, SymbolKind } from "vscode-languageserver/node"
import { EditorWorkspace } from "../../core/editor.mjs"
import { checkProjectTrace } from "./project-oracle.mjs"

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "vibe-editor-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}
function doc(path, text, version = 1) {
  return TextDocument.create(pathToFileURL(path).href, "typescript", version, text)
}
function pos(document, match, delta = 0) {
  const offset = document.getText().indexOf(match)
  assert.notEqual(offset, -1, match)
  return document.positionAt(offset + delta)
}
function spelling(doc, range) {
  return doc.getText(range)
}

test("plain TypeScript completion, hover and unsaved diagnostics in an inferred project", async (t) => {
  const root = fixture(t)
  const file = join(root, "example.ts")
  const workspace = new EditorWorkspace([root])
  const source = doc(file, 'const sample = {greeting: "hello"}; sample.gr')
  workspace.update(source)
  const project = await workspace.project(file)
  t.after(() => workspace.reload())
  assert.ok(project.completions(file, pos(source, "sample.gr", 9)).some((item) => item.label === "greeting"))
  assert.match(project.hover(file, pos(source, "sample", 1)).contents[0].value, /greeting/)
  assert.ok(project.diagnostics(file).some((issue) => issue.code === 2339))
  const fixed = doc(file, source.getText() + "eeting", 2)
  workspace.update(fixed)
  assert.deepEqual(project.diagnostics(file), [])
})

const plugin = `export default {
  name: "fixture", forms: ["ATTR", "SYNTH"],
  transform({source, compilerOptions, configFileName}) {
    if (!compilerOptions.strict || !configFileName.endsWith("tsconfig.json")) throw Error("Missing compiler configuration");
    return {edits: [...source.matchAll(/ATTR|SYNTH/g)].map(m => ({
      start: m.index, end: m.index + m[0].length,
      text: m[0] === "ATTR" ? "/* injected\\nsource */" : "value"
    }))};
  },
  checkProject({sources}) {
    if (![...sources.values()].some(text => text.includes("FLAG"))) return [];
    return [...sources].filter(([name]) => name.endsWith(".vibe")).map(([fileName, text]) => ({
      fileName, start: text.indexOf("value"), length: 5, message: "dependency changed", code: 52525
    }));
  }
}`
function config(root, configured) {
  const tsconfig = { compilerOptions: { strict: true, target: "ES2022", module: "NodeNext" }, include: ["**/*"] }
  writeFileSync(join(root, "tsconfig.json"), JSON.stringify(tsconfig))
  if (configured) {
    writeFileSync(join(root, "syntax.mjs"), plugin)
    writeFileSync(join(root, "vibe.config.json"), JSON.stringify({ plugins: ["./syntax.mjs"] }))
  }
}

test("unopened imports refresh without client file-watch notifications", async (t) => {
  const root = fixture(t)
  config(root, true)
  const provider = join(root, "provider.vibe")
  const consumer = join(root, "consumer.ts")
  writeFileSync(provider, "ATTR export const value = 1")
  const workspace = new EditorWorkspace([root])
  t.after(() => workspace.reload())
  workspace.update(doc(consumer, 'import { value } from "./provider.vibe.js"; const n: number = value'))
  const project = await workspace.project(consumer)
  assert.deepEqual(project.diagnostics(consumer), [])

  writeFileSync(provider, 'ATTR export const value = "changed"')
  // Ensure distinct script versions even on filesystems with coarse timestamps.
  const later = new Date(Date.now() + 2000)
  utimesSync(provider, later, later)
  assert.ok(project.diagnostics(consumer).some((issue) => issue.code === 2322))
  workspace.update(doc(provider, "ATTR export const value = 2"))
  assert.deepEqual(project.diagnostics(consumer), [])
  workspace.close(provider)
  assert.ok(project.diagnostics(consumer).some((issue) => issue.code === 2322))
})

test("repeated unwatched import edits respect open buffers and reveal the latest disk value on close", async (t) => {
  const root = fixture(t)
  config(root, true)
  const provider = join(root, "provider.vibe")
  const consumer = join(root, "consumer.ts")
  const workspace = new EditorWorkspace([root])
  t.after(() => workspace.reload())
  const text = (invalid) => "ATTR export const value = " + (invalid ? '"bad"' : "42")
  writeFileSync(provider, text(false))
  workspace.update(doc(consumer, 'import { value } from "./provider.vibe.js"; const n: number = value'))
  const project = await workspace.project(consumer)
  assert.deepEqual(project.diagnostics(consumer), [])

  // fded65ea9. State = disk type (number or string) × buffer (closed, number, string).
  let open = false
  let version = 0
  const start = Date.now()
  function visit(state) {
    const disk = state % 2 === 1
    const buffer = state < 2 ? undefined : state >= 4
    writeFileSync(provider, text(disk))
    const later = new Date(start + ++version * 2000)
    utimesSync(provider, later, later)
    if (buffer !== undefined) workspace.update(doc(provider, text(buffer), version))
    else if (open) workspace.close(provider)
    open = buffer !== undefined
    const codes = project.diagnostics(consumer).map((issue) => issue.code)
    assert.deepEqual(codes, (buffer ?? disk) ? [2322] : [], "edit " + version + ", state " + state)
  }

  for (let from = 0; from < 6; from++) {
    for (let to = 0; to < 6; to++) {
      visit(from)
      visit(to)
    }
  }
  let seed = 0xfded65ea
  for (let i = 0; i < 64; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    visit((seed >>> 16) % 6)
  }
})

test("configured navigation, diagnostics and rename map across edits and authored paths", async (t) => {
  const root = fixture(t)
  config(root, true)
  const provider = join(root, "provider.vibe"),
    consumer = join(root, "consumer.ts")
  const source = doc(provider, '/* 😀 */ATTR export const value = { greeting: "hello" };\r\nvalue.oops')
  const usage = doc(consumer, 'import * as m from "./provider.vibe.js";\nm.value.greeting;')
  writeFileSync(provider, source.getText())
  writeFileSync(consumer, usage.getText())
  const workspace = new EditorWorkspace([root])
  t.after(() => workspace.reload())
  workspace.update(source)
  workspace.update(usage)
  const project = await workspace.project(provider)
  assert.equal(await workspace.project(consumer), project)
  assert.ok(project.completions(consumer, pos(usage, ".greeting", 1)).some((item) => item.label === "greeting"))
  const error = project.diagnostics(provider).find((item) => item.code === 2339)
  assert.equal(spelling(source, error.range), "oops")
  const [target] = project.definitions(consumer, pos(usage, "value", 1))
  assert.equal(target.uri, source.uri)
  assert.equal(spelling(source, target.range), "value")
  assert.equal(spelling(source, project.prepareRename(provider, pos(source, "value", 1))), "value")
  const renamed = project.rename(provider, pos(source, "value", 1), "entry")
  for (const [document, count] of [
    [source, 2],
    [usage, 1]
  ]) {
    const changes = renamed.changes[document.uri]
    assert.equal(changes.length, count)
    assert.ok(changes.every((edit) => spelling(document, edit.range) === "value" && edit.newText === "entry"))
  }
  assert.equal(project.rename(provider, pos(source, "ATTR", 1), "changed"), null)
  const changed = doc(consumer, usage.getText() + "\n// FLAG", 2)
  workspace.update(changed)
  const [issue] = project.diagnostics(provider).filter((issue) => issue.code === 52525)
  assert.equal(issue.source, "vibelang")
  assert.equal(spelling(source, issue.range), "value")
  workspace.update(doc(provider, source.getText() + "\nSYNTH;", 2))
  assert.equal(project.rename(provider, pos(source, "value", 1), "entry"), null)
})

test("adjacent deletions and insertions preserve UTF-16 rename boundaries at both ends of a token", async (t) => {
  const root = fixture(t)
  config(root, true)
  writeFileSync(
    join(root, "syntax.mjs"),
    `export default {
    name: "boundary", forms: ["<", ">"],
    transform({source}) {
      const start = source.indexOf("<");
      const end = source.indexOf(">");
      return {edits: [
        {start, end: start + 1, text: ""},
        {start: end, end: end + 1, text: ""},
        {start: end + 1, end: end + 1, text: " /* generated */ "}
      ]};
    }
  }`
  )
  const path = join(root, "boundaries.vibe")
  const buffer = doc(path, "/* 😀 */ const <value> = 1; value")
  const workspace = new EditorWorkspace([root])
  t.after(() => workspace.reload())
  workspace.update(buffer)
  const project = await workspace.project(path)
  const edits = project.rename(path, pos(buffer, "<value>", 1), "renamed").changes[buffer.uri]
  assert.equal(edits.length, 2)
  assert.deepEqual(
    edits.map((edit) => spelling(buffer, edit.range)),
    ["value", "value"]
  )
  assert.equal(TextDocument.applyEdits(buffer, edits), "/* 😀 */ const <renamed> = 1; renamed")
})

test("multiple workspace roots isolate plugin settings and include unsaved files", async (t) => {
  const root = fixture(t),
    a = join(root, "with-plugin"),
    b = join(root, "plain")
  for (const path of [a, b]) mkdirSync(path)
  config(a, true)
  config(b, false)
  const workspace = new EditorWorkspace([a, b])
  t.after(() => workspace.reload())
  for (const path of [a, b]) {
    const file = join(path, "new.vibe")
    const buffer = doc(file, "ATTR\nexport const value = 1")
    workspace.update(buffer)
    const project = await workspace.project(file)
    const issues = project.diagnostics(file)
    assert.equal(
      issues.some((issue) => spelling(buffer, issue.range) === "ATTR"),
      path === b,
      JSON.stringify(issues)
    )
  }
})

test(
  "the compiler CLI speaks LSP over stdio and publishes authored diagnostics",
  { timeout: 15000 },
  async (t) => {
    const root = fixture(t)
    config(root, true)
    const bin = fileURLToPath(new URL("../../bin/vibelang", import.meta.url))
    const child = spawn(process.execPath, [bin, "--lsp", "--stdio"], {
      cwd: root,
      stdio: ["pipe", "pipe", "pipe"]
    })
    const exit = once(child, "exit")
    const rpc = createProtocolConnection(
      new StreamMessageReader(child.stdout),
      new StreamMessageWriter(child.stdin)
    )
    t.after(() => {
      rpc.dispose()
      if (child.exitCode === null) child.kill()
    })
    let receive
    const diagnostics = new Promise((resolve) => {
      receive = resolve
    })
    rpc.onNotification("textDocument/publishDiagnostics", receive)
    rpc.listen()
    const result = await rpc.sendRequest("initialize", {
      processId: process.pid,
      rootUri: pathToFileURL(root).href,
      capabilities: {}
    })
    assert.equal(result.capabilities.renameProvider.prepareProvider, true)
    await rpc.sendNotification("initialized", {})
    const file = join(root, "new.vibe")
    const buffer = doc(file, "ATTR export const value = { greet: 1 }; value.gret")
    await rpc.sendNotification("textDocument/didOpen", {
      textDocument: { uri: buffer.uri, languageId: "typescript", version: 1, text: buffer.getText() }
    })
    const items = await rpc.sendRequest("textDocument/completion", {
      textDocument: { uri: buffer.uri },
      position: pos(buffer, ".gret", 3)
    })
    assert.ok(items.some((item) => item.label === "greet"))
    const publication = await diagnostics
    assert.equal(publication.uri, buffer.uri)
    assert.equal(spelling(buffer, publication.diagnostics[0].range), "gret")
    await rpc.sendRequest("shutdown")
    await rpc.sendNotification("exit")
    assert.equal((await exit)[0], 0)
  }
)

test("workspace reload refreshes local plugin entry points and their imports", async (t) => {
  const root = fixture(t)
  const file = join(root, "index.ts")
  const workspace = new EditorWorkspace([root])
  t.after(() => workspace.reload())
  writeFileSync(join(root, "tsconfig.json"), '{"compilerOptions":{"skipLibCheck":true}}')
  writeFileSync(join(root, "vibe.config.json"), '{"plugins":["./plugin.mjs"]}')
  const entry = join(root, "plugin.mjs")
  const helper = join(root, "helper.mjs")
  writeFileSync(file, "export const n = 42")
  writeFileSync(helper, 'export const message = "first"')
  const plugin = prefix => `import {message} from "./helper.mjs"
    export default { name:"test",forms:[], transform() {
      return { edits:[], diagnostics:[{start:0,length:1,message:${JSON.stringify(prefix)} + message}] }
    }}`
  writeFileSync(entry, plugin("original "))
  async function check(expected) {
    const project = await workspace.project(file)
    assert.ok(project.diagnostics(file).some(issue => issue.message.includes(expected)), expected)
  }
  await check("original first")
  writeFileSync(helper, 'export const message = "updated"')
  workspace.reload()
  await check("original updated")
  writeFileSync(entry, plugin("changed "))
  workspace.reload()
  await check("changed updated")
})

test("workspace recovers automatically after an invalid language config without manual reload", async (t) => {
  const root = fixture(t)
  config(root, true)
  const file = join(root, "app.vibe")
  writeFileSync(file, "ATTR export const value = 42")
  const workspace = new EditorWorkspace([root])
  t.after(() => workspace.reload())
  writeFileSync(join(root, "vibe.config.json"), '{"plugins":')
  await assert.rejects(workspace.project(file))
  // Fixing the config must succeed on the next project() request without calling reload().
  writeFileSync(join(root, "vibe.config.json"), JSON.stringify({ plugins: ["./syntax.mjs"] }))
  const project = await workspace.project(file)
  assert.deepEqual(project.diagnostics(file), [])
})

test("handleWatchedFiles keeps the language service warm on ordinary file edits and reloads on config or plugin edits", async (t) => {
  const root = fixture(t)
  config(root, true)
  const file = join(root, "app.vibe")
  writeFileSync(file, "ATTR export const value = 1")
  const workspace = new EditorWorkspace([root])
  t.after(() => workspace.reload())
  const before = await workspace.project(file)

  // Ordinary source modification must NOT dispose/recreate the project.
  assert.equal(
    workspace.handleWatchedFiles([{ uri: pathToFileURL(file).href, type: FileChangeType.Changed }]),
    false
  )
  assert.equal(await workspace.project(file), before)

  // Plugin modification MUST reload.
  assert.equal(
    workspace.handleWatchedFiles([{ uri: pathToFileURL(join(root, "syntax.mjs")).href, type: FileChangeType.Changed }]),
    true
  )
  const afterPlugin = await workspace.project(file)
  assert.notEqual(afterPlugin, before)

  // Config modification MUST reload.
  assert.equal(
    workspace.handleWatchedFiles([{ uri: pathToFileURL(join(root, "tsconfig.json")).href, type: FileChangeType.Changed }]),
    true
  )
  const afterConfig = await workspace.project(file)
  assert.notEqual(afterConfig, afterPlugin)

  // File creation MUST reload to refresh wildcard membership.
  assert.equal(
    workspace.handleWatchedFiles([{ uri: pathToFileURL(join(root, "added.vibe")).href, type: FileChangeType.Created }]),
    true
  )
})

test("references, typeDefinitions, and signatureHelp map accurately across plugin edits and stdio LSP", { timeout: 15000 }, async (t) => {
  const root = fixture(t)
  config(root, true)
  const provider = join(root, "provider.vibe")
  const consumer = join(root, "consumer.ts")
  const providerDoc = doc(
    provider,
    'ATTR export interface User { name: string }\n/** Build greeting */\nexport function greet(user: User, times: number): string { return user.name.repeat(times) }\nexport const alice: User = { name: "Ada" }\n'
  )
  const consumerDoc = doc(
    consumer,
    'import { greet, alice } from "./provider.vibe.js"\nconst msg = greet(alice, 2)\n'
  )
  writeFileSync(provider, providerDoc.getText())
  writeFileSync(consumer, consumerDoc.getText())

  const workspace = new EditorWorkspace([root])
  t.after(() => workspace.reload())
  workspace.update(providerDoc)
  workspace.update(consumerDoc)
  const project = await workspace.project(provider)

  const refsWithDecl = project.references(provider, pos(providerDoc, "alice", 1), true)
  assert.equal(refsWithDecl.length, 3)
  assert.ok(refsWithDecl.some((r) => r.uri === providerDoc.uri && spelling(providerDoc, r.range) === "alice"))
  assert.ok(refsWithDecl.some((r) => r.uri === consumerDoc.uri && spelling(consumerDoc, r.range) === "alice"))

  const refsNoDecl = project.references(provider, pos(providerDoc, "alice", 1), false)
  assert.equal(refsNoDecl.length, 2)

  const [typeDef] = project.typeDefinitions(consumer, pos(consumerDoc, "alice, 2", 1))
  assert.equal(typeDef.uri, providerDoc.uri)
  assert.equal(spelling(providerDoc, typeDef.range), "User")

  const sig = project.signatureHelp(consumer, pos(consumerDoc, "alice, 2", 7))
  assert.ok(sig)
  assert.equal(sig.activeParameter, 1)
  assert.match(sig.signatures[0].label, /greet\(user: User, times: number\): string/)
  assert.equal(sig.signatures[0].documentation, "Build greeting")

  // Also verify over real stdio JSON-RPC LSP.
  const bin = fileURLToPath(new URL("../../bin/vibelang", import.meta.url))
  const child = spawn(process.execPath, [bin, "--lsp", "--stdio"], { cwd: root, stdio: ["pipe", "pipe", "pipe"] })
  const exit = once(child, "exit")
  const rpc = createProtocolConnection(new StreamMessageReader(child.stdout), new StreamMessageWriter(child.stdin))
  t.after(() => {
    rpc.dispose()
    if (child.exitCode === null) child.kill()
  })
  rpc.listen()
  const init = await rpc.sendRequest("initialize", {
    processId: process.pid,
    rootUri: pathToFileURL(root).href,
    capabilities: {}
  })
  assert.equal(init.capabilities.referencesProvider, true)
  assert.equal(init.capabilities.typeDefinitionProvider, true)
  assert.deepEqual(init.capabilities.signatureHelpProvider, { triggerCharacters: ["(", ","] })
  await rpc.sendNotification("initialized", {})
  await rpc.sendNotification("textDocument/didOpen", {
    textDocument: { uri: consumerDoc.uri, languageId: "typescript", version: 1, text: consumerDoc.getText() }
  })
  const lspRefs = await rpc.sendRequest("textDocument/references", {
    textDocument: { uri: consumerDoc.uri },
    position: pos(consumerDoc, "alice, 2", 1),
    context: { includeDeclaration: true }
  })
  assert.ok(lspRefs.some((r) => r.uri === providerDoc.uri && spelling(providerDoc, r.range) === "alice"))
  const lspTypeDefs = await rpc.sendRequest("textDocument/typeDefinition", {
    textDocument: { uri: consumerDoc.uri },
    position: pos(consumerDoc, "alice, 2", 1)
  })
  assert.equal(lspTypeDefs[0].uri, providerDoc.uri)
  assert.equal(spelling(providerDoc, lspTypeDefs[0].range), "User")
  const lspSig = await rpc.sendRequest("textDocument/signatureHelp", {
    textDocument: { uri: consumerDoc.uri },
    position: pos(consumerDoc, "alice, 2", 7)
  })
  assert.equal(lspSig.activeParameter, 1)
  assert.match(lspSig.signatures[0].label, /greet\(user: User, times: number\): string/)
  await rpc.sendRequest("shutdown")
  await rpc.sendNotification("exit")
  assert.equal((await exit)[0], 0)
})

test("documentSymbols, documentHighlights, implementations, completionResolve, hover JSDoc tags, and serverInfo work over LSP", { timeout: 15000 }, async (t) => {
  const root = fixture(t)
  config(root, true)
  const ownVersion = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")).version
  const provider = join(root, "provider.vibe")
  const impl = join(root, "impl.ts")
  const providerDoc = doc(
    provider,
    [
      "ATTR export interface Greeter {",
      "  /** Greet a user",
      "   * @param who Target name",
      "   * @returns Greeting text",
      "   */",
      "  greet(who: string): string",
      "}",
      "export let counter = 0",
      "counter = counter + 1",
      ""
    ].join("\n")
  )
  const implDoc = doc(
    impl,
    [
      'import type { Greeter } from "./provider.vibe.js"',
      "export class PoliteGreeter implements Greeter {",
      "  greet(who: string): string { return `Hello, ${who}` }",
      "}",
      "declare const g: Greeter",
      "g.gr",
      ""
    ].join("\n")
  )
  writeFileSync(provider, providerDoc.getText())
  writeFileSync(impl, implDoc.getText())

  const workspace = new EditorWorkspace([root])
  t.after(() => workspace.reload())
  workspace.update(providerDoc)
  workspace.update(implDoc)
  const project = await workspace.project(provider)

  // Document symbols mapped back to authored lines past ATTR's multi-line edit.
  const symbols = project.documentSymbols(provider)
  const greeterSym = symbols.find((s) => s.name === "Greeter")
  assert.ok(greeterSym, JSON.stringify(symbols))
  assert.equal(greeterSym.kind, SymbolKind.Interface)
  assert.equal(spelling(providerDoc, greeterSym.selectionRange), "Greeter")
  assert.ok(greeterSym.children?.some((c) => c.name === "greet" && spelling(providerDoc, c.selectionRange) === "greet"))
  assert.ok(symbols.some((s) => s.name === "counter"))

  // Document highlights distinguish Write vs Read occurrences in authored .vibe coordinates.
  const highlights = project.documentHighlights(provider, pos(providerDoc, "counter = 0", 1))
  assert.equal(highlights.length, 3)
  assert.ok(highlights.every((h) => spelling(providerDoc, h.range) === "counter"))
  assert.ok(highlights.some((h) => h.kind === DocumentHighlightKind.Write))
  assert.ok(highlights.some((h) => h.kind === DocumentHighlightKind.Read))

  // Go to implementation jumps from interface method in .vibe to concrete class method in .ts.
  const impls = project.implementations(provider, pos(providerDoc, "greet(who", 1))
  assert.ok(impls.some((loc) => loc.uri === implDoc.uri && spelling(implDoc, loc.range) === "greet"))

  // Hover includes JSDoc tags (@param, @returns).
  const hover = project.hover(provider, pos(providerDoc, "greet(who", 1))
  assert.ok(hover)
  assert.match(hover.contents[1], /@param who Target name/)
  assert.match(hover.contents[1], /@returns Greeting text/)

  // Completion resolve supplies type detail and JSDoc tags.
  const items = project.completions(impl, pos(implDoc, "g.gr", 4))
  const greetItem = items.find((i) => i.label === "greet")
  assert.ok(greetItem)
  const resolved = await workspace.resolveCompletion(greetItem)
  assert.match(resolved.detail ?? "", /greet\(who: string\): string/)
  assert.match(resolved.documentation ?? "", /@param who Target name/)

  // Verify serverInfo and all new LSP methods over real stdio JSON-RPC.
  const bin = fileURLToPath(new URL("../../bin/vibelang", import.meta.url))
  const child = spawn(process.execPath, [bin, "--lsp", "--stdio"], { cwd: root, stdio: ["pipe", "pipe", "pipe"] })
  const exit = once(child, "exit")
  const rpc = createProtocolConnection(new StreamMessageReader(child.stdout), new StreamMessageWriter(child.stdin))
  t.after(() => {
    rpc.dispose()
    if (child.exitCode === null) child.kill()
  })
  rpc.listen()
  const init = await rpc.sendRequest("initialize", {
    processId: process.pid,
    rootUri: pathToFileURL(root).href,
    capabilities: {}
  })
  assert.deepEqual(init.serverInfo, { name: "vibelang", version: ownVersion })
  assert.equal(init.capabilities.documentSymbolProvider, true)
  assert.equal(init.capabilities.documentHighlightProvider, true)
  assert.equal(init.capabilities.implementationProvider, true)
  assert.equal(init.capabilities.completionProvider.resolveProvider, true)
  await rpc.sendNotification("initialized", {})
  await rpc.sendNotification("textDocument/didOpen", {
    textDocument: { uri: providerDoc.uri, languageId: "typescript", version: 1, text: providerDoc.getText() }
  })
  await rpc.sendNotification("textDocument/didOpen", {
    textDocument: { uri: implDoc.uri, languageId: "typescript", version: 1, text: implDoc.getText() }
  })
  const lspSymbols = await rpc.sendRequest("textDocument/documentSymbol", {
    textDocument: { uri: providerDoc.uri }
  })
  assert.ok(lspSymbols.some((s) => s.name === "Greeter"))
  const lspHighlights = await rpc.sendRequest("textDocument/documentHighlight", {
    textDocument: { uri: providerDoc.uri },
    position: pos(providerDoc, "counter = 0", 1)
  })
  assert.equal(lspHighlights.length, 3)
  const lspImpls = await rpc.sendRequest("textDocument/implementation", {
    textDocument: { uri: providerDoc.uri },
    position: pos(providerDoc, "greet(who", 1)
  })
  assert.ok(lspImpls.some((loc) => loc.uri === implDoc.uri))
  const lspCompletions = await rpc.sendRequest("textDocument/completion", {
    textDocument: { uri: implDoc.uri },
    position: pos(implDoc, "g.gr", 4)
  })
  const lspResolved = await rpc.sendRequest(
    "completionItem/resolve",
    lspCompletions.find((i) => i.label === "greet")
  )
  assert.match(lspResolved.detail ?? "", /greet\(who: string\): string/)
  await rpc.sendRequest("shutdown")
  await rpc.sendNotification("exit")
  assert.equal((await exit)[0], 0)
})

test("a caret beside inserted text keeps completions, hover and rename on the word being typed", async (t) => {
  const root = fixture(t)
  config(root, false)
  // Lower "pipe expression" to "id(expression)". The closing parenthesis is an
  // insertion at the exact offset where the author is typing.
  writeFileSync(join(root, "wrap.mjs"), `export default {name: "wrap", forms: ["pipe"], transform({source}) {
    return {edits: [...source.matchAll(/pipe ([^\\r\\n]*)/g)].flatMap((m) => [
      {start: m.index, end: m.index + 5, text: "id("},
      {start: m.index + m[0].length, end: m.index + m[0].length, text: ")"}
    ])}
  }}`)
  writeFileSync(join(root, "vibe.config.json"), '{"plugins":["./wrap.mjs"]}')
  const workspace = new EditorWorkspace([root])
  t.after(() => workspace.reload())
  const file = join(root, "main.vibe")
  const open = async (expression) => {
    const source = doc(file, `const id = <T,>(x: T) => x\nconst obj = {greeting: "hi"}\nconst r = pipe ${expression}\n`)
    workspace.update(source)
    return { source, project: await workspace.project(file) }
  }
  for (const expression of ["obj.", "obj.gre"]) {
    const { source, project } = await open(expression)
    const labels = project.completions(file, pos(source, "pipe " + expression, 5 + expression.length)).map((item) => item.label)
    assert.deepEqual(labels, ["greeting"], expression)
  }
  const { source, project } = await open("obj")
  for (const delta of [5, 8]) {
    const caret = pos(source, "pipe obj", delta)
    assert.match(project.hover(file, caret)?.contents[0].value ?? "", /const obj/, "caret at " + delta)
    assert.equal(spelling(source, project.definitions(file, caret)[0].range), "obj")
    const edits = Object.values(project.rename(file, caret, "item").changes).flat()
    assert.deepEqual(edits.map((edit) => spelling(source, edit.range)), ["obj", "obj"])
  }

  // A closing parenthesis inserted before a line ending has two generated
  // offsets. The caret on the authored word must stay to its left.
  let seed = 0x46e130a1
  for (let i = 0; i < 24; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    const prefix = "/*" + "😀".repeat(seed % 9) + "界".repeat((seed >>> 8) % 7) + "*/" + " ".repeat((seed >>> 16) % 13)
    const line = prefix + "const r = pipe obj"
    const lines = ["const id = <T,>(x: T) => x", "const obj = 1", line, ""]
    const input = doc(file, lines.join(i % 2 ? "\r\n" : "\n"), i + 2)
    workspace.update(input)
    const editor = await workspace.project(file)
    const caret = { line: 2, character: line.length }
    const generated = editor.service.getProgram().getSourceFile(editor.virtual(file))
    assert.equal(generated.text, input.getText().replace("pipe obj", "id(obj)"))
    const start = { line: 2, character: line.length - 3 }
    assert.equal(editor.position(file, start).offset, generated.text.lastIndexOf("obj"))
    assert.equal(editor.position(file, caret).offset, generated.text.lastIndexOf(")"), "trial " + i)
    assert.match(editor.hover(file, caret)?.contents[0].value ?? "", /const obj/, "trial " + i)
    const edits = editor.rename(file, caret, "item").changes[input.uri]
    assert.equal(edits.length, 2)
    assert.deepEqual(edits.find((edit) => edit.range.start.line === 2), { range: { start, end: caret }, newText: "item" })
    assert.deepEqual(edits.find((edit) => edit.range.start.line === 1), {
      range: { start: { line: 1, character: 6 }, end: { line: 1, character: 9 } },
      newText: "item"
    })
  }
})

test("files in a solution-style workspace use the referenced project that includes them", async (t) => {
  const root = fixture(t)
  mkdirSync(join(root, "src"))
  mkdirSync(join(root, "tools"))
  const write = (name, value) => writeFileSync(join(root, name), typeof value === "string" ? value : JSON.stringify(value))
  const compilerOptions = { composite: true, strict: true, module: "ESNext", moduleResolution: "bundler", target: "ES2022", types: [] }
  write("tsconfig.json", { files: [], references: [{ path: "./tsconfig.app.json" }, { path: "./tools" }] })
  write("tsconfig.app.json", { compilerOptions: { ...compilerOptions, paths: { "@/*": ["./src/*"] } }, include: ["src"] })
  write("tools/tsconfig.json", { compilerOptions: { ...compilerOptions, strict: false }, include: ["*.vibe"] })
  write("src/value.vibe", "export const value = 1")
  const text = 'import { value } from "@/value.vibe"; export const label: string = value'
  write("src/main.vibe", text)
  write("tools/loose.vibe", "export const size = (input) => input.length")
  const workspace = new EditorWorkspace([root])
  t.after(() => workspace.reload())
  const codes = async (name, source) => {
    const path = join(root, name)
    workspace.update(doc(path, source))
    return (await workspace.project(path)).diagnostics(path).map((issue) => issue.code)
  }
  // The alias resolves, so the only error is the real one.
  assert.deepEqual(await codes("src/main.vibe", text), [2322])
  assert.deepEqual(await codes("tools/loose.vibe", "export const size = (input) => input.length"), [])
  // A file no reference includes keeps the nearest config.
  assert.deepEqual(await codes("scratch.vibe", "export const size = (input) => input.length"), [7006])
})

// "app" imports "lib" through a project reference. Each folder is a project.
function referencing(t, linked = false) {
  const parent = fixture(t)
  const root = linked ? join(parent, "linked") : parent
  if (linked) {
    const real = join(parent, "actual")
    mkdirSync(real)
    symlinkSync(real, root, "junction")
  }
  const compilerOptions = { module: "NodeNext", target: "ES2022", strict: true, types: [], rootDir: "src", outDir: "dist" }
  let saved = Date.now()
  const write = (name, value) => {
    const path = join(root, name)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value))
    // Ensure distinct script versions even on filesystems with coarse timestamps.
    saved += 2000
    utimesSync(path, new Date(saved), new Date(saved))
    return path
  }
  const project = (name, references, { options, ...config } = {}) =>
    write(join(name, "tsconfig.json"), {
      compilerOptions: { ...compilerOptions, composite: true, ...options },
      include: ["src"],
      references: references.map((path) => ({ path: "../" + path })),
      ...config
    })
  const replace = (name, word, text) =>
    `{name:${JSON.stringify(name)},forms:[${JSON.stringify(word)}],transform({source}){
      return {edits:[...source.matchAll(/${word}/g)].map(m=>({start:m.index,end:m.index+${word.length},text:${JSON.stringify(text)}}))}}}`
  write("package.json", { type: "module" })
  const workspace = new EditorWorkspace([root])
  t.after(() => workspace.reload())
  const open = async (name, text) => {
    const file = write(name, text)
    const source = doc(file, text)
    workspace.update(source)
    return { file, source, project: await workspace.project(file) }
  }
  return { root, workspace, write, project, replace, open }
}
const codes = ({ project, file }) => project.diagnostics(file).map((issue) => issue.code)
const target = ({ project, file, source }, match, delta = 1) => {
  const [found] = project.definitions(file, pos(source, match, delta))
  return found && { path: fileURLToPath(found.uri), text: spelling(doc("", readFileSync(fileURLToPath(found.uri), "utf8")), found.range) }
}

test("an importer reads a referenced project's source, built or not", async (t) => {
  const { root, write, project, open } = referencing(t, true)
  project("lib", [])
  project("app", ["lib"])
  write("lib/package.json", { name: "lib", type: "module", exports: { types: "./dist/value.d.ts", default: "./dist/value.js" } })
  mkdirSync(join(root, "app/node_modules"), { recursive: true })
  symlinkSync(join(root, "lib"), join(root, "app/node_modules/lib"), "junction")
  const lib = write("lib/src/value.ts", "export interface Config { port: number }\nexport const config: Config = { port: 1 }\n")
  const consumers = []
  for (const [name, specifier] of [["path", "../../lib/src/value.js"], ["package", "lib"]]) {
    const text = `import { config } from "${specifier}"\nexport const port: number = config.port\n`
    consumers.push(await open(`app/src/${name}.ts`, text))
  }
  for (const consumer of consumers) {
    assert.deepEqual(codes(consumer), [], "a library that was never built")
    assert.deepEqual(target(consumer, "config.port"), { path: lib, text: "config" })
  }
  // A stale build must not hide an API change, or receive a rename.
  write("lib/dist/value.d.ts", readFileSync(lib, "utf8").replace(" = { port: 1 }", ""))
  write("lib/src/value.ts", 'export interface Config { port: string }\nexport const config: Config = { port: "1" }\n')
  for (const consumer of consumers) {
    assert.deepEqual(codes(consumer), [2322])
    const renamed = consumer.project.rename(consumer.file, pos(consumer.source, ".port", 2), "socket")
    assert.deepEqual(Object.keys(renamed.changes).sort(), [...consumers.map(({ source }) => source.uri), pathToFileURL(lib).href].sort())
  }
})

test("a referenced source keeps its own project's plugins, options and checks", async (t) => {
  const { write, project, replace, open } = referencing(t)
  // Every project gives TOKEN its own meaning, so using the wrong plugins changes a type.
  const select = (name, text, extra = "") => {
    write(name + "/vibe.config.json", { plugins: ["./token.mjs"] })
    write(name + "/token.mjs", `const plugin = ${replace(name, "TOKEN", text)}\nexport default {...plugin${extra}}`)
  }
  project("base", [], { include: undefined, files: ["src/base.vibe"], options: { removeComments: true } })
  project("lib", ["base"])
  project("app", ["lib"])
  select("base", "/* wide\nreplacement */ 42", `, transform(input) {
    if (!/base.tsconfig\\.json$/.test(input.configFileName) || !input.compilerOptions.removeComments) throw Error("Wrong settings")
    return plugin.transform(input)
  }`)
  select("lib", "[base]")
  // This check reports on every program file with a source, as if all belonged to the app.
  select("app", '"app"', `, checkProject({program, sources, sourcePath}) {
    const seen = [...sources.keys()].map(path => path.replaceAll("\\\\", "/").split("/").at(-1)).join()
    return program.getSourceFiles().filter(file => !file.isDeclarationFile)
      .map(file => ({fileName: sourcePath(file.fileName) ?? file.fileName, start: 0, length: 1, message: "sees " + seen}))
  }`)
  const base = write("base/src/base.vibe", "export const first = TOKEN\nexport const base = TOKEN\nexport interface Shape { size: number }\n")
  const lib = write("lib/src/list.vibe", 'import { base } from "../../base/src/base.vibe.js"\nexport type { Shape } from "../../base/src/base.vibe.js"\nexport const list = TOKEN\n')
  const consumer = await open(
    "app/src/main.vibe",
    'import { list, type Shape } from "../../lib/src/list.vibe.js"\nexport const own: string = TOKEN\nexport const same: number[] = list\nexport const shape: Shape = { size: "" }\n'
  )
  const issues = consumer.project.diagnostics(consumer.file)
  assert.deepEqual(issues.map((issue) => [issue.code, issue.message]), [
    [95001, "app: sees main.vibe"],
    [2322, "Type 'string' is not assignable to type 'number'."]
  ])
  assert.deepEqual(target(consumer, "= list", 3), { path: lib, text: "list" })
  // Positions in a referenced file still map back to its authored text.
  const [related] = issues[1].relatedInformation
  assert.equal(related.location.uri, pathToFileURL(base).href)
  assert.equal(spelling(doc(base, readFileSync(base, "utf8")), related.location.range), "size")
  assert.deepEqual(codes(await open("lib/src/list.vibe", readFileSync(lib, "utf8"))), [])
})

test("a referenced project whose plugins fail leaves its importers usable", async (t) => {
  const { workspace, write, project, open } = referencing(t)
  project("lib", [])
  project("app", ["lib"])
  write("lib/src/value.ts", "export const value = 1\n")
  write("lib/dist/value.d.ts", "export declare const value: 1;\n")
  write("lib/vibe.config.json", { plugins: ["plugin-that-is-not-installed"] })
  const text = 'import { value } from "../../lib/src/value.js"\nexport const label: string = value\n'
  const consumer = await open("app/src/main.ts", text)
  const [notice, ...rest] = consumer.project.diagnostics(consumer.file)
  assert.equal(notice.severity, 2)
  assert.match(notice.message, /use their built declarations until their plugins load: .*plugin-that-is-not-installed/)
  assert.deepEqual(rest.map((issue) => issue.code), [2322])
  // The plugin loads but throws on a file its author is still editing.
  write("lib/vibe.config.json", { plugins: ["./broken.mjs"] })
  write("lib/broken.mjs", 'export default {name:"broken",forms:[],transform(){throw Error("cannot parse")}}')
  workspace.reload()
  assert.deepEqual(codes(await open("app/src/main.ts", text)), [2322])
  const library = await open("lib/src/value.ts", "export const value = 1\n")
  assert.throws(() => library.project.diagnostics(library.file), /cannot parse/)
})

test("disableSourceOfProjectReferenceRedirect keeps built declarations and skips the referenced plugins", async (t) => {
  const { root, write, project, open } = referencing(t)
  project("lib", [])
  project("app", ["lib"], { options: { disableSourceOfProjectReferenceRedirect: true } })
  write("lib/vibe.config.json", { plugins: ["plugin-that-is-not-installed"] })
  write("lib/src/value.ts", 'export const value = "changed"\n')
  write("lib/dist/value.d.ts", "export declare const value: 1;\n")
  const consumer = await open("app/src/main.ts", 'import { value } from "../../lib/src/value.js"\nexport const count: number = value\n')
  assert.deepEqual(codes(consumer), [])
  assert.equal(target(consumer, "= value", 3).path, join(root, "lib/dist/value.d.ts"))
})

test("circular and missing references neither hang nor hide the importer's own errors", async (t) => {
  const { workspace, write, project, open } = referencing(t)
  project("lib", ["app"])
  project("app", ["lib", "absent"])
  write("lib/src/value.ts", "export const value = 1\n")
  const consumer = await open("app/src/main.ts", 'import { value } from "../../lib/src/value.js"\nexport const label: string = value\n')
  assert.deepEqual(codes(consumer), [2322])
  // Neither reference looks like a changed config, which would start the project over.
  assert.equal(await workspace.project(consumer.file), consumer.project)
})

test("without file-watch notifications an importer still follows its references", async (t) => {
  const { workspace, write, project, open } = referencing(t)
  project("lib", [])
  project("app", ["lib"])
  write("lib/vibe.config.json", { plugins: ["./token.mjs"] })
  write("lib/token.mjs", 'export default {name:"token",forms:["TOKEN"],transform({source,compilerOptions}){const start=source.indexOf("TOKEN");return {edits:start<0?[]:[{start,end:start+5,text:compilerOptions.noUnusedLocals?"true":"1"}]}}}')
  const consumer = await open("app/src/main.ts", 'import { value } from "../../lib/src/value.vibe.js"\nexport const count: number = value\n')
  assert.deepEqual(codes(consumer), [2307])
  // The file joins the reference's include pattern, so it needs the reference's plugins.
  write("lib/src/value.vibe", "export const value = TOKEN\n")
  assert.deepEqual(codes(consumer), [])
  const program = consumer.project.service.getProgram()
  write("lib/src/value.vibe", 'export const value = "text"\n')
  assert.deepEqual(codes(consumer), [2322])
  // An unchanged reference config must not cost a full rebuild of the program.
  const next = consumer.project.service.getProgram()
  assert.equal(next.getSourceFile(consumer.file), program.getSourceFile(consumer.file))
  assert.equal(next.getResolvedProjectReferences()[0].sourceFile, program.getResolvedProjectReferences()[0].sourceFile)
  // Changed settings apply from the next request.
  write("lib/src/value.vibe", "export const value = TOKEN\n")
  project("lib", [], { options: { noUnusedLocals: true } })
  codes(consumer)
  const reopened = await workspace.project(consumer.file)
  assert.notEqual(reopened, consumer.project)
  assert.deepEqual(codes({ ...consumer, project: reopened }), [2322])
})

test("the language server reports a referenced project's API change before a build does", { timeout: 60000 }, async (t) => {
  const { root, write, project, replace } = referencing(t)
  const bin = fileURLToPath(new URL("../../bin/vibelang", import.meta.url))
  const build = () => {
    const result = spawnSync(process.execPath, [bin, "-b", "app", "--pretty", "false"], { cwd: root, encoding: "utf8" })
    return { status: result.status, output: result.stdout + result.stderr }
  }
  project("lib", [])
  project("app", ["lib"])
  for (const [name, text] of [["lib", "42"], ["app", '"app"']]) {
    write(name + "/vibe.config.json", { plugins: ["./token.mjs"] })
    write(name + "/token.mjs", "export default " + replace(name, "TOKEN", text))
  }
  const lib = write("lib/src/value.vibe", "export const value = TOKEN\n")
  const text = 'import { value } from "../../lib/src/value.vibe.js"\nexport const label = TOKEN\nexport const count: number = value\n'
  const source = doc(write("app/src/main.vibe", text), text)
  assert.deepEqual(build(), { status: 0, output: "" })

  const child = spawn(process.execPath, [bin, "lsp", "--stdio"], { cwd: root, stdio: ["pipe", "pipe", "pipe"] })
  const exit = once(child, "exit")
  const rpc = createProtocolConnection(new StreamMessageReader(child.stdout), new StreamMessageWriter(child.stdin))
  t.after(() => {
    rpc.dispose()
    if (child.exitCode === null) child.kill()
  })
  const published = []
  let wake = () => {}
  rpc.onNotification("textDocument/publishDiagnostics", (params) => {
    published.push(params)
    wake()
  })
  const publication = async () => {
    while (!published.length) await new Promise((resolve) => (wake = resolve))
    return published.shift()
  }
  rpc.listen()
  await rpc.sendRequest("initialize", { processId: process.pid, rootUri: pathToFileURL(root).href, capabilities: {} })
  await rpc.sendNotification("initialized", {})
  await rpc.sendNotification("textDocument/didOpen", {
    textDocument: { uri: source.uri, languageId: "vibe", version: 1, text }
  })
  assert.deepEqual((await publication()).diagnostics, [])
  const [definition] = await rpc.sendRequest("textDocument/definition", {
    textDocument: { uri: source.uri },
    position: pos(source, "= value", 3)
  })
  assert.equal(definition.uri, pathToFileURL(lib).href)

  write("lib/src/value.vibe", 'export const value = "text"\n')
  await rpc.sendNotification("workspace/didChangeWatchedFiles", {
    changes: [{ uri: pathToFileURL(lib).href, type: FileChangeType.Changed }]
  })
  const { diagnostics } = await publication()
  assert.deepEqual(diagnostics.map((issue) => issue.code), [2322])
  assert.equal(spelling(source, diagnostics[0].range), "count")
  await rpc.sendRequest("shutdown")
  await rpc.sendNotification("exit")
  assert.equal((await exit)[0], 0)

  // The build agrees with what the editor already showed.
  const { line, character } = diagnostics[0].range.start
  const rebuilt = build()
  assert.notEqual(rebuilt.status, 0)
  assert.equal(rebuilt.output.trim(), `app/src/main.vibe(${line + 1},${character + 1}): error TS2322: ${diagnostics[0].message}`)
})

test("a broken referenced plugin reloads when its local dependency is fixed", async (t) => {
  const { workspace, write, project, open } = referencing(t)
  project("lib", [])
  project("app", ["lib"])
  write("lib/src/value.ts", "export const value = 1")
  write("lib/vibe.config.json", { plugins: ["./entry.mjs"] })
  write("lib/entry.mjs", 'export { default } from "./broken.mjs"')
  const broken = write("lib/broken.mjs", "export default {")
  const consumer = await open("app/src/main.ts", 'import { value } from "../../lib/src/value.js"\nexport const size: number = value')
  assert.ok(codes(consumer).includes(95001))
  write("lib/broken.mjs", 'export default {name:"valid", forms:[], transform(){return {edits:[]}}}')
  assert.equal(workspace.handleWatchedFiles([{ uri: pathToFileURL(broken).href, type: FileChangeType.Changed }]), true)
  assert.deepEqual(codes({ ...consumer, project: await workspace.project(consumer.file) }), [])
})

test("an invalid referenced config does not evict its importer on every diagnostic request", async (t) => {
  const { workspace, write, project, open } = referencing(t)
  write("lib/tsconfig.json", "{invalid")
  project("app", ["lib"])
  const consumer = await open("app/src/main.ts", "export const size: number = 1")
  codes(consumer)
  assert.ok(await workspace.project(consumer.file) === consumer.project)
})

test("solution ownership respects platform case sensitivity", async (t) => {
  const root = fixture(t)
  const config = join(root, "tsconfig.json")
  writeFileSync(config, '{"files":[],"references":[{"path":"./tsconfig.app.json"}]}')
  writeFileSync(join(root, "tsconfig.app.json"), '{"compilerOptions":{"strict":true},"files":["App.ts"]}')
  writeFileSync(join(root, "App.ts"), "export const n = 1")
  const { owningConfig } = await import("../../core/project.mjs")
  const ts = (await import("typescript")).default
  const expected = ts.sys.useCaseSensitiveFileNames ? config : join(root, "tsconfig.app.json")
  assert.equal(owningConfig(config, join(root, "app.ts"), new Map()), expected)
})

for (const [watching, localChecks] of [[false, false], [true, false], [false, true], [true, true]]) {
  const mode = (watching ? "with a watcher" : "while polling") + (localChecks ? " with local checks" : "")
  test("an importer retries a referenced plugin after its input is repaired " + mode, async (t) => {
    const { workspace, write, project, open, replace } = referencing(t)
    workspace.watchingFiles = watching
    project("lib", [])
    project("app", ["lib"])
    write("lib/vibe.config.json", { plugins: ["./token.mjs"] })
    write("lib/token.mjs", `import { readFileSync } from "node:fs"
      const plugin = ${replace("token", "TOKEN", '"ready"')}
      export default { ...plugin, transform(input) {
        if (readFileSync(new URL("./mode.txt", import.meta.url), "utf8") !== "ready") throw Error("not ready")
        return plugin.transform(input)
      } }`)
    write("lib/mode.txt", "broken")
    write("lib/src/value.vibe", "export const value = TOKEN\n")
    // The app's project check must keep reporting FLAG while the library is broken.
    if (localChecks) {
      write("app/vibe.config.json", { plugins: ["./syntax.mjs"] })
      write("app/syntax.mjs", plugin)
    }
    const entry = localChecks ? "app/src/main.vibe" : "app/src/main.ts"
    const expected = localChecks ? [52525] : []
    const text = 'import { value } from "../../lib/src/value.vibe.js"\nexport const label: number = value // FLAG\n'
    const first = await open(entry, text)
    assert.deepEqual(codes(first), expected)
    // Another refresh while the plugin is still failing must not make the fallback permanent.
    assert.deepEqual(codes(await open(entry, text + "\n")), expected)
    write("lib/mode.txt", "ready")
    const next = await open(entry, text + "\n\n")
    assert.equal(next.project, first.project)
    assert.deepEqual(codes(next), [...expected, 2322])
  })
}

test("#737 referenced source and declaration consumers remain independent across edits", async t => {
  const { write, project, open } = referencing(t)
  project("lib", [])
  project("live", ["lib"])
  project("built", ["lib"], { options: { disableSourceOfProjectReferenceRedirect: true } })
  const source = write("lib/src/value.ts", "export const value = 0")
  const built = write("lib/dist/value.d.ts", "export declare const value: number")
  const text = 'import { value } from "../../lib/src/value.js"\nexport const count: number = value\n'
  const consumers = [await open("live/src/main.ts", text), await open("built/src/main.ts", text)]
  const edits = []
  // Sweep both independent state bits in both query orders without restarting
  // the workspace. The last consumer queried must not contaminate the next one.
  for (let i = 0; i < 8; i++) {
    const isString = [Boolean(i & 1), Boolean(i & 2)]
    write("lib/src/value.ts", "export const value = " + (isString[0] ? '"text"' : i))
    write("lib/dist/value.d.ts", "export declare const value: " + (isString[1] ? "string" : "number"))
    const observed = []
    for (const index of i & 4 ? [1, 0] : [0, 1]) {
      const errors = codes(consumers[index])
      observed[index] = errors.length
      assert.deepEqual(errors, isString[index] ? [2322] : [], "iteration " + i)
      assert.equal(target(consumers[index], "= value", 3).path, index === 0 ? source : built)
    }
    edits.push(observed)
  }
  checkProjectTrace("edits", edits)
})

test("#737 failed local imports remain reloadable at every dependency depth", async t => {
  const { workspace, write } = referencing(t)
  const watch = []
  for (const broken of ['export default {', 'throw Error("invalid setup"); export default {}']) {
    for (let depth = 1; depth <= 8; depth++) {
      const base = "plugins/" + watch.length + "/"
      const config = write(base + "vibe.config.json", { plugins: ["./0.mjs"] })
      for (let i = 0; i < depth; i++) {
        write(base + i + ".mjs", 'export { default } from "./' + (i + 1) + '.mjs"')
      }
      const target = base + depth + ".mjs"
      write(target, broken)
      await assert.rejects(workspace.loadPlugins(config), broken.startsWith("throw") ? /invalid setup/ : SyntaxError)
      const change = path => workspace.handleWatchedFiles([
        { uri: pathToFileURL(path).href, type: FileChangeType.Changed }
      ])
      const unrelated = change(write(base + "other.mjs", "export default {}"))
      const repaired = change(write(target, 'export default {name:"fixed", forms:[], transform(){return {edits:[]}}}'))
      assert.deepEqual([unrelated, repaired], [false, true])
      watch.push([unrelated, repaired])
      const [{ plugin }] = await workspace.loadPlugins(config)
      assert.equal(plugin.name, "fixed")
      const [again] = await workspace.loadPlugins(config)
      assert.equal(again.plugin, plugin, "unchanged dependencies reuse the module")
    }
  }
  checkProjectTrace("watch", watch)
})

test("#737 solution lookup reuses canonical inputs for generated case variants", async t => {
  const { owningConfig } = await import("../../core/project.mjs")
  const ts = (await import("typescript")).default
  const { workspace, root, write } = referencing(t)
  const config = write("tsconfig.json", { files: [], references: [{ path: "./tsconfig.app.json" }] })
  const app = write("tsconfig.app.json", { files: ["ABCDEF.ts", "ABCDEF.vibe"] })
  const inputs = new Map()
  const decisions = []
  for (const extension of [".ts", ".vibe"]) {
    write("ABCDEF" + extension, "export const n = 1")
  }
  for (let mask = 0; mask < 64; mask++) {
    const name = [..."ABCDEF"].map((c, i) => mask & (1 << i) ? c.toLowerCase() : c).join("")
    for (const extension of [".ts", ".vibe"]) {
      const file = join(root, name + extension)
      const owner = owningConfig(config, file, inputs)
      assert.equal(owner, mask && ts.sys.useCaseSensitiveFileNames ? config : app)
      assert.equal(workspace.describe(file).tsconfig, owner)
      decisions.push(owner === app)
    }
  }
  assert.equal(inputs.size, 2, "no extra config entries for alternate spellings")
  checkProjectTrace(ts.sys.useCaseSensitiveFileNames ? "sensitive" : "folded", decisions)
})
