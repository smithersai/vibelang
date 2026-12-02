// reconcile-2 (quality's contract change): seededDefects reads rules with vibelang-lang-ontology's own interpreter
// (the 1.5 kB copy in defects.mjs is gone; lang-quality now has the link). Its rule verdicts agree with
// checkOntology, on both fixtures: on sampled programs, and on every seeded rule defect's base and mutant.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { parse } from "vibelang-lang"
import { loadLanguage } from "vibelang-lang-cli"
import { fixtures } from "vibelang-lang-cli/testing"
import { checkOntology } from "vibelang-lang-ontology"
import { seededDefects, verdicts } from "../src/defects.mjs"
import { sampleProgram } from "../src/sample.mjs"

const tally = (codes) => Object.fromEntries([...new Set(codes)].sort().map((c) => [c, codes.filter((x) => x === c).length]))

test("defects.mjs carries no copy of the three-valued interpreter", () => {
  const text = readFileSync(new URL("../src/defects.mjs", import.meta.url), "utf8")
  assert.match(text, /from "vibelang-lang-ontology"/)
  assert.doesNotMatch(text, /function evaluate\b|const and3|const or3/)
})

for (const [lang, root] of Object.entries(fixtures())) {
  test(`${lang}: seededDefects' rule verdicts equal checkOntology's rule diagnostics`, async () => {
    const loaded = await loadLanguage({ cwd: root }), L = loaded.language, codes = new Set(L.rules.map((r) => r.code))
    const agree = (source) => {
      const program = parse(L, source, { file: "x" })
      const ours = verdicts(L, program).filter((x) => x.v === false).map((x) => x.rule.code)
      const theirs = checkOntology(L, [program]).diagnostics.filter((d) => codes.has(d.code)).map((d) => d.code)
      assert.deepEqual(tally(ours), tally(theirs), source)
      return ours.length
    }
    let falses = 0
    for (let seed = 1; seed <= 40; seed++) falses += agree(sampleProgram(L, { seed, declarations: 4 + (seed % 5) }).source)
    const defects = seededDefects(loaded).filter((d) => codes.has(d.expect))
    assert.ok(defects.length >= 1, "at least one seeded rule defect")
    for (const d of defects) {
      assert.equal(agree(d.base), 0, "the base breaks no rule")
      assert.ok(agree(d.mutant) >= 1, "the mutant breaks its rule")
    }
    assert.ok(falses + defects.length > 0)
  })
}
