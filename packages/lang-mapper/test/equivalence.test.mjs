// Every fixture a pack accepts as an intentional difference from the Go mapper, with the reason REASON (a splice
// lowering where vibelangmapper reprints, spec 5B), must pass the equivalence check (test/equivalence.mjs): the same
// tsgo diagnostics at the same source spans, and the same runtime behavior on sample inputs.
//
//   sh scripts/tsgo/build.sh && VIBELANG_TSGO_REQUIRE=1 node --test packages/lang-mapper/test/equivalence.test.mjs
import assert from "node:assert/strict"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { tsgoPath } from "../../tsgo/index.mjs"
import { equivalence, packFixtures, REASON, REASON_UNDECLARED } from "./equivalence.mjs"
import { createProjector } from "./parity.mjs"

const here = fileURLToPath(new URL(".", import.meta.url))
let tsgo
try { tsgo = tsgoPath() } catch (error) { if (process.env.VIBELANG_TSGO_REQUIRE === "1") throw error }
const skip = tsgo ? false : "no patched tsgo; run sh scripts/tsgo/build.sh"

const packs = readdirSync(join(here, "fixtures")).filter(p => existsSync(join(here, "fixtures", p, "accepted.json")))
const corpus = existsSync(join(here, "../../../artifacts/plugin-arch/goldens"))
const acceptedFiles = pack => [join(here, "fixtures", pack, "accepted.json"), join(here, "../../../packs", pack, "parity-accepted.json")].filter(existsSync)

test("an accepted splice-lowering difference carries one of the equivalence reasons exactly", () => {
  for (const file of packs.flatMap(acceptedFiles)) {
    for (const [rel, reason] of Object.entries(JSON.parse(readFileSync(file, "utf8")))) {
      if (/splice lowering/.test(reason)) assert.ok(reason === REASON || reason === REASON_UNDECLARED, `${file}: ${rel}: ${reason}`)
    }
  }
})

for (const [pack, inCorpus] of packs.flatMap(p => [[p, false], ...corpus && acceptedFiles(p).length > 1 ? [[p, true]] : []])) {
  const options = packFixtures(pack, REASON, inCorpus)
  if (!options.fixtures.length) continue
  test(`${pack}${inCorpus ? " corpus" : ""}: every golden accepted as "${REASON}" is equivalent`, { skip }, async () => {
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

test("the harness tells a projection that runs or checks differently apart", { skip }, async () => {
  const match = packFixtures("match"), dir = mkdtempSync(join(tmpdir(), "equivalence-self-")), source = join(match.root, "041.vibe")
  try {
    mkdirSync(join(dir, "src")), mkdirSync(join(dir, "goldens"))
    const project = await createProjector(match.composition), p = project(source, readFileSync(source, "utf8"))
    const variants = { same: p.text, runs: p.text.replace("return e.id", "return e.Id"), checks: p.text.replace("true satisfies $PreludeLoaded", "1    satisfies $PreludeLoaded") }
    for (const [name, text] of Object.entries(variants)) {
      assert.notEqual(name !== "same" && text, p.text)
      cpSync(source, join(dir, "src", `${name}.vibe`))
      writeFileSync(join(dir, "goldens", `${name}.vibe.json`), JSON.stringify({ text, segments: p.segments }))
    }
    const results = await equivalence({ composition: match.composition, goldens: join(dir, "goldens"), root: join(dir, "src"), fixtures: ["same.vibe", "runs.vibe", "checks.vibe"] })
    assert.deepEqual(results.map(r => [r.rel, r.types.equal, r.runtime.equal]), [["same.vibe", true, true], ["runs.vibe", true, false], ["checks.vibe", false, true]])
    assert.ok(results.every(r => r.runtime.executable))
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
