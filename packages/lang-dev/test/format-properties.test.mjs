// Properties of the formatter (design 14 features 1 and 12): over sampled programs it is idempotent, sampled programs
// are already canonical, layout noise prints back to the same text, and the parse and the lowering are preserved.
import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"
import { test } from "node:test"
import fc from "fast-check"
import { compileDefinition, parse } from "vibelang-lang"
import { ethFixture, tweetFixture } from "vibelang-lang-cli/testing"
import { formatProgram, sameForms } from "../src/format.mjs"
import { comment, meaning, perturb } from "./fixtures/format/noise.mjs"
import { readDefinition } from "../../lang-dsl/src/node.mjs"

const { sampleProgram } = await import(new URL("../../lang-quality/src/sample.mjs", import.meta.url).href)
const tweet = compileDefinition(readDefinition(`${tweetFixture()}/language.lang`))
const SEED = 20261201, RUNS = 150

test("sampled programs are already canonical, and formatting them is idempotent", () => {
  fc.assert(fc.property(fc.integer({ min: 1, max: 2 ** 30 }), fc.integer({ min: 1, max: 9 }), (seed, declarations) => {
    const { source } = sampleProgram(tweet, { seed, declarations })
    assert.equal(parse(tweet, source).diagnostics.length, 0)
    const out = formatProgram(tweet, source)
    assert.equal(out, source)
    assert.equal(formatProgram(tweet, out), out)
  }), { seed: SEED, numRuns: RUNS })
})

test("layout noise on a sampled program prints back to the sampled text, with the same parse and lowering", () => {
  fc.assert(fc.property(fc.integer({ min: 1, max: 2 ** 30 }), fc.integer({ min: 1, max: 2 ** 30 }), (seed, noise) => {
    const { source } = sampleProgram(tweet, { seed, declarations: 6 })
    const noisy = perturb(tweet, source, noise)
    assert.deepEqual(parse(tweet, noisy).diagnostics.map((d) => `${d.code} ${d.line}:${d.column} ${d.text}`), [], noisy)
    const out = formatProgram(tweet, noisy)
    assert.equal(out, source, noisy)
    assert.ok(sameForms(tweet, noisy, out))
    assert.deepEqual(meaning(tweet, out), meaning(tweet, noisy))
  }), { seed: SEED + 1, numRuns: RUNS })
})

test("with comments and blank lines added, formatting is idempotent and keeps every comment and the lowering", () => {
  fc.assert(fc.property(fc.integer({ min: 1, max: 2 ** 30 }), fc.integer({ min: 1, max: 2 ** 30 }), (seed, noise) => {
    const noisy = comment(perturb(tweet, sampleProgram(tweet, { seed, declarations: 5 }).source, noise), noise)
    assert.deepEqual(parse(tweet, noisy).diagnostics.map((d) => `${d.code} ${d.line}:${d.column} ${d.text}`), [], noisy)
    const out = formatProgram(tweet, noisy)
    assert.equal(formatProgram(tweet, out), out, noisy)
    const texts = (s) => parse(tweet, s).declarations.flatMap((d) => d.comments.map((c) => s.slice(c.start, c.end)))
    assert.deepEqual(texts(out), texts(noisy))
    assert.ok(sameForms(tweet, noisy, out))
    assert.deepEqual(meaning(tweet, out), meaning(tweet, noisy))
  }), { seed: SEED + 2, numRuns: RUNS })
})

test("eth slice (code-bearing forms): idempotent, and everything but keyed record-like statements is byte-identical", async () => {
  const eth = compileDefinition(readDefinition(`${ethFixture()}/language.lang`))
  const plain = (s) => s.field !== undefined && !s.host && !s.rule && !s.values.some((v) => v.kind === "code")
  const skeleton = (source) => parse(eth, source).declarations.map((d) => {
    let out = "", at = d.start
    for (const s of d.statements.filter(plain)) (out += `${source.slice(at, s.start)}<statement>`), (at = s.end)
    return out + source.slice(at, d.end)
  })
  let files = 0
  for (const dir of ["examples", "corpus", "cases"]) {
    for (const f of readdirSync(`${ethFixture()}/${dir}`).filter((n) => n.endsWith(".eth"))) {
      const source = readFileSync(`${ethFixture()}/${dir}/${f}`, "utf8"), out = formatProgram(eth, source)
      assert.equal(formatProgram(eth, out), out, f)
      assert.deepEqual(skeleton(out), skeleton(source), f)
      files++
    }
  }
  assert.ok(files >= 6)
})
