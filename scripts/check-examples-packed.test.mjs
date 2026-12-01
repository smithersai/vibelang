import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { fileURLToPath } from "node:url"
import { test } from "node:test"
import { createStarter, exampleRows, frontends, listedExamples, openRun, pinErrors, probeHttp, requiredTestCell, requiredTests, runKind, testCell, testCount, testsOnly, viteBuilt } from "./check-examples-packed-lib.mjs"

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

// "vitest run; vite build" exits with the build's status, so a failed test
// can reach testCell with a zero exit.
test("a suite that reports a failed test fails even when the script exits zero", () => {
  const output = "      Tests  1 passed | 1 failed (2)\nvite v8 building for production...\n✓ built in 812ms\n"
  assert.equal(testCell("vitest run; vite build", true, output), "FAIL 1 passed, 1 failed")
  assert.equal(testCell("node --test", true, "# pass 2\n# fail 1\n"), "FAIL 2 passed, 1 failed")
})

// One file passes its test and another fails while importing: Vitest reports
// the failed file only on its "Test Files" line, and the build after ";"
// still exits zero.
test("a Vitest file that fails to load fails the row even when every counted test passed", () => {
  const output = " FAIL  src/broken.test.ts [ src/broken.test.ts ]\nError: Cannot find module './missing'\n\n Test Files  1 failed | 1 passed (2)\n      Tests  1 passed (1)\nvite v8 building for production...\n✓ built in 812ms\n"
  assert.deepEqual(testCount(output), { passed: 1, failed: 1, skipped: 0 })
  assert.equal(testCell("vitest run; vite build", true, output), "FAIL 1 passed, 1 failed")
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
  assert.equal(runKind({ name: "alchemy-stack", scripts: { typecheck: "vibelang --noEmit", test: "vitest run" }, expectedOutput: false }), "tests-only")
  assert.equal(runKind({ name: "vue-vite", scripts: { build: "vite build", test: "vitest run" }, expectedOutput: false }), "vite")
})

// Only alchemy-stack is meant to have no run step; any other Node example
// that loses its start script must fail rather than become tests-only.
test("a Node example other than alchemy-stack without a start script fails", () => {
  assert.equal(runKind({ name: "hello", scripts: { build: "vibelang -p .", test: "vitest run" }, expectedOutput: false }), "missing-start")
  assert.equal(runKind({ name: "x", scripts: { typecheck: "vibelang --noEmit", test: "vitest run" }, expectedOutput: false }), "missing-start")
  assert.deepEqual([...testsOnly], ["alchemy-stack"])
})

// Only the listed frontend examples are judged by a production build; a Node
// example whose test script happens to run "vite build" still runs its start.
test("a Node example whose tests run a Vite build still runs its start command", () => {
  const scripts = { build: "vibelang -p .", test: "vitest run && vite build", start: "node dist/missing.js" }
  assert.equal(runKind({ name: "x", scripts, expectedOutput: false }), "start")
  assert.equal(runKind({ name: "x", scripts: { test: "vitest run && vite build" }, expectedOutput: false }), "missing-start")
  assert.equal(runKind({ name: "react-vite", scripts: { test: "vitest run" }, expectedOutput: false }), "vite")
})

test("each real example is run the way its kind needs", () => {
  const kinds = {}
  for (const name of readdirSync(join(root, "examples"), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name)) {
    const dir = join(root, "examples", name)
    const scripts = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).scripts ?? {}
    kinds[name] = runKind({ name, scripts, expectedOutput: existsSync(join(dir, "expected-output.txt")) })
  }
  for (const name of frontends) assert.equal(kinds[name], "vite", name)
  assert.equal(kinds["http-api"], "http")
  assert.equal(kinds["alchemy-stack"], "tests-only")
  for (const [name, kind] of Object.entries(kinds)) if (!frontends.has(name) && !["http-api", "alchemy-stack"].includes(name)) assert.equal(kind, "output", name)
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
  let requests = 0
  other.on("request", () => { requests++ })
  const dir = scratch(t)
  // The crashing start logs the other server's address, as a server left on
  // the default port would make it look, and exits.
  put(dir, {
    "package.json": JSON.stringify({ type: "module", scripts: { start: "node crash.mjs" } }),
    "crash.mjs": `console.log("Listening on http://127.0.0.1:${other.address().port}"); process.exit(3)\n`
  })
  const { cell } = await probeHttp(dir, process.env, { startTimeout: 20_000 })
  assert.match(cell, /^FAIL \(listened on \d+, not PORT \d+\)$|^FAIL \(start exited 3/)
  assert.equal(requests, 0)
})

