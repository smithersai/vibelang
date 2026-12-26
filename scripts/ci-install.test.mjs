// The old workspace installer and graph forwarding belong to maintenance/0.0.x.
// Exercise the actual modular wrappers with no package manager or network.
import { test } from "node:test"
import assert from "node:assert/strict"
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { fileURLToPath } from "node:url"
import { spawnSync } from "node:child_process"

const source = path => new URL("../" + path, import.meta.url)
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "modular commands-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const dir of ["scripts", "site", "bin"]) mkdirSync(join(root, dir))
  copyFileSync(source("package.json"), join(root, "package.json"))
  for (const cmd of ["npm", "node", "npx"]) {
    writeFileSync(join(root, "bin", cmd), [
      "#!/bin/sh", 'echo "${0##*/} $*" >> "$LOG"',
      'if [ "$*" = "$FAIL" ]; then exit 7; fi',
      'if [ "${0##*/}" = npx ]; then exec sh -c "$5"; fi', "exit 0"
    ].join("\n"), { mode: 0o755 })
  }
  return (script, args = [], fail = "") => {
    const log = join(root, "calls")
    writeFileSync(log, "")
    copyFileSync(source("scripts/" + script), join(root, "scripts", script))
    const result = spawnSync("sh", [join(root, "scripts", script), ...args], {
      cwd: join(root, "site"), encoding: "utf8",
      env: { PATH: [join(root, "bin"), "/bin", "/usr/bin"].join(delimiter), LOG: log, FAIL: fail, NODE_TEST_VERSIONS: "24.24.0" }
    })
    return { ...result, calls: readFileSync(log, "utf8").trim().split("\n").filter(Boolean) }
  }
}

test("modular CI uses declared root scripts and stops on the first failure", t => {
  const run = fixture(t)
  const { scripts } = JSON.parse(readFileSync(source("package.json")))
  for (const name of ["setup", "test", "test:install", "docs:build"]) assert.ok(scripts[name])
  const steps = ["npm run setup", "npm test", "npm run test:install"]
  const all = run("ci.sh")
  assert.equal(all.status, 0, all.stderr)
  assert.deepEqual(all.calls, steps)
  assert.deepEqual(run("ci.sh", ["--prepare-only"]).calls, steps.slice(0, 1))
  for (const [i, step] of steps.entries()) {
    const failed = run("ci.sh", [], step.slice(4))
    assert.equal(failed.status, 7)
    assert.deepEqual(failed.calls, steps.slice(0, i + 1))
  }
})

test("version matrix reaches the compiler and docs dry runs use the modular build", t => {
  const run = fixture(t)
  const matrix = run("test-node-versions.sh")
  assert.equal(matrix.status, 0, matrix.stderr)
  assert.doesNotMatch(matrix.calls.join(" "), /packages\/runtime/)
  assert.deepEqual(matrix.calls.slice(-2), ["node --version", "npm test --prefix packages/compiler"])
  const docs = run("deploy-docs.sh", ["--dry-run"])
  assert.equal(docs.status, 0, docs.stderr)
  assert.deepEqual(docs.calls.slice(0, 2), ["npm run setup", "npm ci --prefix site"])
  assert.match(docs.calls[2], /^node --test scripts\/cloudflare-stack/)
  assert.deepEqual(docs.calls.slice(3), ["npm run docs:build"])
  assert.match(docs.stdout, /nothing deployed/)
})

test("the standalone benchmark uses existing scripts without graph preparation", t => {
  const run = fixture(t)
  const result = run("bench.sh")
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.calls[0], /^node scripts\/bench\/suites\/api-identity.bench.mjs --out /)
  assert.match(result.calls[1], /^node scripts\/bench\/report.mjs /)
  for (const call of result.calls) assert.ok(existsSync(source(call.split(" ")[1])))
})

test("standalone checks reference real paths and do not generate a retired migrate flow", t => {
  for (const file of ["docs/maintainers/api-identity.md", "scripts/spec-rule-judge/README.md"]) {
    const doc = readFileSync(source(file), "utf8")
    assert.doesNotMatch(doc, /\/\/:(?:api-identity-test|spec-rule-judge)/)
    const checks = [...doc.matchAll(/node --test (scripts\/[a-z0-9.-]+(?: scripts\/[a-z0-9.-]+)*)/g)]
    assert.ok(checks.length)
    for (const [, list] of checks) for (const path of list.split(" ")) assert.ok(existsSync(source(path)), path)
  }
  assert.ok(existsSync(source(".github/workflows/docs-production.yml")))
  const sync = spawnSync(process.execPath, [fileURLToPath(source("scripts/sync-api-identity.mjs")), "--check"], { encoding: "utf8" })
  assert.equal(sync.status, 0, sync.stderr)
  assert.match(sync.stderr, /maintenance checkout/)
  const root = mkdtempSync(join(tmpdir(), "modular sync-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, "scripts"))
  const script = join(root, "scripts/sync-api-identity.mjs")
  copyFileSync(source("scripts/sync-api-identity.mjs"), script)
  const write = spawnSync(process.execPath, [script, "--write"], { cwd: root, encoding: "utf8" })
  assert.equal(write.status, 2)
  assert.match(write.stderr, /maintenance checkout/)
  assert.ok(!existsSync(join(root, ".smithers")))
})
