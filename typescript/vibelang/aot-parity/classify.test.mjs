// Discovery for AOT parity, checked without a compiler: the class of every real
// case, the classifier's rules over written cases, the inventory report, and
// the classifier's agreement with the text of ../harness.mjs.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { after, test } from "node:test"
import { fileURLToPath } from "node:url"
import { casesDir, classifyAll, compileAssertions, harnessReads, inventory, kinds, observations } from "./classify.mjs"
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

// functionText returns one top-level function of the harness, from its
// `function` line to the closing brace in the first column.
function functionText(source, name) {
  const start = source.search(new RegExp(`^(?:async )?function ${name}\\(`, "m"))
  const end = source.indexOf("\n}\n", start)
  assert.ok(start >= 0 && end > start, `harness.mjs has no top-level function ${name}: the classifier follows it, so reconcile classify.mjs`)
  return source.slice(start, end)
}

test("the classifier accounts for every header and case file the harness reads", () => {
  const source = fs.readFileSync(path.join(here, "..", "harness.mjs"), "utf8")
  const text = ["readHeaders", "uncheckedExpectations", "readPending", "check"].map((name) => functionText(source, name)).join("\n")
  // Header names as the harness spells them in strings and, with `\/`, in patterns.
  const headers = new Set(text.replaceAll("\\/", "/").match(/\/\/ expect(?:-[a-z]+)*/g))
  const files = new Set()
  const parts = (list) => [...list.matchAll(/"([^"]+)"/g)].map((match) => match[1])
  // path.join(dir, "expected", "stdout.txt") and path.join(expectedDir, "stdout.txt"), literal segments only.
  for (const [, base, list] of text.matchAll(/path\.join\((dir|expectedDir)((?:, "[^"]+")+)\)/g)) {
    files.add([...(base === "expectedDir" ? ["expected"] : []), ...parts(list)].join("/"))
  }
  // The names check() and uncheckedExpectations() single out among the files of expected/.
  for (const [, name] of text.matchAll(/\bfile === "([^"]+)"/g)) files.add("expected/" + name)
  const hint = "harness.mjs and aot-parity/classify.mjs disagree on what a case holds: classify the new input, then update harnessReads"
  assert.deepEqual([...headers].sort(), harnessReads.headers, hint)
  assert.deepEqual([...files].sort(), harnessReads.files, hint)
  // check() still decides in the order the classifier assumes: codes, errors, emitted files, twin, clean, run.
  const check = functionText(source, "check")
  const order = ["diagnosticsFile)", "messagesFile)", "if (headers.codes) {\n    const want", "if (errors.length > 0)", "of expectedFiles",
    "checkDeclarationIdentity(dir, commands)", "if (headers.clean &&", 'commands.run("node", [entry]'].map((mark) => check.indexOf(mark))
  assert.ok(order.every((at) => at >= 0), "check() lost a step the classifier follows: " + order.join(" "))
  assert.deepEqual(order, [...order].sort((a, b) => a - b), "check() reordered its steps: reconcile classify.mjs")
})

test("every real case has a class, an observation and its compile-time assertions", () => {
  const records = classifyAll(casesDir)
  const counts = inventory(records)
  assert.equal(counts.unclassified, 0, "unclassified: " + records.filter((r) => r.kind === "unclassified").map((r) => r.name).join(", "))
  assert.ok(counts.wired > 0)
  assert.equal(counts.wired + counts.deferred + counts.noRuntime, counts.cases)
  assert.equal(counts.full, counts.wired + counts.deferred)
  assert.equal(sum(counts.byObservation), counts.cases)
  for (const record of records) {
    assert.ok(kinds[record.kind], record.name + ": " + record.kind)
    assert.ok(observations[record.observes], record.name + ": " + record.observes)
    for (const flag of record.compile) assert.ok(compileAssertions[flag], record.name + ": " + flag)
    // Whatever runs, the compile is judged: it must refuse or it must accept.
    const verdicts = record.compile.filter((flag) => flag === "refusal" || flag === "acceptance")
    assert.equal(verdicts.length, 1, record.name + ": " + record.compile.join(" "))
    // A case that runs nothing is one the compile decides, and no other kind is.
    const kind = record.pendingKind ?? record.kind
    assert.equal(record.observes === "none", kind === "expect-error" || kind === "compile-only", record.name)
    assert.equal(record.compile.includes("refusal"), kind === "expect-error", record.name)
  }
  assert.equal((counts.byCompile.refusal ?? 0) + (counts.byCompile.acceptance ?? 0), counts.cases)
  // Every wired case must compile cleanly before it runs, and only a wired case carries an entry.
  assert.equal(counts.wiredCompile.acceptance, counts.wired)
  assert.equal(records.filter((record) => record.entry !== undefined).length, counts.wired)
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
    "custom-result": { "main.vibe": "// expect-result: 1\n", "run.mjs": "" },
    "not-a-case": { "tsconfig.json": undefined },
    pending: { "main.vibe": "console.log(1)\n", "expected/stdout.txt": "1\n", pending: "" },
    refused: { "main.vibe": "// expect: EK1001\n" },
    result: { "lib.vibe": "// expect-result: 1\n" },
    stdout: { "main.ts": "console.log(1)\n", "expected/stdout.txt": "1\n" },
    twin: { "main.vibe": "export const a = 1\n", "typescript/tsconfig.json": "{}" },
  }))
  assert.deepEqual(records.map((record) => [record.name, record.kind, record.observes, record.compile.join(" ")]), [
    ["clean", "compile-only", "none", "acceptance"], ["clean-twin", "compile-only", "none", "acceptance declarations"],
    ["custom", "custom-runner", "runner", "acceptance"], ["custom-result", "custom-runner", "runner", "acceptance"],
    ["pending", "normal-pending", "stdout", "acceptance"],
    ["refused", "expect-error", "none", "refusal"], ["result", "expect-result", "result", "acceptance"],
    ["stdout", "direct-stdout", "stdout", "acceptance"], ["twin", "compile-only", "none", "acceptance declarations"],
  ])
  assert.equal(records.find((record) => record.name === "stdout").entry, "main.ts")
})

