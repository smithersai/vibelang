// A line-delimited JSON-RPC client for the MCP servers of the mcp-*.test.mjs files and the proof: it spawns the real
// `vibe-lang mcp` bin in a language root and keeps every message sent and received as a transcript.
import { spawn } from "node:child_process"
import { fileURLToPath } from "node:url"

export const BIN = fileURLToPath(new URL("../../../../lang-cli/bin/vibe-lang.mjs", import.meta.url))

/** Starts `vibe-lang mcp ...args` in `root`. `transcript` gets { dir: "send" | "recv", message } entries. */
export function startServer(root, args = [], options = {}) {
  const child = spawn(process.execPath, [BIN, "mcp", ...args], { cwd: root, stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, ...options.env } })
  const transcript = [], waiters = new Map(), noise = []
  let buffer = "", stderr = "", id = 0
  child.stdout.on("data", (d) => {
    buffer += d
    for (let i; (i = buffer.indexOf("\n")) >= 0; ) {
      const line = buffer.slice(0, i)
      buffer = buffer.slice(i + 1)
      if (!line.trim()) continue
      let message
      try { message = JSON.parse(line) } catch { noise.push(line); continue }
      transcript.push({ dir: "recv", message })
      waiters.get(message.id)?.(message)
    }
  })
  child.stderr.on("data", (d) => (stderr += d))
  const closed = new Promise((done) => child.on("close", (code) => done(code)))
  const send = (message) => (transcript.push({ dir: "send", message }), child.stdin.write(`${JSON.stringify(message)}\n`))
  const request = (method, params = {}, timeout = 300_000) => new Promise((done, reject) => {
    const n = ++id
    const timer = setTimeout(() => reject(new Error(`timeout waiting for ${method}; stderr:\n${stderr}`)), timeout)
    waiters.set(n, (m) => (clearTimeout(timer), done(m)))
    send({ jsonrpc: "2.0", id: n, method, params })
  })
  return {
    child, transcript, noise, stderr: () => stderr, request, closed,
    async initialize() {
      const r = await request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "lang-kit-test", version: "0.0.1" } })
      send({ jsonrpc: "2.0", method: "notifications/initialized" })
      return r
    },
    async tools() { return (await request("tools/list")).result.tools.map((t) => t.name) },
    /** tools/call; returns { isError, json } where json is the tool's one JSON text, parsed. */
    async call(name, args = {}) {
      const r = await request("tools/call", { name, arguments: args })
      if (r.error) return { isError: true, error: r.error }
      return { isError: r.result.isError, json: JSON.parse(r.result.content[0].text) }
    },
    async close() {
      child.stdin.end()
      const t = setTimeout(() => child.kill(), 10_000)
      const code = await closed
      clearTimeout(t)
      return code
    },
  }
}
