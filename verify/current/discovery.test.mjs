import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { createRequire, registerHooks } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { setImmediate } from "node:timers/promises"
import { fileURLToPath, pathToFileURL } from "node:url"
import { predictions } from "../native/release.mjs"
import * as host from "./editor-host.mjs"

const require = createRequire(new URL("../../packages/compiler/package.json", import.meta.url))
const { createProtocolConnection, StreamMessageReader, StreamMessageWriter } = require("vscode-languageserver/node")
const oracle = predictions("Discovery")

async function activate(t, configured = false) {
  const root = mkdtempSync(join(tmpdir(), "vibe-editor-discovery-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const module = join(root, "extension.mts")
  copyFileSync(new URL("../../editors/vscode/src/extension.ts", import.meta.url), module)
  const hook = registerHooks({
    resolve(name, context, next) {
      if (name === "vscode" || name === "vscode-languageclient/node") {
        return { url: new URL("./editor-host.mjs", import.meta.url).href, shortCircuit: true }
      }
      return next(name, context)
    }
  })
  let extension
  try { extension = await import(pathToFileURL(module).href) } finally { hook.deregister() }
  t.after(() => extension.deactivate())
  const path = process.env.PATH
  process.env.PATH = ""
  t.after(() => {
    if (path === undefined) delete process.env.PATH
    else process.env.PATH = path
  })
  host.handlers.clear()
  host.clients.length = 0
  host.settings.path = configured ? fileURLToPath(new URL("../../packages/compiler/bin/vibelang", import.meta.url)) : ""
  host.workspace.textDocuments = []
  host.workspace.workspaceFolders = [{ uri: { fsPath: root } }]
  await extension.activate({ subscriptions: [] })
  assert.equal(host.status.text, configured ? "vibelang" : "vibelang not found")
  return root
}

test("opening a nested file while the install prompt is pending recovers once and provides diagnostics",
  { timeout: 20000, skip: process.platform === "win32" }, async t => {
    const root = await activate(t)
    const project = join(root, "nested λ")
    const entry = join(project, "src", "main.vibe")
    const executable = join(project, "node_modules", ".bin", "vibelang")
    mkdirSync(dirname(executable), { recursive: true })
    mkdirSync(dirname(entry), { recursive: true })
    const text = 'export const value: number = "wrong"'
    writeFileSync(entry, text)
    writeFileSync(join(project, "tsconfig.json"), '{"include":["src/*.vibe"]}')
    const open = host.handlers.get("open")
    assert.ok(open)
    const document = { languageId: "vibe", uri: { scheme: "file", fsPath: entry } }
    host.workspace.textDocuments = [document]
    open(document)
    symlinkSync(fileURLToPath(new URL("../../packages/compiler/bin/vibelang", import.meta.url)), executable)
    open({ ...document, languageId: "typescript" })
    await setImmediate()
    assert.equal(host.clients.length, 0)
    open(document)
    open(document)
    await setImmediate()
    // Duplicate opens and unrelated files cannot claim a second restart,
    // even after the first language server has finished starting.
    let seed = 307
    for (let i = 0; i < 96; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      open({ ...document, languageId: seed & 256 ? "vibe" : "typescript" })
      if (seed & 512) await setImmediate()
    }
    await setImmediate()
    assert.equal(host.clients.length, oracle.retries)
    const { server } = host.clients[0]
    assert.equal(server.command, executable)
    assert.equal(server.transport, host.TransportKind.stdio)
    assert.equal(host.status.text, "vibelang")
    const child = spawn(process.execPath, [server.command, ...server.args, "--stdio"], server.options)
    const exit = once(child, "exit")
    const rpc = createProtocolConnection(new StreamMessageReader(child.stdout), new StreamMessageWriter(child.stdin))
    t.after(() => {
      rpc.dispose()
      if (child.exitCode === null) child.kill()
    })
    const uri = pathToFileURL(entry).href
    const report = new Promise(resolve => rpc.onNotification("textDocument/publishDiagnostics", item => {
      if (item.uri === uri) resolve(item.diagnostics)
    }))
    rpc.listen()
    await rpc.sendRequest("initialize", { processId: process.pid, rootUri: pathToFileURL(root).href, capabilities: {} })
    await rpc.sendNotification("initialized", {})
    await rpc.sendNotification("textDocument/didOpen", { textDocument: { uri, languageId: "vibe", version: 1, text } })
    assert.ok((await report).some(item => Number(item.code) === 2322))
    await rpc.sendRequest("shutdown")
    await rpc.sendNotification("exit")
    assert.equal((await exit)[0], 0)
  })

test("workspace handoff preserves off, and the selected provider survives a restart", async t => {
  await activate(t, true)
  const observed = []
  for (const mode of ["off", "auto", "on"]) for (const builtin of [false, true]) {
    for (const cursor of [false, true]) for (const tsgo of [false, true]) {
      Object.assign(host.settings, { mode, builtin, tsgo })
      host.env.appName = cursor ? "Cursor" : "Visual Studio Code"
      host.updates.length = host.actions.length = 0
      await host.handlers.get("vibelang.restartServer")()
      const selectors = host.clients.at(-1).options.documentSelector
      const serves = selectors.some(item => item.language === "typescript")
      await host.handlers.get("vibelang.serveTypeScriptFiles")()
      const updated = host.updates.length !== 0
      if (updated) {
        assert.deepEqual(host.updates, [["typescript", "experimental.useTsgo", true, 2]])
        assert.deepEqual(host.actions, [["workbench.action.restartExtensionHost"]])
        host.settings.tsgo = true
        await host.handlers.get("vibelang.restartServer")()
        assert.ok(host.clients.at(-1).options.documentSelector.some(item => item.language === "typescript"))
      }
      if (mode === "off") assert.deepEqual(host.actions, [["workbench.action.openSettings", "vibelang.server.typeScriptFiles"]])
      observed.push([serves, updated])
    }
  }
  assert.deepEqual(observed, oracle.rows)
})
