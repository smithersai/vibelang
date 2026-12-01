// The compile cache keys on resolved package module format and records absent
// intermediate package.json files, and vibelang/register reports the actual
// CommonJS or ESM format emitted for a module. Adding or creating a
// package.json with "type": "module" never leaves a stale CommonJS cache hit.
import { strict as assert } from "node:assert"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const repo = fileURLToPath(new URL("../../../", import.meta.url))
const compiler = process.env.VIBELANG_BINARY || join(repo, "packages/compiler/native/vibelang")
const register = fileURLToPath(new URL("../register.mjs", import.meta.url))
const effect = realpathSync(join(process.env.EFFECT_NODE_MODULES || join(repo, "packages/runtime/node_modules"), "effect"))
const settle = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 120)

function setupFixture(t, { config, initialPackages = {} }) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "vibe-modfmt-cache-")))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, "node_modules"))
  symlinkSync(effect, join(root, "node_modules/effect"))
  symlinkSync(join(repo, "packages/runtime"), join(root, "node_modules/vibelang-runtime"))
  symlinkSync(join(repo, "packages/compiler"), join(root, "node_modules/vibelang"))
  mkdirSync(join(root, "src"), { recursive: true })
  writeFileSync(join(root, "tsconfig.json"), JSON.stringify({
    compilerOptions: { target: "ES2022", module: "NodeNext", moduleResolution: "NodeNext", strict: true, types: [], skipLibCheck: true },
    ...config
  }))
  writeFileSync(join(root, "src/helper.vibe"), "export effect function suffix() { return \"!\" }\n")
  writeFileSync(join(root, "src/lib.vibe"), "import { suffix } from \"./helper.vibe\"\nexport effect function greet() { return \"hi\" + try suffix() }\n")
  writeFileSync(join(root, "entry.mjs"), "import { greet } from \"./src/lib.vibe\"\nimport { Effect } from \"effect\"\nconsole.log(Effect.runSync(greet()))\n")
  for (const [rel, body] of Object.entries(initialPackages)) {
    writeFileSync(join(root, rel), JSON.stringify(body))
  }
  const cache = join(root, ".cache")
  const run = () => {
    const res = spawnSync(process.execPath, ["--import", register, "entry.mjs"], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, VIBELANG_BINARY: compiler, VIBELANG_PROJECT: "", VIBELANG_DISABLE_CACHE: "", VIBELANG_CACHE_DIR: cache, VIBELANG_REGISTER_DEBUG: "1" }
    })
    assert.ifError(res.error)
    return res
  }
  return { root, run }
}

test("vibelang/register runs CommonJS output and invalidates cache when type:module is added to package.json", (t) => {
  const { root, run } = setupFixture(t, {
    config: { files: ["src/lib.vibe", "src/helper.vibe"] },
    initialPackages: { "package.json": { name: "demo" } }
  })
  settle()
  const r1 = run()
  assert.equal(r1.status, 0, r1.stderr)
  assert.equal(r1.stdout.trim(), "hi!")
  assert.match(r1.stderr, /compiled .*tsconfig\.json/)

  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "demo", type: "module" }))
  settle()
  const r2 = run()
  assert.equal(r2.status, 0, r2.stderr)
  assert.equal(r2.stdout.trim(), "hi!")
  assert.match(r2.stderr, /compiled .*tsconfig\.json/)

  const r3 = run()
  assert.equal(r3.status, 0, r3.stderr)
  assert.equal(r3.stdout.trim(), "hi!")
  assert.match(r3.stderr, /from the cache/)
})

test("creating package.json with type:module where none existed invalidates cache", (t) => {
  const { root, run } = setupFixture(t, {
    config: { files: ["src/lib.vibe", "src/helper.vibe"] }
  })
  settle()
  const r1 = run()
  assert.equal(r1.status, 0, r1.stderr)
  assert.equal(r1.stdout.trim(), "hi!")

  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "demo", type: "module" }))
  settle()
  const r2 = run()
  assert.equal(r2.status, 0, r2.stderr)
  assert.equal(r2.stdout.trim(), "hi!")
  assert.match(r2.stderr, /compiled .*tsconfig\.json/)
})

test("creating a closer src/package.json with type:module invalidates cache even with explicit files list", (t) => {
  const { root, run } = setupFixture(t, {
    config: { files: ["src/lib.vibe", "src/helper.vibe"] },
    initialPackages: { "package.json": { name: "demo" } }
  })
  settle()
  const r1 = run()
  assert.equal(r1.status, 0, r1.stderr)
  assert.equal(r1.stdout.trim(), "hi!")

  writeFileSync(join(root, "src/package.json"), JSON.stringify({ type: "module" }))
  settle()
  const r2 = run()
  assert.equal(r2.status, 0, r2.stderr)
  assert.equal(r2.stdout.trim(), "hi!")
  assert.match(r2.stderr, /compiled .*tsconfig\.json/)
})

test("vibelang/register resolves extensionless relative imports from CommonJS .vibe modules", (t) => {
  const { root, run } = setupFixture(t, {
    config: { include: ["src/**/*.vibe"] },
    initialPackages: { "package.json": { name: "demo" } }
  })
  writeFileSync(join(root, "src/lib.vibe"), "import { suffix } from \"./helper\"\nexport effect function greet() { return \"hi\" + try suffix() }\n")
  settle()
  const res = run()
  assert.equal(res.status, 0, res.stderr)
  assert.equal(res.stdout.trim(), "hi!")
})

test("vibelang/register detects CommonJS export= even when string literals contain export/import lines", (t) => {
  const { root, run } = setupFixture(t, {
    config: { include: ["src/**/*.vibe"] },
    initialPackages: { "package.json": { name: "demo" } }
  })
  writeFileSync(join(root, "src/eq.vibe"), "const msg = `hello\nexport world`;\nexport = msg;\n")
  writeFileSync(join(root, "entry.mjs"), "import msg from \"./src/eq.vibe\"\nconsole.log(JSON.stringify(msg))\n")
  settle()
  const res = run()
  assert.equal(res.status, 0, res.stderr)
  assert.equal(res.stdout.trim(), JSON.stringify("hello\nexport world"))
})

test("packageModuleFormat honors UTF-8 BOM in package.json without spurious cache misses", (t) => {
  const { root, run } = setupFixture(t, {
    config: { files: ["src/lib.vibe", "src/helper.vibe"] }
  })
  writeFileSync(join(root, "package.json"), "\uFEFF" + JSON.stringify({ name: "demo", type: "module" }))
  settle()
  const r1 = run()
  assert.equal(r1.status, 0, r1.stderr)
  assert.equal(r1.stdout.trim(), "hi!")
  assert.match(r1.stderr, /compiled .*tsconfig\.json/)

  const r2 = run()
  assert.equal(r2.status, 0, r2.stderr)
  assert.equal(r2.stdout.trim(), "hi!")
  assert.match(r2.stderr, /from the cache/)
})