test("the HTTP probe fails a start that crashes before listening", async (t) => {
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
// listen(0) may be handed the port the probe just released: bind again until it differs.
const listen = () => server.listen(0, () => {
  if (server.address().port === Number(process.env.PORT)) server.close(listen)
  else console.log("Listening on http://127.0.0.1:" + server.address().port)
})
listen()
`
  })
  const { cell } = await probeHttp(dir, process.env, { startTimeout: 20_000 })
  assert.match(cell, /^FAIL \(listened on \d+, not PORT \d+\)$/)
})

// The test's own deadline catches a hang; the request bound is read only from
// the timeout results, so a paused test process cannot fail a correct probe.
test("the HTTP probe bounds a request that never answers", { timeout: 120_000 }, async (t) => {
  const dir = scratch(t)
  put(dir, {
    "package.json": JSON.stringify({ type: "module", scripts: { start: "node hang.mjs" } }),
    "hang.mjs": `import { createServer } from "node:http"
const server = createServer(() => {})
server.listen(Number(process.env.PORT), () => console.log("Listening on http://127.0.0.1:" + server.address().port))
`
  })
  const { cell, requestMs } = await probeHttp(dir, process.env, { startTimeout: 20_000, requestTimeout: 500 })
  assert.match(cell, /^FAIL \(no response: TimeoutError, no response: TimeoutError\)$/)
  // Timers may fire a millisecond early, so two 500 ms bounds need not sum to 1000.
  assert.ok(requestMs >= 900, `requests took ${requestMs} ms`)
})

// The listening line arrives in two writes split inside the port number; the
// probe must wait for the whole line before reading the port.
test("the HTTP probe reads the port from a complete line when a write splits it", async (t) => {
  const dir = scratch(t)
  put(dir, {
    "package.json": JSON.stringify({ type: "module", scripts: { start: "node split.mjs" } }),
    "split.mjs": `import { createServer } from "node:http"
const server = createServer((request, response) => {
  let body = ""
  request.on("data", (chunk) => { body += chunk })
  request.on("end", () => { response.statusCode = JSON.parse(body).name ? 201 : 400; response.end() })
})
server.listen(Number(process.env.PORT), "127.0.0.1", () => {
  const line = "Listening on http://127.0.0.1:" + server.address().port + "\\n"
  process.stdout.write(line.slice(0, -4), () => setTimeout(() => process.stdout.write(line.slice(-4)), 300))
})
`
  })
  const { cell } = await probeHttp(dir, process.env, { startTimeout: 20_000 })
  assert.equal(cell, "OK (201, 400)")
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

// Two checker runs start at once under one log root; each must keep its own
// report.
test("concurrent runs write their reports to their own directories", async (t) => {
  const logRoot = scratch(t)
  const lib = new URL("./check-examples-packed-lib.mjs", import.meta.url).href
  const child = (name) => new Promise((done, failed) => {
    const script = `const { openRun } = await import(${JSON.stringify(lib)})
const run = openRun(${JSON.stringify(logRoot)})
await new Promise((wait) => setTimeout(wait, 200))
run.report("| ${name} |\\n")
console.log(run.dir)`
    const proc = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: ["ignore", "pipe", "inherit"] })
    let out = ""
    proc.stdout.on("data", (chunk) => { out += chunk })
    proc.on("exit", (code) => code === 0 ? done(out.trim()) : failed(new Error(`child ${name} exited ${code}`)))
  })
  const [first, second] = await Promise.all([child("first"), child("second")])
  assert.notEqual(first, second)
  assert.equal(readFileSync(join(first, "report.md"), "utf8"), "| first |\n")
  assert.equal(readFileSync(join(second, "report.md"), "utf8"), "| second |\n")
  assert.deepEqual(readdirSync(logRoot).sort(), [first, second].map((dir) => basename(dir)).sort())
})

test("the checker writes its report only through openRun and calls each decision", () => {
  const source = readFileSync(join(root, "scripts/check-examples-packed.mjs"), "utf8")
  assert.doesNotMatch(source, /readFileSync\(log, "utf8"\)/)
  assert.doesNotMatch(source, /report\.md"\)/)
  // Calls, not the import line, must name each decision.
  for (const name of ["createStarter", "exampleRows", "listedExamples", "openRun", "pinErrors", "probeHttp", "requiredTestCell", "runKind", "testCell", "viteBuilt"]) assert.match(source, new RegExp(`\\b${name}\\(`), name)
  assert.match(source, /requiredTestCell\(name, dir/)
  assert.match(source, /run\.report\(table\)/)
  assert.doesNotMatch(source, /package\/bin\/create-vibelang\.mjs/)
  assert.doesNotMatch(source, /127\.0\.0\.1:3000/)
})

// Deleting an example's manifest, or its whole directory, must leave a failed
// row under the name the README advertises.
test("an example the README lists but discovery cannot install fails by name", (t) => {
  const dir = scratch(t)
  put(dir, {
    "README.md": "| Example | Shows | Run it |\n| --- | --- | --- |\n| [hello](hello/) | x | y |\n| [users](users/) | x | y |\n| [gone](gone/) | x | y |\n",
    "hello/package.json": "{}",
    "users/src/main.vibe": "",
    "extra/package.json": "{}"
  })
  const listed = listedExamples(readFileSync(join(dir, "README.md"), "utf8"))
  assert.deepEqual(listed, ["hello", "users", "gone"])
  const { names, rows } = exampleRows(dir, listed)
  assert.deepEqual(names, ["hello"])
  assert.deepEqual(rows.map((row) => `${row.name}: ${row.install}`), [
    "extra: FAIL (not listed in examples/README.md)",
    "gone: FAIL (listed in examples/README.md, directory missing)",
    "users: FAIL (no package.json)"
  ])
})

test("the real README lists every example directory in this checkout", () => {
  const examples = join(root, "examples")
  const { rows } = exampleRows(examples, listedExamples(readFileSync(join(examples, "README.md"), "utf8")))
  // Rows for sibling-lane examples (agent-workflow, agent-loop) may be absent
  // until those lanes merge; nothing else may fail.
  assert.deepEqual(rows.filter((row) => !/directory missing/.test(row.install)), [])
})

// A smoke test in package.json cannot stand in for approval's restart test.
test("approval's row needs its restart test to exist and pass", (t) => {
  assert.deepEqual(requiredTests.approval, ["test/restart.mjs"])
  const dir = scratch(t)
  const ran = []
  const node = (file) => { ran.push(file); return { ok: true, output: "ok parked\nok resumed\n" } }
  assert.equal(requiredTestCell("approval", dir, node), "FAIL (no test/restart.mjs)")
  assert.deepEqual(ran, [])
  put(dir, { "test/restart.mjs": "" })
  assert.equal(requiredTestCell("approval", dir, node), "OK 2 passed (test/restart.mjs)")
  assert.deepEqual(ran, ["test/restart.mjs"])
  assert.equal(requiredTestCell("approval", dir, () => ({ ok: false, output: "ok parked\n" })), "FAIL 1 passed (test/restart.mjs)")
  assert.equal(requiredTestCell("hello", dir, node), undefined)
})

// Runs the checker's own entry point over release-shaped fixture tarballs and
// a fixture examples directory: one listed example is missing and one pins a
// version the release does not ship. Neither needs an install, and the row
// for each must reach the report.md in the run directory the checker prints.
test("the checker entry point writes its table to the run directory it prints", { timeout: 120_000 }, (t) => {
  const dir = scratch(t)
  const version = JSON.parse(readFileSync(join(root, "packages/compiler/package.json"), "utf8")).version
  const platform = process.platform === "win32" ? `@smthrs/cli-${process.platform}-${process.arch}` : `vibelang-${process.platform}-${process.arch}`
  mkdirSync(join(dir, "tarballs"))
  const packages = [platform, "vibelang", "vibelang-runtime", "vibelang-vite", "create-vibelang"].map((name) => {
    const source = join(dir, "src", name.replace("/", "-"))
    put(source, { "package.json": JSON.stringify({ name, version }), "bin/vibelang": "" })
    return { name, file: basename(pack(source, join(dir, "tarballs"))) }
  })
  writeFileSync(join(dir, "tarballs", "manifest.json"), JSON.stringify({ version, packages }))
  put(dir, {
    "examples/README.md": "| Example | Shows | Run it |\n| --- | --- | --- |\n| [old-pin](old-pin/) | x | y |\n| [gone](gone/) | x | y |\n",
    "examples/old-pin/package.json": JSON.stringify({ name: "old-pin", scripts: { test: "exit 0" }, devDependencies: { vibelang: "0.0.1" } })
  })
  const result = spawnSync(process.execPath, [join(root, "scripts/check-examples-packed.mjs"), "--tarballs", join(dir, "tarballs"), "--examples", join(dir, "examples"), "--log-root", join(dir, "logs"), "old-pin", "gone"], { encoding: "utf8", timeout: 100_000 })
  assert.equal(result.status, 1, result.stdout + result.stderr)
  const runDir = /logs and report in (.+)$/m.exec(result.stdout)?.[1]
  assert.ok(runDir?.startsWith(join(dir, "logs")), result.stdout)
  const report = readFileSync(join(runDir, "report.md"), "utf8")
  assert.match(report, /^\| gone \| FAIL \(listed in examples\/README\.md, directory missing\) \|/m)
  assert.match(report, new RegExp(`^\\| old-pin \\| FAIL \\(pins vibelang@0\\.0\\.1 \\(release ships ${version.replaceAll(".", "\\.")}\\)\\) \\|`, "m"))
})

// Repository release pins follow the compiler manifest: an example pinning an
// older vibelang would build with a compiler that predates its syntax.
test("every example pins the VibeLang packages at the compiler manifest's version", () => {
  const version = JSON.parse(readFileSync(join(root, "packages/compiler/package.json"), "utf8")).version
  const versions = { vibelang: version, "vibelang-runtime": version, "vibelang-vite": version }
  for (const entry of readdirSync(join(root, "examples"), { withFileTypes: true }).filter((entry) => entry.isDirectory())) {
    const manifest = JSON.parse(readFileSync(join(root, "examples", entry.name, "package.json"), "utf8"))
    assert.deepEqual(pinErrors(manifest, versions), [], entry.name)
  }
})
