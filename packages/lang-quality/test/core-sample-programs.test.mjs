// The sampler and mutants for record forms (design 10.10), on both fixture languages.
import assert from "node:assert/strict"
import { test } from "node:test"
import { compileDefinition, parse } from "vibelang-lang"
import { checkOntology } from "../../lang-ontology/src/ontology.mjs"
import { readDefinition } from "../../lang-dsl/src/node.mjs"
import { mutateProgram, sampleProgram } from "../src/sample.mjs"

const fixture = (name) => new URL(`../../lang-cli/test/fixtures/${name}/language.lang`, import.meta.url)
const tweet = compileDefinition(readDefinition(fixture("tweet")))
const eth = compileDefinition(readDefinition(fixture("eth")))

test("sampled tweet programs parse with no diagnostics and references name earlier declarations of the right type", () => {
  for (let seed = 1; seed <= 60; seed++) {
    const s = sampleProgram(tweet, { seed, declarations: 8 })
    const p = parse(tweet, s.source)
    assert.deepEqual(p.diagnostics, [], `seed ${seed}:\n${s.source}`)
    assert.deepEqual(checkOntology(tweet, [p]).diagnostics.filter((d) => d.code === "LK0210" || d.code === "LK0211"), [], `seed ${seed}`)
    assert.equal(p.declarations.length, 8)
    assert.deepEqual(s.skipped, [])
  }
})

test("the sampler is deterministic", () => {
  assert.equal(sampleProgram(tweet, { seed: 42 }).source, sampleProgram(tweet, { seed: 42 }).source)
  assert.notEqual(sampleProgram(tweet, { seed: 42 }).source, sampleProgram(tweet, { seed: 43 }).source)
})

test("the eth slice's code fields carry doc examples (reconcile-1), so every code-bearing form is sampled", () => {
  const seen = new Set()
  for (let seed = 1; seed <= 10; seed++) {
    const s = sampleProgram(eth, { seed, declarations: 8 })
    assert.deepEqual(s.skipped, [])
    const p = parse(eth, s.source)
    assert.deepEqual(p.diagnostics, [], s.source)
    p.declarations.forEach((d) => seen.add(d.form))
  }
  assert.deepEqual([...seen].sort(), ["action", "contract", "object", "query"])
})

test("every mutant with an expected code raises it", () => {
  const seen = new Set()
  for (let seed = 1; seed <= 80; seed++) {
    const sampled = sampleProgram(tweet, { seed, declarations: 6 })
    const m = mutateProgram(tweet, sampled, { seed })
    seen.add(m.kind)
    if (!m.expect) continue
    const p = parse(tweet, m.source)
    const codes = [...p.diagnostics, ...checkOntology(tweet, [p]).diagnostics].map((d) => d.code)
    assert.ok(codes.includes(m.expect), `seed ${seed} ${m.kind}: expected ${m.expect}, got ${codes.join(", ")}\n${m.source}`)
  }
  assert.ok(seen.size >= 6, `mutation kinds seen: ${[...seen].join(", ")}`)
})