test("a case that runs keeps every compile-time assertion check() makes first", () => {
  const pins = { "expected/diagnostics.txt": "main.vibe(1,1): warning EK1\n", "expected/messages.txt": "text\n" }
  const records = classifyAll(cases({
    custom: { "main.vibe": "", "run.mjs": "", "expected/stdout.txt": "", "expected/main.d.ts": "", "typescript/tsconfig.json": "{}" },
    // A file below a directory of expected/ is compared with out/ too, one named stdout.txt included.
    nested: { "main.vibe": "", "expected/stdout.txt": "", "expected/nested/stdout.txt": "" },
    refused: { "main.vibe": "// expect: EK1001\n", ...pins },
    result: { "lib.vibe": "// expect-result: 1\n", ...pins },
    stdout: { "main.vibe": "", "expected/stdout.txt": "", ...pins, "expected/main.js": "", "typescript/tsconfig.json": "{}" },
    twin: { "main.vibe": "", "typescript/tsconfig.json": "{}", "expected/main.d.ts": "", ...pins },
  }))
  assert.deepEqual(records.map((record) => [record.name, record.kind, record.compile.join(" ")]), [
    ["custom", "custom-runner", "acceptance emitted declarations"],
    ["nested", "direct-stdout", "acceptance emitted"],
    ["refused", "expect-error", "diagnostics messages refusal"],
    ["result", "expect-result", "diagnostics messages acceptance"],
    ["stdout", "direct-stdout", "diagnostics messages acceptance emitted declarations"],
    ["twin", "compile-only", "diagnostics messages acceptance emitted declarations"],
  ])
  const counts = inventory(records)
  assert.deepEqual(counts.byCompile, { acceptance: 5, emitted: 4, declarations: 3, diagnostics: 4, messages: 4, refusal: 1 })
  // What a parity runner that compares stdout alone would leave unchecked on the fixtures it selects.
  assert.deepEqual(counts.wiredCompile, { acceptance: 2, emitted: 2, diagnostics: 1, messages: 1, declarations: 1 })
})

test("a pending file defers a case of any class, and its assertions stay on the record", () => {
  const records = classifyAll(cases({
    clean: { "main.vibe": "// expect-clean\n", "expected/diagnostics.txt": "", pending: "" },
    custom: { "main.vibe": "", "run.mjs": "", "expected/stdout.txt": "", pending: "" },
    refused: { "main.vibe": "// expect: EK1001\n", pending: "" },
    result: { "lib.vibe": "// expect-result: 1\n", pending: "" },
    stdout: { "main.vibe": "", "expected/stdout.txt": "", pending: "" },
    twin: { "main.vibe": "", "typescript/tsconfig.json": "{}", pending: "" },
  }))
  assert.deepEqual(records.map((record) => [record.name, record.kind, record.pendingKind, record.observes, record.compile.join(" ")]), [
    ["clean", "normal-pending", "compile-only", "none", "diagnostics acceptance"],
    ["custom", "normal-pending", "custom-runner", "runner", "acceptance"],
    ["refused", "normal-pending", "expect-error", "none", "refusal"],
    ["result", "normal-pending", "expect-result", "result", "acceptance"],
    ["stdout", "normal-pending", "direct-stdout", "stdout", "acceptance"],
    ["twin", "normal-pending", "compile-only", "none", "acceptance declarations"],
  ])
  const counts = inventory(records)
  assert.deepEqual([counts.wired, counts.deferred, counts.noRuntime], [0, 6, 0])
  assert.deepEqual(counts.pendingByKind, { "compile-only": 2, "custom-runner": 1, "expect-error": 1, "expect-result": 1, "direct-stdout": 1 })
  // A pending case is not selected: it carries no entry and counts for no wired assertion.
  assert.equal(records.find((record) => record.name === "stdout").entry, undefined)
  assert.deepEqual(counts.wiredCompile, {})
})

