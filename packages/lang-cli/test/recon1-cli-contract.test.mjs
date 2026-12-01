// reconcile-1: the contract changes wave 1 asked of vibelang-lang-cli, each with the behaviour that needed it.
import assert from "node:assert/strict"
import { join } from "node:path"
import { after, test } from "node:test"
import { checkVirtual, COMMAND_TABLE, driverPath, loadLanguage, main } from "../src/index.mjs"
import { captureIo, scratchProject, tweetFixture } from "./support/testing.mjs"

const tweet = scratchProject({ from: tweetFixture() })
after(() => tweet.cleanup())
const vibeLang = async (root, argv, options) => {
  const io = captureIo(root)
  const code = await main(argv, io, options)
  return { code, out: io.out.join(""), err: io.err.join("") }
}

test("cli-dev: explain of an unknown code outside a language prints only `Unknown code` (no LK0401) and exits 2", async () => {
  const empty = scratchProject()
  try {
    assert.deepEqual(await vibeLang(empty.root, ["explain", "XX0001"], { extensions: [] }), { code: 2, out: "", err: "Unknown code XX0001.\n" })
    // A broken --lang is still reported by commands that need the language.
    const check = await vibeLang(empty.root, ["--lang", "nope", "check"], { extensions: [] })
    assert.equal(check.code, 2)
    assert.match(check.err, /LK0401/)
  } finally {
    empty.cleanup()
  }
})

test("skill: a generator that throws makes `build` exit 1 with its message instead of an uncaught stack", async () => {
  const throwing = { id: "over-budget", generators: [{ id: "skill", summary: "throws", generate: async () => { throw new Error("LK0503: the SKILL is 2,000 tokens over its budget") } }] }
  const r = await vibeLang(tweet.root, ["build", "--check"], { extensions: [throwing] })
  assert.equal(r.code, 1)
  assert.equal(r.err, "vibe-lang build: LK0503: the SKILL is 2,000 tokens over its budget\n")
})

test("replay: the language's run.options are parsed for `replay` as for `run`", async () => {
  const row = COMMAND_TABLE.find((c) => c.name === "replay")
  let seen
  const replay = { ...row, run: async ({ flags, positionals }) => ((seen = { flags, positionals }), 0) }
  const r = await vibeLang(tweet.root, ["replay", "examples/launch-thread.tweet", "--record", "--schedule", "--only", "x"], { extensions: [{ id: "stub-replay", commands: [replay] }] })
  assert.equal(r.code, 0, r.err)
  assert.deepEqual(seen, { flags: { record: true, schedule: true, only: "x" }, positionals: ["examples/launch-thread.tweet"] })
  // Another command still rejects them.
  const other = await vibeLang(tweet.root, ["build", "--schedule"], { extensions: [] })
  assert.equal(other.code, 2)
  assert.match(other.err, /Unknown flag --schedule/)
})

test("replay: driverPath is exported and is where run writes the driver", async () => {
  const loaded = await loadLanguage({ cwd: tweet.root })
  assert.equal(driverPath(loaded, "examples/shower-thought.tweet"), join(tweet.root, ".vibelang", "run", "examples", "shower-thought.tweet.run.vibe"))
})

test("code-forms: prepare receives the reported file name, the program parsed once, and noFiles", async () => {
  const loaded = await loadLanguage({ cwd: tweet.root })
  const inputs = []
  const spy = { id: "spy", prepare: async (input) => (inputs.push(input), {}) }
  const r = await checkVirtual(loaded, { "spy.tweet": "voice Will {\n  about \"x\"\n}\n" }, { extensions: [spy], noFiles: true, typecheck: false })
  assert.deepEqual(r.diagnostics, [])
  assert.equal(inputs.length, 1)
  assert.equal(inputs[0].file, "spy.tweet")
  assert.equal(inputs[0].noFiles, true)
  assert.equal(inputs[0].program.file, "spy.tweet")
  assert.deepEqual(inputs[0].program.declarations.map((d) => d.name), ["Will"])
  assert.equal(r.lowered[Object.keys(r.lowered)[0]].program, inputs[0].program, "the lowering reuses the parsed program")
})
