import { requireOrSkip } from "./prerequisites.mjs"
import { pastRacyWindow, tree } from "./cache-harness.mjs"
import { strict as assert } from "node:assert"
import { spawn, spawnSync } from "node:child_process"
import { once } from "node:events"
import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync,
  symlinkSync, writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { projectCache } from "../cache.mjs"
import { writeLoaderRecord } from "../project.mjs"

const repo = fileURLToPath(new URL("../../../", import.meta.url))
const register = fileURLToPath(new URL("../register.mjs", import.meta.url))
const native = process.env.VIBELANG_BINARY || join(repo, "typescript/built/local/tsc")
const effect = join(process.env.EFFECT_NODE_MODULES || join(repo, "experiments/node_modules"), "effect")
const fallbackEffect = join(repo, "packages/runtime/node_modules/effect")
const effectDir = existsSync(effect) ? effect : fallbackEffect
const runtime = join(repo, "packages/runtime")
const missing = [native, effectDir, join(runtime, "dist/index.js")].find((path) => !existsSync(path))
const skip = requireOrSkip(missing !== undefined && `run sh scripts/build-vibelang.sh first; missing ${missing}`)

const options = {
  target: "ES2022", module: "NodeNext", moduleResolution: "NodeNext", strict: true, types: [], skipLibCheck: true,
  allowImportingTsExtensions: true, rewriteRelativeImportExtensions: true, noEmit: true
}

const live = new Set()
const settle = () => pastRacyWindow([...live].flatMap(tree))

function writeTree(base, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(base, path)), { recursive: true })
    writeFileSync(join(base, path), text)
  }
}

// Recorder compiler with an optional small delay so concurrent children reliably
// overlap on the compile lock even on fast machines.
const recorder = (calls, delayMs = 0) => `import { appendFileSync } from "node:fs"
import { spawnSync } from "node:child_process"
appendFileSync(${JSON.stringify(calls)}, String(process.pid) + "\\n")
${delayMs > 0 ? `Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${delayMs})` : ""}
const status = spawnSync(${JSON.stringify(native)}, process.argv.slice(2), { stdio: "inherit" }).status ?? 1
process.exit(status)
`

async function staleRecordFixture(t, { delayMs = 200 } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "vibelang-cache-concurrency-")))
  live.add(root)
  t.after(() => { live.delete(root); rmSync(root, { recursive: true, force: true }) })
  const app = join(root, "app")
  mkdirSync(join(app, "node_modules"), { recursive: true })
  symlinkSync(realpathSync(effectDir), join(app, "node_modules/effect"))
  symlinkSync(runtime, join(app, "node_modules/vibelang-runtime"))
  const calls = join(root, "calls.jsonl")
  const compiler = join(root, "compiler.mjs")
  writeFileSync(compiler, recorder(calls, delayMs))
  const cache = join(root, "cache")
  writeTree(app, {
    "package.json": '{"name":"concurrency-fixture","private":true,"type":"module"}',
    "tsconfig.json": JSON.stringify({ compilerOptions: options, include: ["src/**/*"] }),
    "src/value.vibe": 'export const label = "v1"\n',
    "src/main.vibe": 'import { label } from "./value.vibe"\nexport const message = "hello-" + label\n',
    "src/entry.mjs": 'import { message } from "./main.vibe"\nconsole.log(message)\n'
  })
  await settle()
  // Commit a fresh loader record using the native compiler directly (not counting toward calls).
  const recorded = writeLoaderRecord({ project: join(app, "tsconfig.json"), root: app, compiler: native })
  assert.ok(recorded.modules >= 2, JSON.stringify(recorded))
  // Now make the loader record stale by editing src/value.vibe.
  writeFileSync(join(app, "src/value.vibe"), 'export const label = "v2"\n')
  await settle()

  const compiles = () => existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n").filter(Boolean).length : 0
  const baseEnv = (extra = {}) => ({
    ...process.env,
    VIBELANG_BINARY: compiler,
    VIBELANG_CACHE_DIR: cache,
    VIBELANG_PROJECT: "",
    VIBELANG_DISABLE_CACHE: "",
    VIBELANG_REGISTER_DEBUG: "1",
    ...extra
  })
  const start = (entry = "src/entry.mjs", env = {}) => {
    const child = spawn(process.execPath, ["--import", register, entry], {
      cwd: app, env: baseEnv(env)
    })
    let stdout = "", stderr = ""
    child.stdout.on("data", (d) => { stdout += d })
    child.stderr.on("data", (d) => { stderr += d })
    return once(child, "close").then(([status]) => ({ status, stdout, stderr }))
  }
  const run = (entry = "src/entry.mjs", env = {}) =>
    spawnSync(process.execPath, ["--import", register, entry], {
      cwd: app, encoding: "utf8", env: baseEnv(env)
    })

  return { root, app, cache, compiler, calls, compiles, start, run }
}

