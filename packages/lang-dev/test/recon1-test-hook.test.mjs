// reconcile-1: `vibe-lang test` with the real replay extension (design 15.4), run through the real bin in scratch
// copies of both fixtures, one recorded example each: it passes; after the recorded stdout is edited it fails with a
// diff; `test --update --live` re-records and it passes again. The bin loads every installed extension.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { appendFileSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { ethFixture, scratchProject, tweetFixture } from "vibelang-lang-cli/testing"

const BIN = fileURLToPath(new URL("../../lang-cli/bin/vibe-lang.mjs", import.meta.url))
const bin = (cwd, ...args) => {
  const r = spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: "utf8", timeout: 300_000 })
  return { code: r.status, out: r.stdout, err: r.stderr }
}

for (const [label, from, example] of [["tweet", tweetFixture, "shower-thought.tweet"], ["eth", ethFixture, "ledger.eth"]]) {
  test(`${label}: test passes, fails after the recorded stdout is edited, passes after test --update --live`, { timeout: 600_000 }, () => {
    const s = scratchProject({ from: from() }), name = example.replace(/\.\w+$/, "")
    try {
      const recorded = bin(s.root, "replay", `examples/${example}`, "--record", "--live")
      assert.equal(recorded.code, 0, recorded.err)
      const updated = bin(s.root, "test", "--update")
      assert.equal(updated.code, 0, updated.out + updated.err)
      const pass = bin(s.root, "test")
      assert.equal(pass.code, 0, pass.out + pass.err)
      assert.match(pass.out, new RegExp(`ok +replay:${name}`))
      const stdout = join(s.root, "test/replay", `${name}.stdout.txt`), real = readFileSync(stdout, "utf8")
      appendFileSync(stdout, "a line the program never printed\n")
      const fail = bin(s.root, "test")
      assert.equal(fail.code, 1, fail.out + fail.err)
      assert.match(fail.out, new RegExp(`FAIL replay:${name}`))
      assert.match(fail.out, /a line the program never printed/, "the failure shows the diff")
      const again = bin(s.root, "test", "--update", "--live")
      assert.equal(again.code, 0, again.out + again.err)
      assert.equal(readFileSync(stdout, "utf8"), real, "re-recorded from the live run")
      const passAgain = bin(s.root, "test")
      assert.equal(passAgain.code, 0, passAgain.out + passAgain.err)
    } finally {
      s.cleanup()
    }
  })
}
