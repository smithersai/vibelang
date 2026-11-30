// Discovery for AOT parity, checked without a compiler: the class of every real
// case, the classifier's rules over written cases, and the inventory report.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { after, test } from "node:test"
import { fileURLToPath } from "node:url"
import { casesDir, classifyAll, inventory, kinds, observations } from "./classify.mjs"
import { inventoryReport } from "./inventory.mjs"

const here = path.dirname(fileURLToPath(import.meta.url))
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "aot-classify-test-"))
after(() => fs.rmSync(scratch, { recursive: true, force: true }))

let roots = 0
// cases writes a cases directory from { case: { file: text } }.
function cases(tree) {
  const root = path.join(scratch, "cases-" + ++roots)
  fs.mkdirSync(root, { recursive: true })
  for (const [name, files] of Object.entries(tree)) {
    for (const [file, text] of Object.entries({ "tsconfig.json": "{}", ...files })) {
      fs.mkdirSync(path.dirname(path.join(root, name, file)), { recursive: true })
      if (text !== undefined) fs.writeFileSync(path.join(root, name, file), text)
    }
  }
  return root
}

// piped runs a command with stdout on a pipe that nobody reads for a while,
// which is how `| jq` behaves while jq starts.
function piped(command, argv, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, argv, { stdio: ["ignore", "pipe", "inherit"], env: { ...process.env, ...env } })
    const chunks = []
    child.on("error", reject)
    child.on("close", (code) => resolve({ code, stdout: Buffer.concat(chunks).toString("utf8") }))
    setTimeout(() => child.stdout.on("data", (chunk) => chunks.push(chunk)), 300)
  })
}

const sum = (counts) => Object.values(counts).reduce((total, count) => total + count, 0)

test("every real case has a class and an observation", () => {
  const records = classifyAll(casesDir)
  const counts = inventory(records)
  assert.equal(counts.unclassified, 0, "unclassified: " + records.filter((r) => r.kind === "unclassified").map((r) => r.name).join(", "))
  assert.ok(counts.wired > 0)
  assert.equal(counts.wired + counts.deferred + counts.inapplicable, counts.cases)
  assert.equal(counts.full, counts.wired + counts.deferred)
  assert.equal(sum(counts.byObservation), counts.cases)
  for (const record of records) {
    assert.ok(kinds[record.kind], record.name + ": " + record.kind)
    assert.ok(observations[record.observes], record.name + ": " + record.observes)
  }
  // Every pending file is counted, whatever the case would otherwise be.
  const pendingFiles = records.filter((record) => fs.existsSync(path.join(casesDir, record.name, "pending")))
  assert.deepEqual(pendingFiles.filter((record) => record.kind !== "normal-pending").map((record) => record.name), [])
  assert.equal(counts.byKind["normal-pending"] ?? 0, pendingFiles.length)
  assert.equal(sum(counts.pendingByKind), pendingFiles.length)
})

test("each branch of the harness's check() selects one class", () => {
  const records = classifyAll(cases({
    clean: { "main.vibe": "// expect-clean\n" },
    "clean-twin": { "main.vibe": "// expect-clean\n", "typescript/tsconfig.json": "{}" },
    custom: { "main.vibe": "console.log(1)\n", "run.mjs": "", "expected/stdout.txt": "1\n" },
    "not-a-case": { "tsconfig.json": undefined },
    pending: { "main.vibe": "console.log(1)\n", "expected/stdout.txt": "1\n", pending: "" },
    refused: { "main.vibe": "// expect: EK1001\n", "expected/stdout.txt": "" },
    result: { "lib.vibe": "// expect-result: 1\n" },
    stdout: { "main.ts": "console.log(1)\n", "expected/stdout.txt": "1\n" },
    twin: { "main.vibe": "export const a = 1\n", "typescript/tsconfig.json": "{}" },
  }))
  assert.deepEqual(records.map((record) => [record.name, record.kind, record.observes]), [
    ["clean", "compile-only", "acceptance"], ["clean-twin", "compile-only", "acceptance"],
    ["custom", "custom-runner", "runner"], ["pending", "normal-pending", "stdout"],
    ["refused", "expect-error", "refusal"], ["result", "expect-result", "result"],
    ["stdout", "direct-stdout", "stdout"], ["twin", "compile-only", "artifacts"],
  ])
  assert.equal(records.find((record) => record.name === "stdout").entry, "main.ts")
})

test("a pending file defers a case of any runnable or refusing class", () => {
  const records = classifyAll(cases({
    clean: { "main.vibe": "// expect-clean\n", pending: "" },
    custom: { "main.vibe": "", "run.mjs": "", pending: "" },
    refused: { "main.vibe": "// expect: EK1001\n", pending: "" },
    result: { "lib.vibe": "// expect-result: 1\n", pending: "" },
    stdout: { "main.vibe": "", "expected/stdout.txt": "", pending: "" },
  }))
  assert.deepEqual(records.map((record) => [record.name, record.kind, record.pendingKind, record.observes]), [
    ["clean", "compile-only", undefined, "acceptance"], ["custom", "normal-pending", "custom-runner", "runner"],
    ["refused", "normal-pending", "expect-error", "refusal"], ["result", "normal-pending", "expect-result", "result"],
    ["stdout", "normal-pending", "direct-stdout", "stdout"],
  ])
  const counts = inventory(records)
  assert.deepEqual([counts.wired, counts.deferred, counts.inapplicable], [0, 4, 1])
  assert.deepEqual(counts.pendingByKind, { "custom-runner": 1, "expect-error": 1, "expect-result": 1, "direct-stdout": 1 })
  // A pending case is not selected, so it carries no entry.
  assert.equal(records.find((record) => record.name === "stdout").entry, undefined)
})

