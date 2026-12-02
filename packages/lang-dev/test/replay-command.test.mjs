// `vibe-lang replay <file> [--record --live] [--fixture <path>]` on scratch copies of the tweet fixture, on the
// checkout runtime (install.sh --runtime-next): record against the live layer, replay without reaching it.
import assert from "node:assert/strict"
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { after, test } from "node:test"
import { captureIo } from "vibelang-lang-cli/testing"
import { loadLanguage } from "vibelang-lang-cli"
import { cli, count, extension, scratch } from "./fixtures/replay/support.mjs"

const made = []
const project = (language, options) => {
  const p = scratch(language, options)
  made.push(p)
  return p.root
}
after(() => made.forEach((p) => p.cleanup()))

const read = (root, path) => readFileSync(join(root, path), "utf8")

test("--record --live calls the live services once per call and writes the fixture and the stdout; replay calls them never", async () => {
  const root = project("tweet", { services: "counting" })
  const recorded = await cli(root, ["replay", "examples/shower-thought.tweet", "--record", "--live"])
  assert.equal(recorded.code, 0, recorded.err)
  assert.equal(count(recorded.err, "live Grok.complete"), 1)
  assert.match(recorded.err, /recorded 1 step to test\/replay\/shower-thought\.replay\.json and the program's stdout to test\/replay\/shower-thought\.stdout\.txt/)
  const fixture = JSON.parse(read(root, "test/replay/shower-thought.replay.json"))
  assert.equal(fixture.format, "service/1")
  assert.deepEqual(fixture.steps.map((s) => s.step.replace(/@[0-9a-f]{16}/, "@<digest>")), ["tweet-fixture/src/Services#Grok.complete@<digest>/1"])
  assert.equal(read(root, "test/replay/shower-thought.stdout.txt"), recorded.out)
  assert.match(recorded.out, /^tweet ParkingLines: draft /m)
  assert.equal(existsSync(join(root, "test/replay/shower-thought.flags.json")), false)

  const replayed = await cli(root, ["replay", "examples/shower-thought.tweet"])
  assert.equal(replayed.code, 0, replayed.err)
  assert.equal(replayed.out, recorded.out)
  assert.equal(count(replayed.err, "live "), 0)
})

test("replay succeeds when every live handler dies, because the recorded services override the language's layer", async () => {
  const root = project("tweet")
  const recorded = await cli(root, ["replay", "examples/shower-thought.tweet", "--record", "--live"])
  assert.equal(recorded.code, 0, recorded.err)
  writeFileSync(join(root, "src/Services.vibe"), readFileSync(new URL("./fixtures/replay/Services.dying.vibe", import.meta.url)))
  const replayed = await cli(root, ["replay", "examples/shower-thought.tweet"])
  assert.equal(replayed.code, 0, replayed.err)
  assert.equal(replayed.out, recorded.out)
  // And the dying layer is really what `run` would use.
  const live = await cli(root, ["replay", "examples/shower-thought.tweet", "--record", "--live", "--fixture", "test/replay/again.replay.json"])
  assert.equal(live.code, 1)
  // The driver logs the defect on stderr; stdout holds only what the program printed.
  assert.match(live.err, /live Grok reached/)
  assert.doesNotMatch(live.out, /live Grok reached/)
  assert.equal(existsSync(join(root, "test/replay/again.replay.json")), false)
})

test("a changed request fails the replay with UnrecordedServiceCall naming the nearest step", async () => {
  const root = project("tweet")
  assert.equal((await cli(root, ["replay", "examples/shower-thought.tweet", "--record", "--live"])).code, 0)
  const step = JSON.parse(read(root, "test/replay/shower-thought.replay.json")).steps[0].step
  const file = join(root, "examples/shower-thought.tweet")
  writeFileSync(file, readFileSync(file, "utf8").replace("max 240", "max 200"))
  const replayed = await cli(root, ["replay", "examples/shower-thought.tweet"])
  assert.equal(replayed.code, 1)
  const shown = replayed.err
  assert.match(shown, /UnrecordedServiceCall/)
  assert.doesNotMatch(replayed.out, /UnrecordedServiceCall/)
  assert.ok(shown.includes(`was never recorded. Nearest: ${step} differs at $[0].`), shown)
})

test("two recordings of the same run are byte-identical, and --fixture places the stdout beside the fixture", async () => {
  const root = project("tweet")
  assert.equal((await cli(root, ["replay", "examples/launch-thread.tweet", "--record", "--live"])).code, 0)
  const other = await cli(root, ["replay", "examples/launch-thread.tweet", "--record", "--live", "--fixture", "elsewhere/copy.replay.json"])
  assert.equal(other.code, 0, other.err)
  assert.equal(read(root, "elsewhere/copy.replay.json"), read(root, "test/replay/launch-thread.replay.json"))
  assert.equal(read(root, "elsewhere/copy.stdout.txt"), read(root, "test/replay/launch-thread.stdout.txt"))
  const replayed = await cli(root, ["replay", "examples/launch-thread.tweet", "--fixture", "elsewhere/copy.replay.json"])
  assert.equal(replayed.out, other.out)
})

test("language run flags given at record time are stored and reused by replay, so Poster calls record and replay too", async () => {
  const root = project("tweet", { services: "counting" })
  const [command] = extension.commands
  const io = captureIo(root)
  const loaded = await loadLanguage({ cwd: root })
  const code = await command.run({ io, flags: { record: true, live: true, schedule: true }, positionals: ["examples/launch-thread.tweet"], rest: [], load: async () => loaded, extensions: [extension], commands: [], bin: "vibe-lang" })
  const err = io.err.join(""), out = io.out.join("")
  assert.equal(code, 0, err)
  assert.equal(count(err, "live Grok.complete"), 2)
  assert.equal(count(err, "live Poster.post"), 1)
  // The kit's --live is not the language's --live: the Poster still runs as `run --schedule` runs it, a dry run.
  assert.match(out, /^schedule LaunchTuesday: dry-run [0-9a-f]+ at /m)
  assert.deepEqual(JSON.parse(read(root, "test/replay/launch-thread.flags.json")), { schedule: true })
  const steps = JSON.parse(read(root, "test/replay/launch-thread.replay.json")).steps.map((s) => s.step.replace(/@[0-9a-f]{16}/, "@<digest>"))
  assert.deepEqual(steps, [
    "tweet-fixture/src/Services#Grok.complete@<digest>/1",
    "tweet-fixture/src/Services#Grok.complete@<digest>/2",
    "tweet-fixture/src/Services#Poster.post@<digest>/1",
  ])
  const replayed = await cli(root, ["replay", "examples/launch-thread.tweet"])
  assert.equal(replayed.code, 0, replayed.err)
  assert.equal(replayed.out, out)
  assert.equal(count(replayed.err, "live "), 0)
})

test("recording calls the live layer with the flags `run` gets, so the kit's --live never turns a dry run into a real post", async () => {
  const root = project("tweet", { services: "counting" })
  const direct = await cli(root, ["run", "examples/launch-thread.tweet", "--schedule"])
  assert.equal(direct.code, 0, direct.err)
  const recorded = await cli(root, ["replay", "examples/launch-thread.tweet", "--record", "--live", "--schedule"])
  assert.equal(recorded.code, 0, recorded.err)
  assert.equal(recorded.out, direct.out)
  assert.match(recorded.out, /^schedule LaunchTuesday: dry-run [0-9a-f]+ at /m)
  const step = JSON.parse(read(root, "test/replay/launch-thread.replay.json")).steps.find((s) => s.method === "post")
  assert.match(step.exit.value, /^dry-run /)
  // The language's own live option is still reachable through `run`, where --live is the language's flag.
  assert.match((await cli(root, ["run", "examples/launch-thread.tweet", "--schedule", "--live"])).out, /^schedule LaunchTuesday: posted /m)
  // Re-recording through `test --update --live` keeps the dry run too.
  const io = captureIo(root)
  const again = await extension.tests({ loaded: await loadLanguage({ cwd: root }), io, update: true, live: true })
  assert.ok(again.every((s) => s.ok), JSON.stringify(again))
  assert.equal(read(root, "test/replay/launch-thread.stdout.txt"), direct.out)
})

test("usage errors exit 2 and a missing recording exits 1, each with a message", async () => {
  const root = project("tweet")
  const noLive = await cli(root, ["replay", "examples/shower-thought.tweet", "--record"])
  assert.equal(noLive.code, 2)
  assert.match(noLive.err, /replay --record needs --live/)
  const noRecord = await cli(root, ["replay", "examples/shower-thought.tweet", "--live"])
  assert.equal(noRecord.code, 2)
  const missingFile = await cli(root, ["replay", "examples/nope.tweet"])
  assert.equal(missingFile.code, 2)
  assert.match(missingFile.err, /No such file: examples\/nope\.tweet/)
  const two = await cli(root, ["replay", "a", "b"])
  assert.equal(two.code, 2)
  // The fixture commits a recording of shower-thought; without it, replay has nothing to replay.
  rmSync(join(root, "test/replay"), { recursive: true })
  const missing = await cli(root, ["replay", "examples/shower-thought.tweet"])
  assert.equal(missing.code, 1)
  assert.match(missing.err, /No recording at test\/replay\/shower-thought\.replay\.json; record it with `vibe-lang replay examples\/shower-thought\.tweet --record --live`/)
})

test("with the published vibelang-runtime 0.0.15 the command exits 2 naming the missing Test.recordService", async () => {
  const root = project("tweet", { runtime: "published" })
  for (const argv of [["replay", "examples/shower-thought.tweet"], ["replay", "examples/shower-thought.tweet", "--record", "--live"]]) {
    const result = await cli(root, argv)
    assert.equal(result.code, 2)
    assert.equal(result.err, "replay needs vibelang-runtime with Test.recordService (the checkout build until the next release).\n")
  }
})

test("without the experimental opt-in in tsconfig.json the compiler's EK3013 is shown with the line to add", async () => {
  const root = project("tweet", { experimental: false }), before = read(root, "test/replay/shower-thought.replay.json")
  const result = await cli(root, ["replay", "examples/shower-thought.tweet", "--record", "--live"])
  assert.equal(result.code, 1)
  assert.match(result.err, /EK3013/)
  assert.match(result.err, /add "vibe": \{ "experimental": \["builtins"\] \} to the language's tsconfig\.json/)
  // The failed recording leaves the committed one as it was.
  assert.equal(read(root, "test/replay/shower-thought.replay.json"), before)
  assert.equal(existsSync(join(root, "test/replay/shower-thought.replay.json.recording")), false)
})