test("4 concurrent child processes on a stale loader record compile once and hit cache 3 times", { skip, timeout: 60_000 }, async (t) => {
  const { cache, compiles, start } = await staleRecordFixture(t, { delayMs: 250 })
  const results = await Promise.all(Array.from({ length: 4 }, () => start()))
  for (const r of results) {
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.stdout.trim(), "hello-v2")
  }
  assert.equal(compiles(), 1, `expected exactly 1 compile across 4 concurrent children, got ${compiles()}`)
  const compiledCount = results.filter((r) => /compiled .*tsconfig\.json in \d+ms/.test(r.stderr)).length
  const cacheHitCount = results.filter((r) => /tsconfig\.json from the cache in \d+ms/.test(r.stderr)).length
  assert.equal(compiledCount, 1, `expected 1 compile debug line, got ${compiledCount}:\n${results.map((r) => r.stderr).join("\n---\n")}`)
  assert.equal(cacheHitCount, 3, `expected 3 cache hit debug lines, got ${cacheHitCount}:\n${results.map((r) => r.stderr).join("\n---\n")}`)
  // No .lock or .tmp files left behind.
  assert.deepEqual(readdirSync(cache).filter((name) => !name.endsWith(".json")), [], "no lock or temp files left behind")
})

test("sequential children with distinct TMPDIRs spawned from a parent under vibelang/register hit cache after the first compile", { skip, timeout: 60_000 }, async (t) => {
  const { root, app, compiler, compiles } = await staleRecordFixture(t, { delayMs: 0 })
  const xdg = join(root, "xdg")
  mkdirSync(xdg)
  const parentScript = join(app, "src/parent.mjs")
  writeFileSync(parentScript, `import { spawnSync } from "node:child_process"
import { mkdtempSync } from "node:fs"
import { join } from "node:path"
const results = []
for (let i = 0; i < 3; i++) {
  const privateTmp = mkdtempSync(join(${JSON.stringify(root)}, "child-tmp-"))
  const privateXdg = mkdtempSync(join(${JSON.stringify(root)}, "child-xdg-"))
  const r = spawnSync(process.execPath, ["--import", ${JSON.stringify(register)}, "src/entry.mjs"], {
    cwd: ${JSON.stringify(app)},
    encoding: "utf8",
    env: {
      ...process.env,
      TMPDIR: privateTmp,
      TMP: privateTmp,
      TEMP: privateTmp,
      XDG_CACHE_HOME: privateXdg,
      VIBELANG_REGISTER_DEBUG: "1"
    }
  })
  results.push({ status: r.status, stdout: r.stdout.trim(), stderr: r.stderr })
}
console.log(JSON.stringify({ pinnedCacheDir: process.env.VIBELANG_CACHE_DIR, results }))
`)
  const parent = spawnSync(process.execPath, ["--import", register, parentScript], {
    cwd: app,
    encoding: "utf8",
    env: {
      ...process.env,
      VIBELANG_BINARY: compiler,
      VIBELANG_CACHE_DIR: "",
      VIBELANG_PROJECT: "",
      VIBELANG_DISABLE_CACHE: "",
      XDG_CACHE_HOME: xdg
    }
  })
  assert.equal(parent.status, 0, parent.stderr)
  const payload = JSON.parse(parent.stdout.trim().split("\n").at(-1))
  assert.equal(payload.pinnedCacheDir, join(xdg, "vibelang"), "parent register hook pins VIBELANG_CACHE_DIR")
  assert.equal(payload.results.length, 3)
  for (const child of payload.results) {
    assert.equal(child.status, 0, child.stderr)
    assert.equal(child.stdout, "hello-v2")
  }
  assert.equal(compiles(), 1, `expected 1 compile across 3 children with distinct TMPDIRs, got ${compiles()}`)
  assert.match(payload.results[0].stderr, /compiled .*tsconfig\.json in \d+ms/)
  assert.match(payload.results[1].stderr, /tsconfig\.json from the cache in \d+ms/)
  assert.match(payload.results[2].stderr, /tsconfig\.json from the cache in \d+ms/)
})

test("stale compile lock from a dead PID or expired timestamp is recovered automatically", { skip, timeout: 60_000 }, async (t) => {
  const { app, cache, compiler, compiles, run } = await staleRecordFixture(t, { delayMs: 0 })
  const store = projectCache({
    project: join(app, "tsconfig.json"),
    root: app,
    compiler,
    cache: { directory: cache },
    scope: "loader"
  })
  mkdirSync(cache, { recursive: true })
  // Create a lock owned by a dead child PID.
  const deadChild = spawnSync(process.execPath, ["-e", ""])
  writeFileSync(store.lockFile, JSON.stringify({ pid: deadChild.pid, ts: Date.now() }))
  const first = run()
  assert.equal(first.status, 0, first.stderr)
  assert.equal(first.stdout.trim(), "hello-v2")
  assert.equal(compiles(), 1)
  assert.equal(existsSync(store.lockFile), false, "lock file is cleaned up after compile")

  // Remove the cache entry and place a lock with our own live PID but an expired timestamp (>120s ago).
  rmSync(store.file, { force: true })
  writeFileSync(store.lockFile, JSON.stringify({ pid: process.pid, ts: Date.now() - 180_000 }))
  const second = run()
  assert.equal(second.status, 0, second.stderr)
  assert.equal(second.stdout.trim(), "hello-v2")
  assert.equal(compiles(), 2)
  assert.equal(existsSync(store.lockFile), false, "expired lock file is cleaned up")
})
