// `vibe-lang compile` (acceptance test 8): --stdout, --out-dir with maps and no sibling, and plain siblings.
import assert from "node:assert/strict"
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { after, test } from "node:test"
import { sha256 } from "vibelang-lang"
import { main } from "../src/index.mjs"
import { captureIo, scratchProject, tweetFixture } from "./support/testing.mjs"

const tweet = scratchProject({ from: tweetFixture() })
after(() => tweet.cleanup())
const vibeLang = async (...argv) => {
  const io = captureIo(tweet.root)
  const code = await main(argv, io)
  return { code, out: io.out.join(""), err: io.err.join("") }
}

test("compile --stdout prints the golden lowered text", async () => {
  const r = await vibeLang("compile", "--stdout", "examples/shower-thought.tweet")
  assert.equal(r.code, 0, r.err)
  assert.equal(r.out, readFileSync(new URL("./cases/shower-thought.stdout.vibe.golden", import.meta.url), "utf8"))
  assert.ok(!existsSync(join(tweet.root, "examples/shower-thought.tweet.vibe")), "--stdout writes nothing")
})

test("compile --out-dir writes out/examples/*.tweet.vibe and their maps, and no sibling", async () => {
  const r = await vibeLang("compile", "--out-dir", "out", "examples/shower-thought.tweet", "examples/launch-thread.tweet")
  assert.equal(r.code, 0, r.err)
  assert.deepEqual(readdirSync(join(tweet.root, "out/examples")).sort(), ["launch-thread.tweet.vibe", "launch-thread.tweet.vibe.map", "shower-thought.tweet.vibe", "shower-thought.tweet.vibe.map"])
  assert.ok(!existsSync(join(tweet.root, "examples/shower-thought.tweet.vibe")))
  const lowered = readFileSync(join(tweet.root, "out/examples/shower-thought.tweet.vibe"), "utf8")
  assert.ok(lowered.startsWith("import * as __tweetfixture from \"../../src/index.vibe\"; "), "the runtime path is relative to the output file")
  const map = JSON.parse(readFileSync(join(tweet.root, "out/examples/shower-thought.tweet.vibe.map"), "utf8"))
  assert.deepEqual(map.sources, ["../../examples/shower-thought.tweet"])
  assert.match(r.out, /^examples\/shower-thought\.tweet -> out\/examples\/shower-thought\.tweet\.vibe \(3 declarations: voice Will, thought Parking, tweet ParkingLines\)$/m)
})

test("plain compile writes siblings with the footer comment and the map beside each", async () => {
  const r = await vibeLang("compile", "examples/with-main.tweet")
  assert.equal(r.code, 0, r.err)
  const sibling = readFileSync(join(tweet.root, "examples/with-main.tweet.vibe"), "utf8")
  const source = readFileSync(join(tweet.root, "examples/with-main.tweet"), "utf8")
  const lines = sibling.trimEnd().split("\n")
  const definitionHash = JSON.parse(readFileSync(join(tweet.root, "generated/language.json"), "utf8")).hash
  assert.equal(lines.at(-2), `// vibe-lang tweet-fixture ${definitionHash.slice(0, 12)} ${sha256(source).slice(0, 12)}`)
  assert.equal(lines.at(-1), "//# sourceMappingURL=with-main.tweet.vibe.map")
  const map = JSON.parse(readFileSync(join(tweet.root, "examples/with-main.tweet.vibe.map"), "utf8"))
  assert.deepEqual([map.version, map.file, map.sources, map.sourcesContent], [3, "with-main.tweet.vibe", ["with-main.tweet"], [source]])
})

test("compile exits 1 on kit errors and prints them on stderr", async () => {
  const r = await vibeLang("compile", "cases/bad.tweet")
  assert.equal(r.code, 1)
  assert.match(r.err, /cases\/bad\.tweet:9:3 - error LK0101/)
})

test("compile --stdout prints its diagnostics sorted by line and column", async () => {
  writeFileSync(join(tweet.root, "unsorted.tweet"), "voice Will {\n  colour \"red\"\n}\n")
  const r = await vibeLang("compile", "--stdout", "unsorted.tweet")
  assert.equal(r.code, 1)
  const positions = r.err.trim().split("\n").map((l) => l.split(" - ")[0])
  assert.deepEqual(positions, ["unsorted.tweet:1:7", "unsorted.tweet:2:3"], "LK0105 at the name is reported after LK0101 inside the body")
})