test("a direct-stdout entry is a source that compiles to out/main.js", () => {
  const records = classifyAll(cases({
    module: { "main.mts": "console.log(1)\n", "expected/stdout.txt": "1\n" },
    vibex: { "main.vibex": "console.log(1)\n", "expected/stdout.txt": "1\n" },
  }))
  assert.deepEqual(records.map((record) => [record.name, record.kind, record.entry]), [
    ["module", "unclassified", undefined], ["vibex", "direct-stdout", "main.vibex"],
  ])
})

test("the inventory fails on a case with no class and on a corpus with nothing wired", () => {
  const odd = inventoryReport({ root: cases({ same: { "main.vibe": "", "expected/stdout.txt": "" }, odd: { "main.vibe": "" }, headless: { "lib.vibe": "", "expected/stdout.txt": "" } }) })
  assert.equal(odd.code, 1)
  assert.match(odd.text, /^FAIL  odd: unclassified case: nothing to run/m)
  assert.match(odd.text, /^FAIL  headless: unclassified case: direct-stdout case without a main source$/m)
  assert.match(odd.text, /^inventory: cases=3 wired=1 .* unclassified=2$/m)
  const unwired = inventoryReport({ root: cases({ clean: { "main.vibe": "// expect-clean\n" } }) })
  assert.equal(unwired.code, 1)
  assert.match(unwired.text, /^FAIL  discovery found no wired fixture$/m)
  assert.equal(inventoryReport({ root: cases({ same: { "main.vibe": "", "expected/stdout.txt": "" } }) }).code, 0)
  const empty = inventoryReport({ root: cases({}) })
  assert.equal(empty.code, 1)
  assert.match(empty.text, /^inventory: cases=0 wired=0 /m)
})

test("the report says whether anything runs under AOT, and what normal mode observes", () => {
  const root = cases({
    clean: { "main.vibe": "// expect-clean\n" },
    refused: { "main.vibe": "// expect: EK1001\n", pending: "" },
    stdout: { "main.vibe": "", "expected/stdout.txt": "" },
    twin: { "main.vibe": "", "typescript/tsconfig.json": "{}" },
  })
  const absent = inventoryReport({ root, runnerFile: path.join(root, "runner.mjs") })
  assert.equal(absent.code, 0)
  assert.match(absent.text, /^aot: no fixture runs under AOT from this tree: it has no aot-parity\/runner\.mjs/m)
  assert.match(absent.text, /^selection: 1 of 2 executable or error-judged fixtures are wired for a parity runner$/m)
  assert.match(absent.text, /^    1  normal-pending \(deferred\): .* \(expect-error 1\)$/m)
  assert.match(absent.text, /^    1  refusal \(runs nothing\): source validation: /m)
  assert.match(absent.text, /^    1  acceptance \(runs nothing\): source validation: /m)
  assert.match(absent.text, /^    1  artifacts \(runs nothing\): .*no runtime observation/m)
  assert.match(absent.text, /^    0  runner \(runs runner\): /m)
  const present = inventoryReport({ root, runnerFile: path.join(root, "stdout", "main.vibe") })
  assert.match(present.text, /^aot: this inventory runs nothing; aot-parity\/runner\.mjs runs the wired fixtures$/m)
  const report = JSON.parse(inventoryReport({ root, json: true, runnerFile: path.join(root, "runner.mjs") }).text)
  assert.equal(report.parityRunner, "absent")
  assert.deepEqual(report.counts.byObservation, { acceptance: 1, refusal: 1, stdout: 1, artifacts: 1 })
})

test("the JSON inventory reaches a slow pipe whole", async () => {
  const run = await piped(process.execPath, [path.join(here, "inventory.mjs"), "--json"])
  assert.equal(run.code, 0)
  assert.ok(run.stdout.length > 131_072, "the report must be larger than the pipe buffer that used to cut it")
  const report = JSON.parse(run.stdout)
  assert.equal(report.records.length, report.counts.cases)
  assert.deepEqual(report.counts, inventory(classifyAll(casesDir)))
  assert.equal(report.parityRunner, fs.existsSync(path.join(here, "runner.mjs")) ? "present" : "absent")
})

test("the JSON inventory survives a shell pipe into a consumer that reads late", { skip: process.platform === "win32" }, async () => {
  const consumer = "setTimeout(() => { let text = ''; process.stdin.on('data', (chunk) => text += chunk)" +
    ".on('end', () => { const report = JSON.parse(text); console.log(report.records.length + ' ' + report.counts.cases + ' ' + text.length) }) }, 300)"
  const run = await piped("sh", ["-c", '"$NODE" "$INVENTORY" --json | "$NODE" -e "$CONSUMER"'],
    { NODE: process.execPath, INVENTORY: path.join(here, "inventory.mjs"), CONSUMER: consumer })
  assert.equal(run.code, 0)
  const [records, counted, bytes] = run.stdout.trim().split(" ").map(Number)
  assert.equal(records, classifyAll(casesDir).length)
  assert.equal(counted, records)
  assert.ok(bytes > 131_072)
})

test("the inventory command refuses an option it does not know", async () => {
  const run = await piped(process.execPath, [path.join(here, "inventory.mjs"), "--jsno"])
  assert.equal(run.code, 2)
  assert.equal(run.stdout, "")
})
