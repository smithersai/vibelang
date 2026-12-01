import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { test } from "node:test"
import { createStarter, pinErrors, probeHttp, runKind, testCell, testCount, viteBuilt } from "./check-examples-packed-lib.mjs"

const root = fileURLToPath(new URL("../", import.meta.url))
const scratch = (t) => {
  const dir = mkdtempSync(join(tmpdir(), "vibelang-packed-test-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
const put = (dir, files) => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true })
    writeFileSync(join(dir, path), text)
  }
}

test("a project without a test script fails the Test column", () => {
  assert.equal(testCell(undefined, true, ""), "FAIL (no test script)")
})

test("a Vitest run that skips every test fails, and one that passes counts", () => {
  assert.equal(testCell("vitest run", true, " Test Files  1 skipped (1)\n      Tests  3 skipped (3)\n"), "FAIL (0 passed, 3 skipped)")
  assert.equal(testCell("vitest run", true, "      Tests  4 passed (4)\n"), "OK 4 passed")
  assert.equal(testCell("vitest run", false, "      Tests  3 passed | 1 failed (4)\n"), "FAIL 3 passed, 1 failed")
})

test("a test script that prints nothing countable fails", () => {
  assert.equal(testCell("node test/run.mjs", true, "done\n"), "FAIL (0 passed)")
})

test("node --test summaries and plain ok lines are counted", () => {
  assert.deepEqual(testCount("# tests 3\n# pass 2\n# fail 0\n# skipped 1\n"), { passed: 2, failed: 0, skipped: 1 })
  assert.equal(testCell("node test/restart.mjs", true, "ok parked\nok resumed\n"), "OK 2 passed")
})

test("a Node example with a start script but no output fixture is run, not skipped", () => {
  assert.equal(runKind({ name: "x", scripts: { build: "vibelang -p .", start: "node dist/missing.js", test: "vitest run" }, expectedOutput: false }), "start")
  assert.equal(runKind({ name: "x", scripts: { typecheck: "vibelang --noEmit", test: "vitest run" }, expectedOutput: false }), "tests-only")
  assert.equal(runKind({ name: "x", scripts: { build: "vite build", test: "vitest run" }, expectedOutput: false }), "vite")
})

test("the Vite build marker is read from the invocation's own output", () => {
  assert.equal(viteBuilt("vite v8 building for production...\n✓ built in 812ms\n"), true)
  assert.equal(viteBuilt(""), false)
})

