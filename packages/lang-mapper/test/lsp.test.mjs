// End-to-end LSP and CLI cutover smoke test:
// Launches `packages/compiler/bin/vibelang --lsp --stdio` (patched tsgo + vibelang-lang-mapper)
// on a real .vibe project, exercises initialize -> initialized -> didOpen -> diagnostics + hover,
// and also verifies `vibe lint` and auto-contentMappers wrapping for tsconfigs without contentMappers.
import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"
import { tsgoPath } from "../../tsgo/index.mjs"

const here = fileURLToPath(new URL(".", import.meta.url))
const repo = join(here, "../../..")
const vibeBin = join(repo, "packages/compiler/bin/vibelang")
const runtimeDir = join(repo, "packages/runtime")
const effectDir = join(runtimeDir, "node_modules/effect")
const tsMapperDir = join(repo, "packages/ts-mapper")
const langMapperDir = join(repo, "packages/lang-mapper")

let tsgo
try { tsgo = tsgoPath() } catch (error) { if (process.env.VIBELANG_TSGO_REQUIRE === "1") throw error }
const ready = Boolean(tsgo && existsSync(join(runtimeDir, "dist/core.js")) && existsSync(effectDir))
const skip = ready ? false : "no patched tsgo or built vibelang-runtime; run sh scripts/tsgo/build.sh"

let work

function encodeLsp(msg) {
  const body = Buffer.from(JSON.stringify(msg), "utf8")
  return Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "ascii"), body])
}

function createLspClient(cwd) {
  const child = spawn(process.execPath, [vibeBin, "--lsp", "--stdio"], {
    cwd,
    stdio: ["pipe", "pipe", "pipe"],
    env: process.env,
  })
  let stderr = ""
  child.stderr.on("data", (d) => { stderr += d.toString("utf8") })

  let buf = Buffer.alloc(0)
  const pending = new Map()
  const notifications = []
  const waiters = []
  let nextId = 0

  function dispatch(msg) {
    if (msg.id !== undefined && msg.method === undefined && pending.has(msg.id)) {
      const p = pending.get(msg.id)
      pending.delete(msg.id)
      if (msg.error) p.reject(new Error(`LSP error ${msg.error.code}: ${msg.error.message}`))
      else p.resolve(msg.result)
    } else if (msg.id !== undefined && msg.method !== undefined) {
      // Respond to server-to-client requests (e.g. client/registerCapability).
      child.stdin.write(encodeLsp({ jsonrpc: "2.0", id: msg.id, result: null }))
    } else if (msg.method) {
      notifications.push(msg)
      for (let i = waiters.length - 1; i >= 0; i--) {
        if (waiters[i].pred(msg)) {
          const w = waiters.splice(i, 1)[0]
          w.resolve(msg)
        }
      }
    }
  }

  child.stdout.on("data", (chunk) => {
    buf = Buffer.concat([buf, chunk])
    for (;;) {
      const end = buf.indexOf("\r\n\r\n")
      if (end < 0) return
      const header = buf.subarray(0, end).toString("ascii")
      const match = /Content-Length:\s*(\d+)/i.exec(header)
      if (!match) return
      const len = Number(match[1])
      if (buf.length < end + 4 + len) return
      const body = buf.subarray(end + 4, end + 4 + len).toString("utf8")
      buf = buf.subarray(end + 4 + len)
      dispatch(JSON.parse(body))
    }
  })

  function request(method, params, timeoutMs = 15000) {
    const id = ++nextId
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(new Error(`LSP request ${method} timed out after ${timeoutMs}ms\nstderr:\n${stderr}`))
      }, timeoutMs)
      pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v) },
        reject: (e) => { clearTimeout(timer); reject(e) },
      })
      child.stdin.write(encodeLsp({ jsonrpc: "2.0", id, method, params }))
    })
  }

  function notify(method, params) {
    child.stdin.write(encodeLsp({ jsonrpc: "2.0", method, params }))
  }

  function waitNotification(pred, timeoutMs = 15000) {
    const existing = notifications.find(pred)
    if (existing) return Promise.resolve(existing)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`LSP notification timed out after ${timeoutMs}ms\nstderr:\n${stderr}`))
      }, timeoutMs)
      waiters.push({
        pred,
        resolve: (m) => { clearTimeout(timer); resolve(m) },
      })
    })
  }

  async function close() {
    try { await request("shutdown", null, 3000) } catch { /* ignore */ }
    try { notify("exit", null) } catch { /* ignore */ }
    child.kill()
  }

  return { request, notify, waitNotification, close, getStderr: () => stderr }
}

