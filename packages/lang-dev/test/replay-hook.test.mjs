// The `tests` hook `vibe-lang test` runs after the goldens (design 13.4), and replayExamples, on a scratch copy
// of the tweet fixture: pass, fail with a diff once a recorded stdout is edited, pass again after re-recording.
import assert from "node:assert/strict"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { loadLanguage } from "vibelang-lang-cli"
import { captureIo } from "vibelang-lang-cli/testing"
import { replayExamples } from "../src/ext/replay.mjs"
import { cli, extension, scratch } from "./fixtures/replay/support.mjs"

let project, root, loaded
before(async () => {
  project = scratch("tweet", { services: "counting" })
  root = project.root
  loaded = await loadLanguage({ cwd: root })
  assert.equal((await cli(root, ["replay", "examples/shower-thought.tweet", "--record", "--live"])).code, 0)
  const io = captureIo(root)
  const code = await extension.commands[0].run({ io, flags: { record: true, live: true, schedule: true }, positionals: ["examples/launch-thread.tweet"], rest: [], load: async () => loaded, extensions: [extension], commands: [], bin: "vibe-lang" })
  assert.equal(code, 0, io.err.join(""))
})
after(() => project.cleanup())

const hook = async (update, live) => {
  const io = captureIo(root)
  const steps = await extension.tests({ loaded, io, update, live })
  return { steps, out: io.out.join("") }
}
const read = (path) => readFileSync(join(root, path), "utf8")

test("every recorded example replays to its recorded stdout; an example without a recording is listed, not failed", async () => {
  const { steps, out } = await hook(false, false)
  assert.deepEqual(steps, [{ id: "replay:launch-thread", ok: true }, { id: "replay:shower-thought", ok: true }])
  assert.equal(out, "replay: 1 example has no recording\n")
  assert.deepEqual(await replayExamples(loaded), [
    { example: "examples/launch-thread.tweet", ok: true },
    { example: "examples/shower-thought.tweet", ok: true },
  ])
})

test("an edited stdout fails its step with a line diff; --update alone changes nothing; --update --live re-records and passes", async () => {
  const recorded = read("test/replay/shower-thought.stdout.txt"), fixture = read("test/replay/shower-thought.replay.json")
  writeFileSync(join(root, "test/replay/shower-thought.stdout.txt"), recorded.replace("tweet ParkingLines:", "tweet ParkingSpaces:"))
  const failed = await hook(false, false)
  assert.equal(failed.steps[0].ok, true)
  assert.equal(failed.steps[1].id, "replay:shower-thought")
  assert.equal(failed.steps[1].ok, false)
  assert.match(failed.steps[1].detail, /^stdout differs from test\/replay\/shower-thought\.stdout\.txt \(- recorded, \+ replayed\):\n- tweet ParkingSpaces: draft [^\n]+\n\+ tweet ParkingLines: draft /)

  const updateOnly = await hook(true, false)
  assert.equal(updateOnly.steps[1].ok, false)
  assert.equal(read("test/replay/shower-thought.replay.json"), fixture)

  const io = captureIo(root)
  const again = await extension.tests({ loaded, io, update: true, live: true })
  assert.deepEqual(again.map((s) => [s.id, s.ok, s.updated]), [
    ["replay:launch-thread", true, "test/replay/launch-thread.replay.json"],
    ["replay:shower-thought", true, "test/replay/shower-thought.replay.json"],
  ])
  assert.equal(read("test/replay/shower-thought.stdout.txt"), recorded)
  assert.equal(read("test/replay/shower-thought.replay.json"), fixture)
  // The re-recording ran with the flags stored at the first recording, so Poster is still recorded.
  assert.equal(JSON.parse(read("test/replay/launch-thread.replay.json")).steps.filter((s) => s.method === "post").length, 1)
  assert.equal((await hook(false, false)).steps.every((s) => s.ok), true)
})

test("a missing stdout file fails with the command that records it", async () => {
  const copy = scratch("tweet")
  try {
    assert.equal((await cli(copy.root, ["replay", "examples/shower-thought.tweet", "--record", "--live", "--fixture", "test/replay/shower-thought.replay.json"])).code, 0)
    writeFileSync(join(copy.root, "test/replay/with-main.replay.json"), read("test/replay/shower-thought.replay.json"))
    const steps = await extension.tests({ loaded: await loadLanguage({ cwd: copy.root }), io: captureIo(copy.root), update: false, live: false })
    assert.deepEqual(steps.find((s) => s.id === "replay:with-main"), {
      id: "replay:with-main",
      ok: false,
      detail: "no test/replay/with-main.stdout.txt; record it with `replay examples/with-main.tweet --record --live`",
    })
  } finally {
    copy.cleanup()
  }
})

test("on the published runtime a recorded example fails the hook with what it needs; a language without effects has no steps", async () => {
  const copy = scratch("tweet", { runtime: "published", files: { "test/replay/shower-thought.replay.json": read("test/replay/shower-thought.replay.json") } })
  try {
    const shared = await loadLanguage({ cwd: copy.root })
    assert.deepEqual(await extension.tests({ loaded: shared, io: captureIo(copy.root), update: false, live: false }), [
      { id: "replay", ok: false, detail: "replay needs vibelang-runtime with Test.recordService (the checkout build until the next release)" },
    ])
    const plain = { ...shared, language: { ...shared.language, definition: { ...shared.language.definition, run: { call: "runProgram" } } } }
    assert.deepEqual(await extension.tests({ loaded: plain, io: captureIo(copy.root), update: false, live: false }), [])
  } finally {
    copy.cleanup()
  }
})
