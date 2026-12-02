// A scripted LSP client for the lsp tests and the proof: it starts `vibe-lang lsp --stdio` (the real bin) in a
// project directory, sends requests and notifications, and records every message in both directions.
import { spawn } from "node:child_process"
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const here = dirname(fileURLToPath(import.meta.url))
export const BIN = join(here, "../../../../lang-cli/bin/vibe-lang.mjs")

export function startClient(root, options = {}) {
  const child = spawn(process.execPath, [BIN, ...(options.args ?? ["lsp", "--stdio"])], { cwd: root, stdio: ["pipe", "pipe", "pipe"] })
  const transcript = [], waiting = new Map(), notifications = [], listeners = []
  let buffer = Buffer.alloc(0), nextId = 0, stderr = ""
  child.stderr.on("data", (d) => (stderr += d))
  child.stdout.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, chunk])
    for (;;) {
      const head = buffer.indexOf("\r\n\r\n")
      if (head < 0) return
      const length = Number(/Content-Length: (\d+)/i.exec(buffer.subarray(0, head).toString())[1])
      if (buffer.length < head + 4 + length) return
      const message = JSON.parse(buffer.subarray(head + 4, head + 4 + length).toString("utf8"))
      buffer = buffer.subarray(head + 4 + length)
      transcript.push({ from: "server", message })
      if (message.id !== undefined && !message.method) waiting.get(message.id)?.(message), waiting.delete(message.id)
      else (notifications.push(message), listeners.splice(0).forEach((l) => l()))
    }
  })
  const send = (message) => {
    transcript.push({ from: "client", message })
    const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...message }))
    child.stdin.write(Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`), body]))
  }
  const exited = new Promise((done) => child.once("close", (code) => done(code)))
  const client = {
    child, transcript, notifications,
    get stderr() { return stderr },
    uri: (rel) => pathToFileURL(join(root, rel)).href,
    notify: (method, params) => send({ method, params }),
    /** Resolves with the whole response message ({ id, result } or { id, error }). */
    request(method, params, timeout = 60_000) {
      const id = ++nextId
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`no answer to ${method} within ${timeout} ms; stderr: ${stderr}`)), timeout)
        waiting.set(id, (m) => (clearTimeout(timer), resolve(m)))
        send({ id, method, ...(params === undefined ? {} : { params }) })
      })
    },
    async result(method, params) {
      const m = await client.request(method, params)
      if (m.error) throw new Error(`${method}: ${m.error.message}`)
      return m.result
    },
    /** Waits for a notification matching `test` (already received ones count). */
    waitFor(test, timeout = 60_000) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`notification not received within ${timeout} ms`)), timeout)
        const check = () => {
          const hit = notifications.find(test)
          if (hit) return (clearTimeout(timer), resolve(hit))
          listeners.push(check)
        }
        check()
      })
    },
    async initialize() {
      const result = await client.result("initialize", { processId: process.pid, rootUri: pathToFileURL(root).href, capabilities: { textDocument: { diagnostic: { dynamicRegistration: false }, publishDiagnostics: {}, hover: { contentFormat: ["markdown"] } } }, workspaceFolders: [{ uri: pathToFileURL(root).href, name: "project" }] })
      client.notify("initialized", {})
      return result
    },
    open(rel, text = readFileSync(join(root, rel), "utf8"), version = 1) {
      client.notify("textDocument/didOpen", { textDocument: { uri: client.uri(rel), languageId: "vibe-lang", version, text } })
      return text
    },
    /** Waits for the published diagnostics of `rel` at `version`. */
    published(rel, version = 1) {
      return client.waitFor((n) => n.method === "textDocument/publishDiagnostics" && n.params.uri === client.uri(rel) && n.params.version === version).then((n) => n.params.diagnostics)
    },
    async close() {
      await client.request("shutdown").catch(() => {})
      client.notify("exit")
      child.stdin.end()
      return exited
    },
    exited,
  }
  return client
}

/** Applies LSP text edits (non-overlapping) to a text. */
export function applyEdits(text, edits) {
  const offset = (p) => {
    let o = 0
    for (let line = 0; line < p.line; line++) o = text.indexOf("\n", o) + 1
    return o + p.character
  }
  return [...edits].map((e) => [offset(e.range.start), offset(e.range.end), e.newText]).sort((a, b) => b[0] - a[0]).reduce((t, [s, e, n]) => t.slice(0, s) + n + t.slice(e), text)
}

/** `{ line, column }` (1-based) of an LSP range start, for readable assertions. */
export const at = (range) => `${range.start.line + 1}:${range.start.character + 1}`
