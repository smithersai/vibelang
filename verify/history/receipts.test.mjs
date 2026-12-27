import assert from "node:assert/strict"
import { existsSync, linkSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import test from "node:test"
import { archive, proofTraces, scratch } from "./archive.mjs"

const load = archive(".smithers/flows/migrate/lib", ["diagnostics", "util"])
const { chunkCommands, chunkedRunner, durableWrite, quote, readJson, run, writeJson } = await load("util")
const { assertFinished } = await load("diagnostics")
const posix = { skip: process.platform === "win32" && "historical helper requires POSIX bash or directory fsync" }
const traces = proofTraces()

test("#532 durable receipts replace the directory entry, preserving hard-linked snapshots", posix, t => {
  const { root, write } = scratch(t)
  const file = write("verify.json", { revision: 0 })
  const observed = []
  for (let revision = 1; revision <= 32; revision++) {
    const previous = join(root, "snapshot-" + revision)
    linkSync(file, previous)
    if (revision % 3 === 0) {
      assert.throws(() => durableWrite(file, {}), { code: "ERR_INVALID_ARG_TYPE" })
      assert.deepEqual(readJson(file), readJson(previous))
    } else {
      const next = { revision, label: "雪".repeat(revision) }
      writeJson(file, next)
      assert.deepEqual(readJson(file), next)
      assert.notEqual(readJson(previous).revision, revision)
    }
    observed.push(readJson(file).revision)
  }
  write("held/record", "keep")
  assert.throws(() => writeJson(join(root, "held"), { revision: 33 }))
  assert.equal(readFileSync(join(root, "held/record"), "utf8"), "keep")
  assert.deepEqual(readdirSync(root).filter(name => name.endsWith(".migrate-tmp")), [])
  assert.deepEqual(observed, traces.receipts)
})

test("#538 escaped UTF-8 byte limits preserve every argument and retain the first failing status", posix, async t => {
  const { root, write } = scratch(t)
  const script = write("observe args.mjs", [
    'import { appendFileSync } from "node:fs"',
    'const files = process.argv.slice(2)',
    'appendFileSync("seen.jsonl", JSON.stringify(files) + "\\n")',
    'console.log("chunk", files[0].slice(0, 1))',
    'process.exitCode = Number(files[0][0])'
  ].join("\n"))
  const prefix = [process.execPath, script]
  const args = ["7", "3", "0"].map(code => code + " it's 雪".repeat(3400))
  const commands = chunkCommands(prefix, args)
  assert.equal(commands.length, 3)
  for (const command of commands) assert.ok(Buffer.byteLength(command) <= 65536)
  const log = join(root, "parts.log")
  const runner = chunkedRunner(log)
  const status = await runner(prefix, args, root)
  assert.equal(status, 7)
  assert.equal(status, traces.firstFailure)
  assert.equal(await runner(prefix, [], root), 0)
  const seen = readFileSync(join(root, "seen.jsonl"), "utf8").trim().split("\n").map(row => JSON.parse(row))
  assert.deepEqual(seen.flat(), args)
  for (const [index, code] of [7, 3, 0].entries()) {
    const receipt = readFileSync(log + ".part-" + (index + 1), "utf8")
    assert.ok(receipt.includes("# exit " + code + " "))
    assert.ok(readFileSync(log, "utf8").includes(receipt))
  }
  assert.equal(existsSync(log + ".part-4"), false)
})

test("formatter chunk boundaries use byte counts even when quoting expands an argument", () => {
  const observed = []
  for (let width = 1; width <= 32; width++) {
    const files = ["雪", "'", "a", "é", "😀"].map(token => token.repeat(width))
    // Each file fits alone. Include the quote marks, escaping and leading space.
    const command = ["fmt"]
    const limit = 8 + 4 * width
    const chunks = chunkCommands(command, files, limit)
    const lengths = chunks.map(chunk => Buffer.byteLength(chunk))
    assert.ok(lengths.every(size => size <= limit))
    assert.equal(chunks.map(chunk => chunk.slice(5)).join(""), files.map(name => " " + quote(name)).join(""))
    observed.push(lengths)
  }
  assert.deepEqual(observed, traces.chunks)
})

test("the process observer receives split UTF-8 progress before completion and keeps the diagnostic log", posix, async t => {
  const { root, write } = scratch(t)
  const script = write("progress.mjs", [
    'import { existsSync } from "node:fs"',
    'import { setTimeout } from "node:timers/promises"',
    'const bytes = Buffer.from("雪😀")',
    'for (const byte of bytes) {',
    '  process.stdout.write(Buffer.of(byte))',
    '  process.stderr.write(Buffer.of(byte))',
    '  await setTimeout(5)',
    '}',
    'for (let i = 0; i < 500 && !existsSync("ack"); i++) await setTimeout(10)',
    'if (!existsSync("ack")) process.exitCode = 1'
  ].join("\n"))
  const command = "exec " + [process.execPath, script].map(quote).join(" ")
  const log = join(root, "progress.log")
  let streamed = ""
  const result = await run(command, { cwd: root, log, onStderr(chunk) {
    streamed += chunk
    if (streamed === "雪😀") write("ack", "received")
  } })
  assert.equal(result.code, 0)
  assert.equal(streamed, "雪😀")
  assert.equal(result.stdout, streamed)
  assert.equal(result.stderr, streamed)
  assert.ok(readFileSync(log, "utf8").endsWith("雪😀\n# stderr\n雪😀"))
  const failure = new Error("observer failed")
  await assert.rejects(run(command, { cwd: root, onStderr() { throw failure } }), error => error === failure)
})

test("a process terminated after an ordinary diagnostic is still reported as incomplete", posix, async t => {
  const { root } = scratch(t)
  const text = 'require("node:fs").writeSync(1, "main.ts(1,2): error TS2322: test"); process.kill(process.pid, "SIGTERM")'
  const command = "exec " + [process.execPath, "-e", text].map(quote).join(" ")
  const result = await run(command, { cwd: root })
  assert.match(result.stdout, /TS2322/)
  assert.equal(result.signal, "SIGTERM")
  assert.throws(() => assertFinished(result), /killed by SIGTERM/)
})