before(() => {
  if (skip) return
  work = mkdtempSync(join(tmpdir(), "vibelang-lsp-smoke-"))
  mkdirSync(join(work, "src"))
  mkdirSync(join(work, "node_modules"))
  symlinkSync(langMapperDir, join(work, "node_modules/vibelang-lang-mapper"))
  mkdirSync(join(work, "node_modules/vibelang-ts-mapper"))
  for (const f of ["package.json", "prelude.d.ts"]) {
    writeFileSync(join(work, "node_modules/vibelang-ts-mapper", f), readFileSync(join(tsMapperDir, f)))
  }
  symlinkSync(runtimeDir, join(work, "node_modules/vibelang-runtime"))
  symlinkSync(effectDir, join(work, "node_modules/effect"))
  writeFileSync(join(work, "package.json"), JSON.stringify({ name: "lsp-smoke", private: true, type: "module" }))
  writeFileSync(join(work, "tsconfig.json"), JSON.stringify({
    compilerOptions: {
      strict: true,
      module: "NodeNext",
      moduleResolution: "NodeNext",
      target: "ES2022",
      skipLibCheck: true,
      noEmit: true,
    },
    contentMappers: [
      {
        package: "vibelang-lang-mapper",
        extensions: [".vibe", ".vibex"],
        outputExtensions: { ".vibe": ".js", ".vibex": ".js" },
      },
      {
        package: "vibelang-lang-mapper",
        extensions: [".ts", ".tsx"],
        directive: "@vibe",
      },
    ],
    include: ["src"],
  }, null, 2))

  writeFileSync(join(work, "src/app.vibe"), [
    `export error EmptyName`,
    ``,
    `export effect function greet(name: string) {`,
    `  if (name.length === 0) throw new EmptyName()`,
    `  return \`Hello, \${name}!\``,
    `}`,
    ``,
    `export const bad: number = "not a number"`,
    ``,
  ].join("\n"))
})

after(() => { if (work && process.env.KEEP !== "1") rmSync(work, { recursive: true, force: true }) })

test("vibe --lsp --stdio initializes, opens a .vibe file, and returns hover and diagnostics", { skip }, async () => {
  const client = createLspClient(work)
  try {
    const rootUri = pathToFileURL(work).href
    // Deliberately omit initializationOptions.runExternalCode to verify bin/vibelang injects it.
    const init = await client.request("initialize", {
      processId: process.pid,
      rootUri,
      capabilities: {
        textDocument: {
          hover: { contentFormat: ["markdown", "plaintext"] },
          diagnostic: { dynamicRegistration: false },
          publishDiagnostics: {},
        },
      },
    })
    assert.ok(init && init.capabilities, "initialize should return server capabilities")
    client.notify("initialized", {})

    const filePath = join(work, "src/app.vibe")
    const uri = pathToFileURL(filePath).href
    const text = readFileSync(filePath, "utf8")
    client.notify("textDocument/didOpen", {
      textDocument: { uri, languageId: "vibe", version: 1, text },
    })

    // Hover on `greet` at line 2, character 24 ("export effect function greet(...)").
    const hover = await client.request("textDocument/hover", {
      textDocument: { uri },
      position: { line: 2, character: 24 },
    })
    assert.ok(hover && hover.contents, `expected hover response for greet, got ${JSON.stringify(hover)}`)
    const hoverText = typeof hover.contents === "string"
      ? hover.contents
      : Array.isArray(hover.contents)
        ? hover.contents.map((c) => (typeof c === "string" ? c : c.value)).join("\n")
        : hover.contents.value
    assert.match(hoverText, /greet/, `hover should mention greet: ${hoverText}`)
    assert.match(hoverText, /Effect/, `hover should show Effect return type: ${hoverText}`)

    // Pull diagnostics (or fall back to published diagnostics) for the deliberate TS2322 on line 7.
    let items
    try {
      const report = await client.request("textDocument/diagnostic", {
        textDocument: { uri },
      })
      items = report?.items ?? []
    } catch {
      const pub = await client.waitNotification((m) => m.method === "textDocument/publishDiagnostics" && m.params?.uri === uri)
      items = pub.params.diagnostics ?? []
    }
    assert.ok(items.length >= 1, `expected at least 1 diagnostic for app.vibe, got ${JSON.stringify(items)}`)
    const typeErr = items.find((d) => String(d.code) === "2322" || /not assignable/.test(d.message))
    assert.ok(typeErr, `expected TS2322 diagnostic in ${JSON.stringify(items)}`)
    assert.equal(typeErr.range.start.line, 7, `expected diagnostic on 0-based line 7, got ${JSON.stringify(typeErr.range)}`)
  } finally {
    await client.close()
  }
})

test("vibe lint and auto-contentMappers work on a tsconfig without contentMappers", { skip }, () => {
  // Write a separate tsconfig without contentMappers; bin/vibelang must auto-wrap and clean up.
  const noMapperCfg = join(work, "tsconfig.plain.json")
  writeFileSync(noMapperCfg, JSON.stringify({
    compilerOptions: {
      strict: true,
      module: "NodeNext",
      moduleResolution: "NodeNext",
      target: "ES2022",
      skipLibCheck: true,
    },
    include: ["src"],
  }, null, 2))
  const run = spawnSync(process.execPath, [vibeBin, "lint", "-p", "tsconfig.plain.json", "--pretty", "false"], {
    cwd: work,
    encoding: "utf8",
  })
  const out = run.stdout + run.stderr
  assert.notEqual(run.status, 0, "expected lint to report the TS2322 error")
  assert.match(out, /src\/app\.vibe\(8,14\): error TS2322/, out)
  assert.doesNotMatch(out, /TS1\d{3}/, `should not have syntax errors: ${out}`)
  assert.deepEqual(readdirSync(work).filter((f) => f.startsWith(".vibelang-tsconfig-")), [], "temp tsconfig should be cleaned up")
})
