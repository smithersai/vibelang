// The brand pack against the Go mapper's goldens (test/fixtures/brand), plus exact span-map positions.
import assert from "node:assert/strict"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { codeMap, createProjector, normalizeGolden, parity } from "./parity.mjs"
import { loadComposition } from "vibelang-lang-dag"
import { readDefinition } from "../../lang-dsl/src/node.mjs"
import { Engine, loadPacks } from "vibelang-lang-dag"
import { virtualToOriginalSpan } from "vibelang-lang-lower"

const here = fileURLToPath(new URL(".", import.meta.url))
const composition = join(here, "packs/vibe-prelude/vibe.lang")

test("brand fixtures match the Go mapper byte for byte, except recorded differences", async () => {
  const accepted = JSON.parse(readFileSync(join(here, "fixtures/brand/accepted.json"), "utf8"))
  const result = await parity({ composition, goldens: join(here, "fixtures/brand/goldens"), root: join(here, "fixtures/brand/app/src"), accepted, show: 0 })
  assert.deepEqual(result.failed, [])
  assert.equal(result.total, 49)
  assert.equal(result.matched, 49 - Object.keys(accepted).length)
})

test("brand names, bases, predicates and narrowed subjects map exactly", async () => {
  const { composition: c } = loadComposition(composition)
  const engine = new Engine(c, await loadPacks(c))
  const source = "export brand Uint8 = bigint where (n) => n >= 0n && n <= 255n\nexport function ok(val: bigint) {\n  if (val is Uint8) { return val }\n  return 0n\n}\n"
  const p = engine.project(join(here, "fixtures/brand/app/src/exact.vibe"), source)
  const call = p.text.indexOf("Uint8.is(val)")
  assert.deepEqual(virtualToOriginalSpan(p.segments, call, call + 5), [source.lastIndexOf("Uint8"), source.lastIndexOf("Uint8") + 5, 0])
  const subject = call + "Uint8.is(".length
  assert.deepEqual(virtualToOriginalSpan(p.segments, subject, subject + 3), [source.indexOf("val is"), source.indexOf("val is") + 3, 0])
  const pred = "(n) => n >= 0n && n <= 255n"
  assert.deepEqual(virtualToOriginalSpan(p.segments, p.text.indexOf(pred), p.text.indexOf(pred) + pred.length), [source.indexOf(pred), source.indexOf(pred) + pred.length, 0])
})

test("brand reports BR codes; packs/*/codes.json rename each legacy EK code once, under the pack's .lang prefix", async () => {
  const project = await createProjector(composition)
  const out = project(join(here, "fixtures/brand/app/src/34.vibe"), readFileSync(join(here, "fixtures/brand/app/src/34.vibe"), "utf8"))
  assert.deepEqual(out.diagnostics.map(d => d.code), ["BR8301"])
  const packs = join(here, "../../../packs"), seen = new Map()
  for (const pack of readdirSync(packs).filter(p => existsSync(join(packs, p, "codes.json")))) {
    const prefix = readDefinition(join(packs, pack, `${pack}.lang`)).codes
    for (const [legacy, code] of Object.entries(JSON.parse(readFileSync(join(packs, pack, "codes.json"), "utf8")))) {
      assert.match(legacy, /^EK\d{4}$/)
      assert.equal(code, `${prefix}${legacy.slice(2)}`, `${pack}: ${legacy}`)
      assert.ok(!seen.has(legacy), `${legacy} is in ${seen.get(legacy)} and ${pack}`)
      seen.set(legacy, pack)
    }
  }
  assert.equal(seen.get("EK8301"), "brand")
  assert.deepEqual(normalizeGolden({ diagnostics: [{ code: 8301, message: "x (EK8301)" }] }, codeMap(packs)).diagnostics, [{ code: "BR8301", message: "x (BR8301)" }])
})
