// `vibe-lang run` and the source-map chain (design 7.4, acceptance tests 6, 7 and 14).
import assert from "node:assert/strict"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { after, test } from "node:test"
import { runs } from "vibelang-lang/scan"
import { driverSource, loadLanguage, main, runCommand } from "../src/index.mjs"
import { captureIo, ethFixture, scratchProject, tweetFixture } from "./support/testing.mjs"

const tweet = scratchProject({ from: tweetFixture() })
const eth = scratchProject({ from: ethFixture() })
after(() => (tweet.cleanup(), eth.cleanup()))
const golden = (name) => readFileSync(new URL(`./cases/${name}`, import.meta.url), "utf8")
const vibeLang = async (root, argv, env = process.env) => {
  const io = captureIo(root, env)
  const saved = process.env.VIBE_LANG_FRAME_PROBE
  if (env.VIBE_LANG_FRAME_PROBE) process.env.VIBE_LANG_FRAME_PROBE = env.VIBE_LANG_FRAME_PROBE
  try {
    const code = await main(argv, io)
    return { code, out: io.out.join(""), err: io.err.join("") }
  } finally {
    if (saved === undefined) delete process.env.VIBE_LANG_FRAME_PROBE
    else process.env.VIBE_LANG_FRAME_PROBE = saved
  }
}

test("acceptance 6: run examples/shower-thought.tweet exits 0 and prints one line per declaration", async () => {
  const r = await vibeLang(tweet.root, ["run", "examples/shower-thought.tweet"])
  assert.equal(r.code, 0, r.err)
  assert.deepEqual(r.out.trim().split("\n").map((l) => l.split(":")[0]), ["thought Parking", "tweet ParkingLines", "voice Will"])
})

test("acceptance 6: driverSource and runCommand equal their goldens", async () => {
  const loaded = await loadLanguage({ cwd: tweet.root })
  assert.equal(driverSource(loaded, { file: "examples/shower-thought.tweet", flags: { only: "ParkingLines", live: true } }), golden("driver.shower-thought.golden"))
  const argv = runCommand(loaded, join(tweet.root, ".vibelang/run/examples/shower-thought.tweet.run.vibe"))
  const shown = argv.map((a) => a.replaceAll(tweet.root, "<root>").replace(process.execPath, "<node>").replace(/file:\/\/.*\/node_modules\/vibelang\/register\.mjs$/, "<vibelang/register>").replace(/file:\/\/.*\/src\/frames-hook\.mjs$/, "<vibelang-lang-cli/frames-hook>"))
  assert.deepEqual(shown, JSON.parse(golden("run-command.golden.json")))
})

test("run flags reach the program: --schedule posts and --live turns the dry run off", async () => {
  const r = await vibeLang(tweet.root, ["run", "examples/launch-thread.tweet", "--schedule", "--live"])
  assert.equal(r.code, 0, r.err)
  assert.match(r.out, /^schedule LaunchTuesday: posted [0-9a-f]+ at 2026-12-02 09:00 America\/Los_Angeles$/m)
})

test("acceptance 7 (tweet): Node's stack names cases/boom.tweet:11:1, never the .vibe sibling", async () => {
  const r = await vibeLang(tweet.root, ["run", "cases/boom.tweet"])
  assert.notEqual(r.code, 0)
  assert.match(r.err, /cases\/boom\.tweet:11:1\)?$/m)
  assert.doesNotMatch(r.err, /boom\.tweet\.vibe:/)
})

test("acceptance 7 (tweet): a custom prepareStackTrace receives frames whose file is boom.tweet", async () => {
  const r = await vibeLang(tweet.root, ["run", "cases/boom.tweet"], { ...process.env, VIBE_LANG_FRAME_PROBE: "1" })
  const probe = r.err.split("\n").find((l) => l.startsWith("frame-probe: "))
  assert.ok(probe, r.err)
  const files = probe.slice("frame-probe: ".length).split(" | ")
  assert.ok(files.some((f) => f.endsWith("/cases/boom.tweet:11:1")), probe)
  assert.ok(!files.some((f) => f.includes("boom.tweet.vibe")), probe)
})

test("acceptance 7 (tweet): a throw on line 1, behind the prelude, reports the source column", async () => {
  const r = await vibeLang(tweet.root, ["run", "cases/boom-line1.tweet"])
  assert.notEqual(r.code, 0)
  assert.match(r.err, /cases\/boom-line1\.tweet:1:47\)?$/m)
})

test("acceptance 7 (eth): host code under the named prelude, including a throw on line 1 at its source column", async () => {
  const r = await vibeLang(eth.root, ["run", "cases/boom.eth"])
  assert.notEqual(r.code, 0)
  assert.match(r.err, /cases\/boom\.eth:6:1\)?$/m)
  const line1 = await vibeLang(eth.root, ["run", "cases/boom-line1.eth"])
  assert.notEqual(line1.code, 0)
  assert.match(line1.err, /cases\/boom-line1\.eth:1:47\)?$/m)
  assert.doesNotMatch(r.err + line1.err, /\.eth\.vibe:/)
})

test("acceptance 14: a host-only program over the eth slice's Ledger runs and prints bigints above 2^64", async () => {
  const r = await vibeLang(eth.root, ["run", "cases/host-ledger.eth"])
  assert.equal(r.code, 0, r.err)
  assert.match(r.out, /^moved 36893488147419103232n in 0x/m)
  assert.match(r.out, /^bob 1000036893488147419103232n$/m)
})

test("a program that fails as an Effect logs the failure on stderr, never on stdout, and exits 1", async () => {
  writeFileSync(join(eth.root, "cases/refused.eth"), 'query Refused on Local () {\n  require 1n > 2n else "never true"\n  return 1n\n}\n')
  const r = await vibeLang(eth.root, ["run", "cases/refused.eth"])
  assert.equal(r.code, 1)
  assert.equal(r.out, "")
  assert.match(r.err, /ERROR .*RequireFailed: never true/)
  assert.match(r.err, /cases\/refused\.eth:2:11\)?$/m)
})

test("nothing rewrites stderr: the run module and the hook hold no regular expression", () => {
  for (const file of ["run.mjs", "frames-hook.mjs"]) {
    const text = readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8")
    assert.deepEqual(runs(text).filter((r) => r.kind === "regex").map((r) => text.slice(r.start, r.end)), [], file)
    assert.doesNotMatch(text, /prepareStackTrace|new RegExp/, file)
  }
})