// A server already on the default port must not answer for a project whose
// start command crashes.
test("the HTTP probe fails a crashing start even when another server answers", async (t) => {
  const other = createServer((request, response) => { response.statusCode = request.headers["content-length"] === "2" ? 400 : 201; response.end() })
  await new Promise((done) => other.listen(0, "127.0.0.1", done))
  t.after(() => other.close())
  const dir = scratch(t)
  put(dir, {
    "package.json": JSON.stringify({ type: "module", scripts: { start: "node crash.mjs" } }),
    "crash.mjs": `console.log("Listening soon"); process.exit(3)\n`
  })
  const { cell } = await probeHttp(dir, process.env, { startTimeout: 20_000 })
  assert.match(cell, /^FAIL \(start exited 3/)
})

test("the HTTP probe uses the package's start script and the port it logs", async (t) => {
  const dir = scratch(t)
  put(dir, {
    "package.json": JSON.stringify({ type: "module", scripts: { start: "node server.mjs" } }),
    "server.mjs": `import { createServer } from "node:http"
const server = createServer((request, response) => {
  let body = ""
  request.on("data", (chunk) => { body += chunk })
  request.on("end", () => { response.statusCode = JSON.parse(body).name ? 201 : 400; response.end() })
})
server.listen(Number(process.env.PORT), () => console.log("timestamp=x level=INFO message=\\"Listening on http://0.0.0.0:" + server.address().port + "\\""))
`
  })
  const { cell } = await probeHttp(dir, process.env, { startTimeout: 20_000 })
  assert.equal(cell, "OK (201, 400)")
})

test("the HTTP probe fails a start that listens on a port other than PORT", async (t) => {
  const dir = scratch(t)
  put(dir, {
    "package.json": JSON.stringify({ type: "module", scripts: { start: "node fixed.mjs" } }),
    "fixed.mjs": `import { createServer } from "node:http"
const server = createServer((request, response) => response.end())
server.listen(0, () => console.log("Listening on http://127.0.0.1:" + server.address().port))
`
  })
  const { cell } = await probeHttp(dir, process.env, { startTimeout: 20_000 })
  assert.match(cell, /^FAIL \(listened on \d+, not PORT \d+\)$/)
})

test("the HTTP probe bounds a request that never answers", async (t) => {
  const dir = scratch(t)
  put(dir, {
    "package.json": JSON.stringify({ type: "module", scripts: { start: "node hang.mjs" } }),
    "hang.mjs": `import { createServer } from "node:http"
const server = createServer(() => {})
server.listen(Number(process.env.PORT), () => console.log("Listening on http://127.0.0.1:" + server.address().port))
`
  })
  const started = Date.now()
  const { cell } = await probeHttp(dir, process.env, { startTimeout: 20_000, requestTimeout: 500 })
  assert.match(cell, /^FAIL \(no response: TimeoutError/)
  assert.ok(Date.now() - started < 15_000)
})

const pack = (dir, into) => {
  const result = spawnSync("npm", ["pack", dir, "--pack-destination", into, "--json", "--silent", "--ignore-scripts"], { encoding: "utf8" })
  assert.equal(result.status, 0, result.stderr)
  return join(into, JSON.parse(result.stdout)[0].filename)
}

test("the starter is created through the packed package's npm bin", async (t) => {
  const dir = scratch(t)
  const bin = `#!/usr/bin/env node\nimport { mkdirSync, writeFileSync } from "node:fs"\nmkdirSync(process.argv[2]); writeFileSync(process.argv[2] + "/made", "")\n`
  put(dir, {
    "good/package.json": JSON.stringify({ name: "create-vibelang", version: "0.0.0", type: "module", bin: { "create-vibelang": "bin/create.mjs" } }),
    "good/bin/create.mjs": bin,
    "bad/package.json": JSON.stringify({ name: "create-vibelang", version: "0.0.0", type: "module", bin: { "create-vibelang": "bin/missing.mjs" } }),
    "bad/bin/create.mjs": bin
  })
  const good = createStarter(pack(join(dir, "good"), dir), join(dir, "app-good"), false, dir, process.env)
  assert.ok(good.ok, good.output)
  readFileSync(join(dir, "app-good", "made"))
  const bad = createStarter(pack(join(dir, "bad"), dir), join(dir, "app-bad"), false, dir, process.env)
  assert.equal(bad.ok, false)
})

test("a scaffold pin the release does not ship is reported before tarballs replace it", () => {
  const versions = { vibelang: "0.0.16", "vibelang-runtime": "0.0.16", "vibelang-vite": "0.0.16" }
  assert.deepEqual(pinErrors({ dependencies: { effect: "4.1.6", "vibelang-runtime": "0.0.16" }, devDependencies: { vibelang: "0.0.16" } }, versions), [])
  assert.deepEqual(pinErrors({ dependencies: { "vibelang-runtime": "9.9.9" } }, versions), ["vibelang-runtime@9.9.9 (release ships 0.0.16)"])
})

test("each run of the checker writes its logs and report in its own directory", () => {
  const source = readFileSync(join(root, "scripts/check-examples-packed.mjs"), "utf8")
  assert.doesNotMatch(source, /readFileSync\(log, "utf8"\)/)
  assert.match(source, /mkdtempSync\(join\(logRoot, /)
  for (const name of ["createStarter", "pinErrors", "probeHttp", "runKind", "testCell", "viteBuilt"]) assert.match(source, new RegExp(`\\b${name}\\(`))
  assert.doesNotMatch(source, /package\/bin\/create-vibelang\.mjs/)
  assert.doesNotMatch(source, /127\.0\.0\.1:3000/)
})