test("a case the harness rejects or cannot pass has no class, pending or not", () => {
  const rejected = {
    "clean-and-codes": { "a.vibe": "// expect-clean\n", "b.vibe": "// expect: EK1001\n" },
    "codes-emitted": { "main.vibe": "// expect: EK1001\n", "expected/main.js": "" },
    "codes-result": { "main.vibe": "// expect: EK1001\n// expect-result: 1\n" },
    "codes-runner": { "main.vibe": "// expect: EK1001\n", "run.mjs": "" },
    "codes-stdout": { "main.vibe": "// expect: EK1001\n", "expected/stdout.txt": "" },
    "codes-twin": { "main.vibe": "// expect: EK1001\n", "typescript/tsconfig.json": "{}" },
    "emitted-only": { "main.vibe": "", "expected/main.js": "" },
    "empty-codes": { "main.vibe": "// expect:\n" },
    "result-not-json": { "main.vibe": "// expect-result: {\n" },
    "runner-alone": { "main.vibe": "// expect-clean\n", "run.mjs": "" },
  }
  const names = Object.keys(rejected)
  for (const pending of [undefined, ""]) {
    const tree = Object.fromEntries(names.map((name) => [name, { ...rejected[name], pending }]))
    const report = inventoryReport({ root: cases({ ...tree, stdout: { "main.vibe": "", "expected/stdout.txt": "" } }) })
    assert.equal(report.code, 1)
    for (const name of names) assert.match(report.text, new RegExp(`^FAIL  ${name}: unclassified case: `, "m"))
    assert.match(report.text, new RegExp(`^inventory: cases=${names.length + 1} wired=1 .* unclassified=${names.length}$`, "m"))
  }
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

test("the report says whether anything runs under AOT, and what normal mode observes and asserts", () => {
  const root = cases({
    clean: { "main.vibe": "// expect-clean\n" },
    refused: { "main.vibe": "// expect: EK1001\n", pending: "" },
    stdout: { "main.vibe": "", "expected/stdout.txt": "", "expected/diagnostics.txt": "" },
    twin: { "main.vibe": "", "typescript/tsconfig.json": "{}" },
  })
  const absent = inventoryReport({ root, runnerFile: path.join(root, "runner.mjs") })
  assert.equal(absent.code, 0)
  assert.match(absent.text, /^aot: no fixture runs under AOT from this tree: it has no aot-parity\/runner\.mjs/m)
  assert.match(absent.text, /^selection: 1 of 2 executable or error-judged fixtures are wired for a parity runner$/m)
  assert.match(absent.text, /^    1  normal-pending \(deferred\): .* \(expect-error 1\)$/m)
  // Nothing runs for the clean and twin cases, and the report still holds an AOT build to their compile.
  assert.match(absent.text, /^inventory: .* no-runtime=2 unclassified=0$/m)
  assert.match(absent.text, /^    2  compile-only \(no-runtime\): .* an AOT build must still satisfy the case's compile-time assertions/m)
  assert.doesNotMatch(absent.text, /inapplicable/)
  assert.match(absent.text, /^    3  none \(runs nothing\): no runtime observation; /m)
  assert.match(absent.text, /^    0  runner \(runs runner\): /m)
  assert.match(absent.text, /^    1  diagnostics \(1 wired\): /m)
  assert.match(absent.text, /^    1  refusal \(0 wired\): /m)
  assert.match(absent.text, /^    3  acceptance \(1 wired\): the compile reports no error$/m)
  assert.match(absent.text, /^    0  emitted \(0 wired\): /m)
  assert.match(absent.text, /^    1  declarations \(0 wired\): /m)
  const present = inventoryReport({ root, runnerFile: path.join(root, "stdout", "main.vibe") })
  assert.match(present.text, /^aot: this inventory runs nothing; aot-parity\/runner\.mjs runs the wired fixtures$/m)
  const report = JSON.parse(inventoryReport({ root, json: true, runnerFile: path.join(root, "runner.mjs") }).text)
  assert.equal(report.parityRunner, "absent")
  assert.deepEqual(report.counts.byObservation, { none: 3, stdout: 1 })
  assert.deepEqual(report.counts.byCompile, { acceptance: 3, refusal: 1, diagnostics: 1, declarations: 1 })
  assert.deepEqual(report.records.find((record) => record.name === "stdout").compile, ["diagnostics", "acceptance"])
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
