import assert from "node:assert/strict"
import { existsSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { ChildProcess } from "node:child_process"
import { dirname, join } from "node:path"
import { after, test } from "node:test"
import { check, checkVirtual, loadLanguage, main, materialize, run } from "../src/index.mjs"
import { captureIo, scratchProject, tweetFixture } from "./support/testing.mjs"

const project = scratchProject({ from: tweetFixture() }), { root } = project
after(project.cleanup)
const loaded = await loadLanguage({ cwd: root })
const thought = 'thought Idea "ok"\n'

test("virtual checks only follow supplied language inputs", async () => {
  const files = ["disk.tweet", "disk.tweet.vibe", "disk.tweet.vibe.map"]
  const snapshot = [thought, "old sibling", "old map"]
  files.forEach((f, i) => writeFileSync(join(root, f), snapshot[i]))
  const source = 'import { Idea } from "../../../disk.tweet.vibe"\n'
  const result = await checkVirtual(loaded, { "input.tweet": source }, { noFiles: true, typecheck: false })
  assert.deepEqual(files.map((f) => readFileSync(join(root, f), "utf8")), snapshot)
  assert.equal(result.ok, false)
  assert.equal(result.diagnostics[0].code, "LK0111")
  assert.ok(!result.lowered[join(root, files[0])])
  const pair = await checkVirtual(loaded, {
    "sub/input.tweet": 'import { Idea } from "../disk.tweet.vibe"\nexport const idea = Idea\n',
    "disk.tweet": thought,
  }, { noFiles: true })
  assert.deepEqual(pair.diagnostics, [])
  assert.equal(Object.keys(pair.lowered).length, 2)
})

test("noFiles guards host import forms and allows supplied Vibe and package imports", async () => {
  for (const source of [
    'import /* local */ "../../../disk.tweet.vibe"',
    'export * from "../../../bad.ts"',
    'import { "strange name" as value } from "../../../bad.ts"',
    'const a = import("../../../bad.ts")',
    '/// <reference path="../../../bad.ts" />',
  ]) {
    const result = await checkVirtual(loaded, { "x.vibe": source }, { noFiles: true, typecheck: false })
    assert.equal(result.diagnostics[0]?.code, "LK0111", source)
  }
  const valid = await checkVirtual(loaded, {
    "x.vibe": 'import { Effect } from "effect"\nimport { n } from "./n.vibe"\nexport const value = Effect.succeed(n)\n',
    "./n.vibe": 'export const n = 42 // import "./ignored.vibe"\n',
  }, { noFiles: true })
  assert.deepEqual(valid.diagnostics, [])
})

test("virtual keys cannot escape or replace a generated sibling", async () => {
  for (const sources of [{ "../../../escape.tweet": thought }, { "/absolute.tweet": thought }, { "a.tweet": thought, "a.tweet.vibe": "" }]) {
    const result = await checkVirtual(loaded, sources, { typecheck: false })
    assert.equal(result.ok, false)
    assert.ok(!existsSync(join(root, "escape.tweet")))
  }
})

test("unmapped TypeScript and plain Vibe diagnostics preserve the source name and position", async () => {
  writeFileSync(join(root, "bad.ts"), "export const value: string = 3\n")
  writeFileSync(join(root, "mixed.tweet"), 'import { value } from "./bad.ts"\nexport const y = value\n')
  const result = await check(loaded, { files: ["mixed.tweet"] })
  assert.equal(result.ok, false)
  const positions = (r) => r.diagnostics.map((d) => [d.file, d.code, d.line, d.column])
  assert.deepEqual(positions(result), [["bad.ts", "TS2322", 1, 14]])
  const io = captureIo(root)
  assert.equal(await main(["check", "mixed.tweet", "--json"], io, { extensions: [] }), 1)
  assert.deepEqual(positions(JSON.parse(io.out.join(""))), positions(result))
  const virtual = await checkVirtual(loaded, { "sub/oops.vibe": 'const n: number = "bad"\n' })
  assert.equal(virtual.ok, false)
  assert.deepEqual(positions(virtual), [["sub/oops.vibe", "TS2322", 1, 7]])
  writeFileSync(join(root, "oops.vibe"), 'const n: number = "bad"\n')
  const plain = captureIo(root)
  assert.equal(await main(["check", "oops.vibe", "--json"], plain, { extensions: [] }), 1)
  assert.deepEqual(positions(JSON.parse(plain.out.join(""))), [["oops.vibe", "TS2322", 1, 7]])
})

test("out-dir is relative to the consumer and refuses external inputs and redirected outputs", async () => {
  writeFileSync(join(root, "external.tweet"), thought)
  const consumer = join(root, "app")
  mkdirSync(join(consumer, "src"), { recursive: true })
  writeFileSync(join(consumer, "src/a.tweet"), thought)
  const lang = join(consumer, "node_modules", "fixture")
  mkdirSync(dirname(lang))
  symlinkSync(root, lang, "dir")
  const compile = (file) => main(["--lang", "fixture", "compile", file, "--out-dir", "out"], captureIo(consumer), { extensions: [] })
  assert.equal(await compile("src/a.tweet"), 0)
  assert.ok(existsSync(join(consumer, "out/src/a.tweet.vibe.map")))
  assert.equal(await compile("../external.tweet"), 1)
  assert.ok(!existsSync(join(root, "external.tweet.vibe")))
  symlinkSync(join(consumer, "src"), join(consumer, "out/redirect"), "dir")
  mkdirSync(join(consumer, "redirect"))
  writeFileSync(join(consumer, "redirect/a.tweet"), thought)
  assert.equal(await compile("redirect/a.tweet"), 1)
  assert.ok(!existsSync(join(consumer, "src/a.tweet.vibe")))
})

test("identical siblings and maps keep their timestamps", async () => {
  const files = ["examples/with-main.tweet"]
  const { written: [out] } = await materialize(loaded, files)
  const times = () => [out, out + ".map"].map((f) => statSync(f, { bigint: true }).mtimeNs)
  const first = times()
  await materialize(loaded, files)
  assert.deepEqual(times(), first)
})

test("run stops on a prepare-only error before starting a child", async (t) => {
  const spawn = t.mock.method(ChildProcess.prototype, "spawn")
  const prepare = async () => ({ diagnostics: [{ code: "STOP", file: "x", line: 1, column: 1, category: "error", text: "blocked" }] })
  const result = await run(loaded, { file: "examples/shower-thought.tweet", extensions: [{ id: "stop", prepare }], stdio: "pipe" })
  assert.equal(result.code, 1)
  assert.match(result.stderr, /STOP/)
  assert.equal(spawn.mock.callCount(), 0)
})

test("overlapping virtual checks keep independent files and diagnostics even at the same time", async (t) => {
  t.mock.method(Date, "now", () => 0)
  const results = await Promise.all(["1", '"bad"'].map((v) => checkVirtual(loaded, { "x.tweet": "export const n: number = " + v })))
  const paths = results.map((r) => Object.keys(r.lowered)[0])
  assert.notEqual(paths[0], paths[1])
  assert.deepEqual(results.map((r) => r.diagnostics.map((d) => d.code)), [[], ["TS2322"]])
  for (const path of paths) assert.ok(!existsSync(dirname(path)))
})

test("overlapping runs of the same file keep their own flags", async () => {
  const results = await Promise.all(["Will", "Parking"].map((only) => run(loaded, { file: "examples/shower-thought.tweet", flags: { only }, stdio: "pipe" })))
  for (const result of results) assert.equal(result.code, 0, result.stderr)
  assert.deepEqual(results.map((r) => r.stdout.trim().split(":")[0]), ["voice Will", "thought Parking"])
})
