// Decisions behind scripts/check-examples-packed.mjs, kept apart so
// scripts/check-examples-packed.test.mjs can drive each one without packing
// the toolchain: how a test run is counted, how a project is run, how the
// HTTP example is probed, how a starter is created and what its pins must be.
import { spawn, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { join } from "node:path"

export const strip = (text) => text.replace(/\x1b\[[0-9;]*m/g, "")

// testCount reads a test script's summary. Vitest prints "Tests  N passed",
// and a file that fails to load shows only on its "Test Files  N failed"
// line, so the failed count is at least the number of failed files.
// node --test prints "# pass N", and a plain Node script prints one "ok …"
// line per passing check. A run with none of these counts nothing.
export function testCount(output) {
  let passed = 0, failed = 0, skipped = 0, failedFiles = 0, seen = false
  const lines = strip(output).split("\n")
  for (const line of lines) {
    const files = /^\s*Test Files\s+(.*)$/.exec(line)
    if (files) {
      seen = true
      failedFiles += Number(/(\d+) failed/.exec(files[1])?.[1] ?? 0)
      continue
    }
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
  return { passed, failed: Math.max(failed, failedFiles), skipped }
}

// testCell is the Test column. A project without a test script, whose tests
// pass nothing, or that reports any failed test fails, even when its script
// exits zero ("vitest run; vite build" exits with the build's status).
export function testCell(script, ok, output) {
  if (!script) return "FAIL (no test script)"
  const { passed, failed, skipped } = testCount(output)
  const count = `${passed} passed${failed ? `, ${failed} failed` : ""}${skipped ? `, ${skipped} skipped` : ""}`
  if (!ok || failed > 0) return `FAIL ${count}`
  return passed === 0 ? `FAIL (${count})` : `OK ${count}`
}

// requiredTests names test files a project must pass on their own, whatever
// its test script runs: approval's row is green only when a parked release
// survives a process restart.
export const requiredTests = { approval: ["test/restart.mjs"] }

// requiredTestCell runs each of a project's required test files with
// `node(file)` and returns its Test cell, or undefined when none is required.
export function requiredTestCell(name, dir, node) {
  const cells = []
  for (const file of requiredTests[name] ?? []) {
    if (!existsSync(join(dir, file))) return `FAIL (no ${file})`
    const result = node(file)
    cells.push(`${testCell(file, result.ok, result.output)} (${file})`)
  }
  return cells.length ? cells.join("; ") : undefined
}

// testsOnly names the projects meant to have no run step: alchemy-stack
// deploys to Cloudflare, so it is only type-checked and tested.
export const testsOnly = new Set(["alchemy-stack"])

// frontends names the browser examples, which are run by their production
// build. Every other project runs its start command, so a Node example whose
// tests happen to run "vite build" still has its start checked.
export const frontends = new Set(["effect-ui-domains", "effect-ui-snake", "effect-ui-uploads", "foldkit-app", "react-vite", "svelte-vite", "vue-vite"])

// runKind decides how a project is run. A project with no start script and
// no output fixture fails unless it is a frontend or in testsOnly.
export function runKind({ name, scripts, expectedOutput }) {
  if (expectedOutput) return "output"
  if (name === "http-api") return "http"
  if (frontends.has(name)) return "vite"
  if (scripts.start) return "start"
  return testsOnly.has(name) ? "tests-only" : "missing-start"
}

// listedExamples reads the example names examples/README.md's table links.
export const listedExamples = (readme) =>
  [...readme.matchAll(/^\| \[([^\]]+)\]\(\1\/\) \|/gm)].map((match) => match[1])

// exampleRows compares the directories under `dir` with the README's list.
// It returns the names to check and a failed row for each listed example
// without a directory or package.json, and each directory the README omits.
export function exampleRows(dir, listed) {
  const present = readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name)
  const failed = (name, why) => ({ name, install: `FAIL (${why})`, build: "-", test: "-", run: "-" })
  const rows = [], names = []
  for (const name of [...new Set([...present, ...listed])].sort()) {
    if (!listed.includes(name)) rows.push(failed(name, "not listed in examples/README.md"))
    else if (!present.includes(name)) rows.push(failed(name, "listed in examples/README.md, directory missing"))
    else if (!existsSync(join(dir, name, "package.json"))) rows.push(failed(name, "no package.json"))
    else names.push(name)
  }
  return { names, rows }
}

// openRun makes this invocation's own log and report directory under logRoot.
export function openRun(logRoot) {
  mkdirSync(logRoot, { recursive: true })
  const dir = mkdtempSync(join(logRoot, `${new Date().toISOString().replace(/[:.]/g, "-")}-${process.pid}-`))
  return { dir, report: (table) => writeFileSync(join(dir, "report.md"), table) }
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
// port, waits for that process to log a complete "Listening on http://…:<port>"
// line, and posts one valid and one invalid user to that port. Every request
// is bounded by a timeout; requestMs is the time from readiness to the last
// answer. The whole process group is killed afterwards.
export async function probeHttp(dir, env, { startTimeout = 60_000, requestTimeout = 5_000 } = {}) {
  const wanted = await freePort()
  const child = spawn("bun", ["run", "start"], { cwd: dir, env: { ...env, PORT: String(wanted) }, stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" })
  let output = ""
  let exited
  const listening = new Promise((found) => {
    const partial = { stdout: "", stderr: "" }
    // Only complete lines are read, so a write that splits the port number
    // cannot resolve readiness with its first digits.
    const scan = (stream) => (chunk) => {
      output += chunk
      const lines = (partial[stream] + chunk).split("\n")
      partial[stream] = lines.pop()
      for (const line of lines) {
        const match = /Listening on http:\/\/[^\s"]*:(\d+)/.exec(strip(line))
        if (match) return found(Number(match[1]))
      }
    }
    child.stdout.setEncoding("utf8").on("data", scan("stdout"))
    child.stderr.setEncoding("utf8").on("data", scan("stderr"))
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
    const ready = Date.now()
    const created = await post(port, JSON.stringify({ name: "Packed" }))
    const invalid = await post(port, "{}")
    const requestMs = Date.now() - ready
    output += `\nPOST /users on ${port} -> ${created}; invalid body -> ${invalid} (${requestMs} ms)\n`
    if (exited) return { cell: `FAIL (start exited ${exited})`, output, requestMs }
    return { cell: created === 201 && invalid === 400 ? "OK (201, 400)" : `FAIL (${created}, ${invalid})`, output, requestMs }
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
