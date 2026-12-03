// reconcile-1: the formatter on the eth slice (design 15.4, deferred by cli-dev). On every fixture file and on
// sampled programs, formatProgram is idempotent and leaves islands, block host statements, `require` lines, foreign
// bodies and host text byte-identical; spacing noise in keyed statements and layout noise (header spacing, statement
// indentation) print back to the same text.
import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { compileDefinition, parse } from "vibelang-lang"
import { ethFixture } from "vibelang-lang-cli/testing"
import { formatProgram, sameForms } from "../src/format.mjs"
import { layoutNoise, untouchableText } from "./fixtures/format/eth-noise.mjs"
import { readDefinition } from "../../lang-dsl/src/node.mjs"

const { sampleProgram } = await import(new URL("../../lang-quality/src/sample.mjs", import.meta.url).href)
const root = ethFixture(), L = compileDefinition(readDefinition(join(root, "language.lang")))
const files = ["examples", "cases", "corpus"].flatMap((d) => readdirSync(join(root, d)).filter((f) => f.endsWith(".eth")).sort().map((f) => `${d}/${f}`))

const untouchable = (source) => untouchableText(L, source), noisy = (source, seed, kind) => layoutNoise(L, source, seed, kind)

test("the fixture files exist and hold every code-bearing form", () => {
  assert.ok(files.includes("examples/ledger.eth") && files.length >= 6, files.join(", "))
  const forms = new Set(files.flatMap((f) => parse(L, readFileSync(join(root, f), "utf8")).declarations.map((d) => d.form)))
  assert.deepEqual([...forms].sort(), ["action", "contract", "object", "query"])
})

for (const file of files) {
  test(`${file}: idempotent; islands, blocks, require lines, foreign bodies and host text are byte-identical`, () => {
    const source = readFileSync(join(root, file), "utf8"), out = formatProgram(L, source)
    assert.equal(formatProgram(L, out), out)
    assert.deepEqual(untouchable(out), untouchable(source))
    assert.ok(sameForms(L, source, out, { host: true }))
  })
}

test("sampled eth programs: idempotent, the same untouchable text; spacing and layout noise print back", () => {
  let programs = 0, spaced = 0, laidOut = 0
  for (let seed = 1; seed <= 60; seed++) {
    const { source, skipped } = sampleProgram(L, { seed, declarations: 1 + (seed % 8) })
    assert.deepEqual(skipped, [])
    const out = formatProgram(L, source)
    assert.equal(out, source, "a sampled program is already canonical")
    assert.equal(formatProgram(L, out), out, source)
    assert.deepEqual(untouchable(out), untouchable(source))
    const spacing = noisy(source, seed, "spacing")
    assert.deepEqual(parse(L, spacing).diagnostics, [], spacing)
    if (spacing !== source) spaced++
    assert.equal(formatProgram(L, spacing), source, spacing)
    const layout = noisy(source, seed, "layout")
    assert.deepEqual(parse(L, layout).diagnostics, [], layout)
    if (layout !== source) laidOut++
    const kept = formatProgram(L, layout)
    // Header spacing and statement indentation print back to the canonical text (design 14, feature 1).
    assert.equal(kept, source, layout)
    assert.equal(formatProgram(L, kept), kept)
    assert.deepEqual(untouchable(kept), untouchable(source))
    assert.ok(sameForms(L, layout, kept, { host: true }))
    programs++
  }
  assert.equal(programs, 60)
  assert.ok(spaced >= 20 && laidOut >= 55, `${spaced} programs had spacing noise, ${laidOut} layout noise`)
})
