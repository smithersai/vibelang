// The sampler on code-bearing forms (design 5.6, 10.10): island text comes from the first `backticked` example in
// a code field's doc; a form that needs an island without one is listed in `skipped`.
import assert from "node:assert/strict"
import { test } from "node:test"
import { compileDefinition, parse } from "vibelang-lang"
import { readDefinition } from "../../lang-dsl/src/node.mjs"
import { sampleProgram } from "../src/sample.mjs"

const fixture = (name, file = "language.lang") => new URL(`../../lang-cli/test/fixtures/${name}/${file}`, import.meta.url)
const ethDefinition = readDefinition(fixture("eth"))

/** The eth slice with doc examples on its code fields, as a language author would write them. */
function documented() {
  const d = structuredClone(ethDefinition), F = d.forms
  F.contract.keywords = ["contract"]
  d.enums.ContractLanguage = ["solidity"]
  F.contract.fields.language.default = { keyword: { contract: "solidity" } }
  F.contract.fields.artifact.doc = "The contract body, for example `uint256 public total;`"
  F.object.fields.props.doc = "A property: `supply: bigint = 1000n`"
  F.object.fields.links.doc = "A link: `treasury: ObjectType = \"0x00000000000000000000000000000000000000a1\"`"
  F.action.fields.params.doc = "Parameters, for example `to: Address, amount: bigint`"
  F.action.fields.run.doc = "The body: `require amount > 0n else \"positive\"; return amount`"
  F.query.fields.params.doc = "`floor: bigint = 1n`"
  F.query.fields.chain.doc = "`Local`"
  F.query.fields.run.doc = "`require floor > 0n else \"no\"; return floor`"
  return compileDefinition(d)
}

test("with doc examples every code-bearing form of the eth slice is sampled, and the kit parser accepts the programs", () => {
  const L = documented(), seen = new Set()
  for (let seed = 1; seed <= 40; seed++) {
    const s = sampleProgram(L, { seed, declarations: 8 })
    assert.deepEqual(s.skipped, [])
    const p = parse(L, s.source)
    assert.deepEqual(p.diagnostics, [], `seed ${seed}:\n${s.source}`)
    p.declarations.forEach((d) => seen.add(d.form))
    for (const d of p.declarations.filter((x) => x.form === "action" || x.form === "query")) assert.ok(d.statements.some((x) => x.rule === "require"), `seed ${seed}: ${d.name} has its require rule`)
  }
  assert.deepEqual([...seen].sort(), ["action", "contract", "object", "query"])
})

test("island text is taken verbatim from the examples", () => {
  const L = documented()
  const all = Array.from({ length: 20 }, (_, i) => sampleProgram(L, { seed: i + 1 }).source).join("\n")
  assert.match(all, /\(to: Address, amount: bigint\) \{\n  require amount > 0n else "positive"\n  return amount\n\}/)
  assert.match(all, /contract ContractDef\d+( solidity)? \{\n  uint256 public total;\n\}/)
  assert.match(all, /prop supply: bigint = 1000n/)
})

/** The eth slice with every code field's doc removed (the shared fixture documents them since reconcile-1). */
function undocumented() {
  const d = structuredClone(ethDefinition)
  for (const form of Object.values(d.forms)) for (const field of Object.values(form.fields)) delete field.doc
  return d
}

test("without examples the code-bearing forms are skipped, never guessed", () => {
  const ethDefinition = undocumented()
  const L = compileDefinition(ethDefinition)
  const s = sampleProgram(L, { seed: 3 })
  assert.deepEqual(s.skipped, ["contract", "object", "action", "query"])
  assert.equal(s.source, "")
  const one = structuredClone(ethDefinition)
  one.forms.query.fields.run.doc = "`return 1n`"
  assert.deepEqual(sampleProgram(compileDefinition(one), { seed: 3, forms: ["query"] }).skipped, ["query"], "params has no example yet")
  one.forms.query.fields.params.doc = "`n: bigint = 1n`"
  const q = sampleProgram(compileDefinition(one), { seed: 3, forms: ["query"] })
  assert.deepEqual(q.skipped, [])
  assert.match(q.source, /^query Query1( on \w+)? \(n: bigint = 1n\) \{\n  return 1n\n\}/)
})

test("a language without code-bearing forms samples as before (kodylang's object form has none)", async () => {
  const kody = compileDefinition((await import(new URL("../../lang-code/test/fixtures/kody/language.mjs", import.meta.url).href)).default)
  for (let seed = 1; seed <= 10; seed++) {
    const s = sampleProgram(kody, { seed })
    assert.deepEqual(s.skipped, [])
    assert.deepEqual(parse(kody, s.source).diagnostics, [], s.source)
  }
})
