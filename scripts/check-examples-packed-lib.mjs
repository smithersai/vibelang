// Decisions behind scripts/check-examples-packed.mjs, kept apart so
// scripts/check-examples-packed.test.mjs can drive each one without packing
// the toolchain: how a test run is counted, how a project is run, how the
// HTTP example is probed, how a starter is created and what its pins must be.
import { spawn, spawnSync } from "node:child_process"
import { mkdirSync, readFileSync } from "node:fs"
import { createServer } from "node:http"
import { join } from "node:path"

export const strip = (text) => text.replace(/\x1b\[[0-9;]*m/g, "")

// testCount reads a test script's summary. Vitest prints "Tests  N passed",
// node --test prints "# pass N", and a plain Node script prints one "ok …"
// line per passing check. A run with none of these counts nothing.
export function testCount(output) {
  let passed = 0, failed = 0, skipped = 0, seen = false
  const lines = strip(output).split("\n")
  for (const line of lines) {
    const vitest = /^\s*Tests\s+(.*)$/.exec(line)
    if (vitest) {
      seen = true
      passed += Number(/(\d+) passed/.exec(vitest[1])?.[1] ?? 0)
      failed += Number(/(\d+) failed/.exec(vitest[1])?.[1] ?? 0)
      skipped += Number(/(\d+) (?:skipped|todo)/.exec(vitest[1])?.[1] ?? 0)
      continue
    }
    const tap = /^# (pass|fail|skipped|todo) (\d+)$/.exec(line)
    if (tap) {
      seen = true
      if (tap[1] === "pass") passed += Number(tap[2])
      else if (tap[1] === "fail") failed += Number(tap[2])
      else skipped += Number(tap[2])
    }
  }
  if (!seen) passed = lines.filter((line) => /^ok\s/.test(line)).length
  return { passed, failed, skipped }
}

// testCell is the Test column. A project without a test script, or whose
// tests pass nothing, fails: every example must assert behavior.
export function testCell(script, ok, output) {
  if (!script) return "FAIL (no test script)"
  const { passed, failed, skipped } = testCount(output)
  const count = `${passed} passed${failed ? `, ${failed} failed` : ""}${skipped ? `, ${skipped} skipped` : ""}`
  if (!ok) return `FAIL ${count}`
  return passed === 0 ? `FAIL (${count})` : `OK ${count}`
}

// runKind decides how a project is run. Only a project that declares no start
// script and no production build is tests-only.
export function runKind({ name, scripts, expectedOutput }) {
  if (expectedOutput) return "output"
  if (name === "http-api") return "http"
  if (scripts.test?.includes("vite build") || /^vite build\b/.test(scripts.build ?? "")) return "vite"
  if (scripts.start) return "start"
  return "tests-only"
}

// viteBuilt says whether one invocation's captured output shows a Vite
// production build.
export const viteBuilt = (output) => /✓ built in|built in \d/.test(strip(output))

// freePort asks the system for a port no one is listening on.
const freePort = () => new Promise((found, failed) => {
  const server = createServer()
  server.on("error", failed)
  server.listen(0, "127.0.0.1", () => { const { port } = server.address(); server.close(() => found(port)) })
})

// probeHttp runs the project's own `bun run start` with PORT set to a free
// port, waits for that process to log "Listening on http://…:<port>" for that
// port, and posts one valid and one invalid user to it. Every request is bounded by a timeout, and the
// whole process group is killed afterwards.
export async function probeHttp(dir, env, { startTimeout = 60_000, requestTimeout = 5_000 } = {}) {
  const wanted = await freePort()
  const child = spawn("bun", ["run", "start"], { cwd: dir, env: { ...env, PORT: String(wanted) }, stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" })
  let output = ""
  let exited
  const listening = new Promise((found) => {
    const scan = (chunk) => {
      output += chunk
      const match = /Listening on http:\/\/[^\s"]*:(\d+)/.exec(strip(output))
      if (match) found(Number(match[1]))
    }
    child.stdout.on("data", scan)
    child.stderr.on("data", scan)
    child.on("exit", (code, signal) => { exited = `${code ?? signal}`; found(undefined) })
    child.on("error", (error) => { output += `\n${error.message}\n`; exited = "spawn error"; found(undefined) })
    setTimeout(() => found(undefined), startTimeout).unref()
  })
  const post = (port, body) => fetch(`http://127.0.0.1:${port}/users`, {
    method: "POST", headers: { "content-type": "application/json" }, body, signal: AbortSignal.timeout(requestTimeout)
  }).then((response) => response.status, (error) => `no response: ${error.name}`)
  try {
    const port = await listening
    if (port === undefined) return { cell: exited ? `FAIL (start exited ${exited} before listening)` : "FAIL (never listened)", output }
    if (port !== wanted) return { cell: `FAIL (listened on ${port}, not PORT ${wanted})`, output }
    const created = await post(port, JSON.stringify({ name: "Packed" }))
    const invalid = await post(port, "{}")
    output += `\nPOST /users on ${port} -> ${created}; invalid body -> ${invalid}\n`
    if (exited) return { cell: `FAIL (start exited ${exited})`, output }
    return { cell: created === 201 && invalid === 400 ? "OK (201, 400)" : `FAIL (${created}, ${invalid})`, output }
  } finally {
    try { process.kill(process.platform === "win32" ? child.pid : -child.pid, "SIGKILL") } catch {}
  }
}

// createStarter runs the packed create-vibelang through npm's bin resolution,
// the way `npm create vibelang` does, so a broken bin entry fails here.
export function createStarter(tarball, dir, ui, cwd, env) {
  const cache = join(cwd, "npm-cache")
  mkdirSync(cache, { recursive: true })
  const result = spawnSync("npm", ["exec", "--yes", `--package=${tarball}`, "--", "create-vibelang", dir, "--no-install", ...(ui ? ["--ui"] : [])], {
    cwd, env: { ...env, npm_config_cache: cache, npm_config_update_notifier: "false" }, encoding: "utf8", timeout: 300_000
  })
  return { ok: result.status === 0, output: (result.stdout ?? "") + (result.stderr ?? "") + (result.error ? `\n${result.error.message}\n` : "") }
}

// pinErrors lists each emitted dependency on a released package whose version
// is not the one the release ships.
export function pinErrors(manifest, versions) {
  const errors = []
  for (const section of ["dependencies", "devDependencies"]) {
    for (const [name, pinned] of Object.entries(manifest[section] ?? {})) {
      if (name in versions && pinned !== versions[name]) errors.push(`${name}@${pinned} (release ships ${versions[name]})`)
    }
  }
  return errors
}

export const readJson = (path) => JSON.parse(readFileSync(path, "utf8"))
