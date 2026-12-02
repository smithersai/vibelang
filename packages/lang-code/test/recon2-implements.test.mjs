// reconcile-2 (quality's contract change): a compiler diagnostic on an `implements` reference lands on the
// reference, once. The lazy emitter writes the backing name twice (the ABI type and the `backing` value); when the
// file does not declare that name both copies map to its token and `check` keeps one report. A name the file does
// declare keeps no segment (as before), so in cases/bad.eth the echo of a contract whose loader failed stays
// suppressed by the referencing object's own kit error, as lsp-eth and recon1-ontology-eth pin.
import assert from "node:assert/strict"
import { test } from "node:test"
import { lower, toSource } from "vibelang-lang"
import { checkVirtual, loadExtensions, loadLanguage } from "vibelang-lang-cli"
import { ethFixture, scratchProject } from "vibelang-lang-cli/testing"
import { plugin } from "../src/index.mjs"

const DANGLING = "contract ContractDef1 {\n  uint256 public total;\n}\n\nobject ObjectType4 {\n  key address\n  implements MissingObjectType4\n  title thread\n  prop supply: bigint = 1000 ether\n}\n"

test("both lowered copies of a dangling backing name map exactly to the reference token; a declared one keeps no segment", async () => {
  const { language } = await loadLanguage({ cwd: ethFixture() })
  const l = lower(language, DANGLING, { plugins: [plugin] })
  const copies = [...l.code.matchAll(/MissingObjectType4/g)].map((m) => toSource(l, m.index))
  assert.equal(copies.length, 2)
  for (const at of copies) assert.deepEqual([at.line, at.column, at.exact], [7, 14, true])
  const declared = DANGLING.replace("implements MissingObjectType4", "implements ContractDef1"), d = lower(language, declared, { plugins: [plugin] })
  const refs = [...d.code.matchAll(/ContractDef1\b/g)].map((m) => toSource(d, m.index)).filter((at) => at.line === 7)
  assert.deepEqual(refs, [], "no copy maps to the reference line")
})

test("check reports the dangling `implements` reference once, on its own line", { timeout: 300_000 }, async () => {
  const s = scratchProject({ from: ethFixture() })
  try {
    const loaded = await loadLanguage({ cwd: s.root }), extensions = await loadExtensions(s.root)
    const r = await checkVirtual(loaded, { "dangling.eth": DANGLING }, { extensions })
    assert.deepEqual(r.diagnostics.map((d) => `${d.code} ${d.line}:${d.column}${d.exact === false ? " inexact" : ""}`), ["TS2304 7:14"])
    assert.ok(r.suppressed >= 1, "the second copy's report is counted as suppressed")
  } finally {
    s.cleanup()
  }
})
