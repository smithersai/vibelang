// The agent eval exercised without a model (feature 12), on both fixture languages: the generated eval file
// type-checks, a recording is made over a scripted LanguageModel, `vibelang eval` replays it with exit 0, and exits 1
// after one recorded answer is flipped to its defective program.
import assert from "node:assert/strict"
import { test } from "node:test"
import { loadLanguage } from "vibelang-lang-cli"
import { fixtures, scratchProject } from "vibelang-lang-cli/testing"
import { evalFiles, seededDefects } from "../src/index.mjs"
import { evalReplay } from "./fixtures/eval-replay.mjs"

test("evalFiles is pure and has one case per seeded defect, with the prompt naming the expected code", async () => {
  const loaded = await loadLanguage({ cwd: fixtures().tweet }), files = evalFiles(loaded)
  assert.deepEqual(evalFiles(loaded), files)
  assert.deepEqual(Object.keys(files), ["tweet-fixture.eval.vibe", "tweet-fixture.eval.cases.json"])
  const cases = JSON.parse(files["tweet-fixture.eval.cases.json"]), defects = seededDefects(loaded)
  assert.deepEqual(cases.map((c) => c.name), defects.map((d) => d.kind))
  for (const [i, c] of cases.entries()) assert.ok(c.prompt.includes(`with ${defects[i].expect}.`) && c.prompt.includes(defects[i].mutant.trimEnd()))
  assert.match(files["tweet-fixture.eval.vibe"], /import cases from "\.\/tweet-fixture\.eval\.cases\.json" with \{ type: "json" \}/)
  assert.match(files["tweet-fixture.eval.vibe"], /gate: \{ min: 1 \}/)
})

for (const name of ["tweet", "eth"]) {
  test(`${name}: type-check, record over a scripted model, replay exits 0, flipped answer exits 1`, { timeout: 600_000 }, async () => {
    const p = scratchProject({ from: fixtures()[name] })
    try {
      const loaded = await loadLanguage({ cwd: p.root }), r = await evalReplay(p.root, loaded, evalFiles(loaded))
      assert.equal(r.typecheck.exit, 0, r.typecheck.output)
      assert.equal(r.record.exit, 0, r.record.output)
      assert.equal(r.record.calls, seededDefects(loaded).length)
      assert.equal(r.baseline.exit, 0, r.baseline.out)
      assert.equal(r.replay.exit, 0, r.replay.out)
      assert.match(r.replay.out, / 0 regressed\. 0 model calls\./)
      assert.ok(r.flipped.found)
      assert.equal(r.flipped.exit, 1, r.flipped.out)
      assert.match(r.flipped.out, /checks-clean 0\.00/)
    } finally {
      p.cleanup()
    }
  })
}
