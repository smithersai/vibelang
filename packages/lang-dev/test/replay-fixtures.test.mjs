// The shared fixture languages ship committed recordings (design 13.4): the tweet fixture's shower-thought and
// launch-thread (Grok.complete, and Poster.post under --schedule), the eth slice's ledger (Ledger.balanceOf and
// Ledger.transfer, bigints above 2^64 through LedgerSchema). The `test` hook replays them in a copy of each fixture,
// and a fresh recording (scripts/lang-kit/record-fixtures.mjs, scratch copies) equals the committed files byte for byte.
import assert from "node:assert/strict"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { loadLanguage } from "vibelang-lang-cli"
import { captureIo, fixtures, scratchProject } from "vibelang-lang-cli/testing"
import { RECORDED, recordFixtures } from "../../../scripts/lang-kit/record-fixtures.mjs"
import { extension } from "../src/ext/replay.mjs"

const committed = (language) => {
  const dir = join(fixtures()[language], "test/replay")
  return existsSync(dir) ? readdirSync(dir).sort() : []
}
const json = (language, file) => JSON.parse(readFileSync(join(fixtures()[language], "test/replay", file), "utf8"))
const steps = (fixture) => fixture.steps.map((s) => s.step.replace(/^[^#]+#/, "").replace(/@[0-9a-f]{16}/, ""))

test("each fixture commits a recording, a stdout and (when it ran with flags) the flags of every recorded example", () => {
  assert.deepEqual(committed("tweet"), ["launch-thread.flags.json", "launch-thread.replay.json", "launch-thread.stdout.txt", "shower-thought.replay.json", "shower-thought.stdout.txt"])
  assert.deepEqual(committed("eth"), ["ledger.replay.json", "ledger.stdout.txt"])
  assert.deepEqual(json("tweet", "launch-thread.flags.json"), { schedule: true })
  assert.deepEqual(steps(json("tweet", "shower-thought.replay.json")), ["Grok.complete/1"])
  assert.deepEqual(steps(json("tweet", "launch-thread.replay.json")), ["Grok.complete/1", "Grok.complete/2", "Poster.post/1"])
  // Recording kept the Poster in its dry run, as `run --schedule` does.
  assert.match(json("tweet", "launch-thread.replay.json").steps[2].exit.value, /^dry-run /)
  const ledger = json("eth", "ledger.replay.json")
  assert.deepEqual(steps(ledger), ["Ledger.balanceOf/1", "Ledger.transfer/1", "Ledger.balanceOf/2"])
  const amount = ledger.steps[1].request[2]
  assert.ok(typeof amount === "string" && BigInt(amount) > 2n ** 64n, "the transfer's bigint is decimal text through LedgerSchema")
})

for (const language of Object.keys(RECORDED)) {
  test(`${language}: the test hook replays every committed recording to its committed stdout`, { timeout: 300_000 }, async () => {
    const copy = scratchProject({ from: fixtures()[language] })
    try {
      const io = captureIo(copy.root)
      const result = await extension.tests({ loaded: await loadLanguage({ cwd: copy.root }), io, update: false, live: false })
      assert.deepEqual(result, RECORDED[language].map(([e]) => ({ id: `replay:${e.replace(/\.\w+$/, "")}`, ok: true })).sort((a, b) => a.id.localeCompare(b.id)))
    } finally {
      copy.cleanup()
    }
  })
}

test("a fresh recording of each example equals the committed files (re-run scripts/lang-kit/record-fixtures.mjs)", { timeout: 600_000 }, () => {
  const fresh = recordFixtures(), root = join(fixtures().tweet, "..")
  assert.deepEqual(Object.keys(fresh).sort(), Object.keys(RECORDED).flatMap((l) => committed(l).map((f) => `${l}/test/replay/${f}`)).sort())
  for (const [path, text] of Object.entries(fresh)) assert.equal(readFileSync(join(root, path), "utf8"), text, path)
})
