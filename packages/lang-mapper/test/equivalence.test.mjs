// Every fixture a pack accepts as an intentional difference from the Go mapper, with the reason REASON (a splice
// lowering where vibelangmapper reprints, spec 5B), must pass the equivalence check (test/equivalence.mjs): the same
// tsgo diagnostics at the same source spans, and the same runtime behavior on sample inputs.
//
//   sh scripts/tsgo/build.sh && VIBELANG_TSGO_REQUIRE=1 node --test packages/lang-mapper/test/equivalence.test.mjs
import assert from "node:assert/strict"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { tsgoPath } from "../../tsgo/index.mjs"
import { equivalence, packFixtures, REASON, REASON_UNDECLARED } from "./equivalence.mjs"

const here = fileURLToPath(new URL(".", import.meta.url))
let tsgo
try { tsgo = tsgoPath() } catch (error) { if (process.env.VIBELANG_TSGO_REQUIRE === "1") throw error }
const skip = tsgo ? false : "no patched tsgo; run sh scripts/tsgo/build.sh"

const packs = readdirSync(join(here, "fixtures")).filter(p => existsSync(join(here, "fixtures", p, "accepted.json")))

test("an accepted splice-lowering difference carries one of the equivalence reasons exactly", () => {
  for (const pack of packs) {
    const accepted = JSON.parse(readFileSync(join(here, "fixtures", pack, "accepted.json"), "utf8"))
    for (const [rel, reason] of Object.entries(accepted)) {
      if (/splice lowering/.test(reason)) assert.ok(reason === REASON || reason === REASON_UNDECLARED, `${pack}/${rel}: ${reason}`)
    }
  }
})

for (const pack of packs) {
  const options = packFixtures(pack)
  if (!options.fixtures.length) continue
  test(`${pack}: every fixture accepted as "${REASON}" is equivalent`, { skip }, async () => {
    const results = await equivalence(options)
    assert.equal(results.length, options.fixtures.length)
    for (const r of results) {
      assert.ok(r.types.equal, `${pack}/${r.rel}: tsgo diagnostics differ\n  go:   ${JSON.stringify(r.types.go)}\n  lang: ${JSON.stringify(r.types.lang)}`)
      assert.ok(r.runtime.equal, `${pack}/${r.rel}: runtime differs on scenario ${r.runtime.scenario}\n--- go\n${r.runtime.go}\n--- lang\n${r.runtime.lang}`)
    }
    // A fixture that runs is checked on every sample scenario.
    assert.ok(results.some(r => r.runtime.executable && r.runtime.scenarios > 1))
  })
}
