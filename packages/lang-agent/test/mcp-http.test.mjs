// `mcp --http <port>` (design feature 7): implemented on McpServer.layerHttp and smoke-tested only. The bin serves on
// 127.0.0.1; initialize, tools/list and one tools/call answer over Streamable HTTP; SIGTERM ends it with exit 0.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { createServer } from "node:net"
import { test } from "node:test"
import { BIN, scratch, source } from "./fixtures/mcp/support.mjs"

const freePort = () => new Promise((done) => {
  const s = createServer().listen(0, "127.0.0.1", () => {
    const { port } = s.address()
    s.close(() => done(port))
  })
})

test("tweet: initialize, tools/list and check over HTTP, then SIGTERM", { timeout: 120_000 }, async () => {
  const project = scratch("tweet"), port = await freePort()
  const child = spawn(process.execPath, [BIN, "mcp", "--http", String(port)], { cwd: project.root, stdio: ["ignore", "pipe", "pipe"] })
  let stderr = ""
  child.stderr.on("data", (d) => (stderr += d))
  const closed = new Promise((done) => child.on("close", (code, signal) => done({ code, signal })))
  try {
    const url = `http://127.0.0.1:${port}/mcp`
    const post = async (body, headers = {}) => {
      const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers }, body: JSON.stringify(body) })
      const text = await r.text()
      return { status: r.status, session: r.headers.get("mcp-session-id"), json: text ? JSON.parse(text) : undefined }
    }
    let init
    for (let i = 0; i < 600 && !init; i++) {
      init = await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "lang-kit-test", version: "0.0.1" } } }).catch(() => new Promise((done) => setTimeout(done, 100)))
    }
    assert.ok(init, `no answer on ${url}; stderr:\n${stderr}`)
    assert.equal(init.status, 200)
    assert.equal(init.json.result.serverInfo.name, "tweet-fixture")
    assert.match(stderr, new RegExp(`mcp: tweet-fixture on http://127\\.0\\.0\\.1:${port}/mcp`))
    const headers = { "mcp-session-id": init.session, "mcp-protocol-version": "2025-06-18" }
    assert.equal((await post({ jsonrpc: "2.0", method: "notifications/initialized" }, headers)).status, 202)
    const list = await post({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }, headers)
    assert.deepEqual(list.json.result.tools.map((t) => t.name), ["check", "explain", "definition", "attempts", "context", "grammar", "skill"])
    const check = await post({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "check", arguments: { source: source("tweet", "examples/shower-thought.tweet") } } }, headers)
    assert.equal(JSON.parse(check.json.result.content[0].text).ok, true)
    child.kill("SIGTERM")
    assert.deepEqual(await closed, { code: 0, signal: null })
  } finally {
    child.kill()
    project.cleanup()
  }
})
