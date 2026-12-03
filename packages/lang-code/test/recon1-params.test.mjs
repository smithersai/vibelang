// reconcile-1 (ontology-runtime's contract change): one parameter reader. The lowered actionType meta and
// declaredOntology list the same parameters, also where the old raw-text split misread them: a `<` or a comma inside a
// string, template or comment, a comparison default, and a destructured parameter.
import assert from "node:assert/strict"
import { test } from "node:test"
import { compileDefinition, lower, parse } from "vibelang-lang"
import { parameters } from "vibelang-lang/scan"
// Cross-package (reconcile-1): lang-code has no link: edge to lang-ontology, so the module is imported by path.
import { declaredOntology } from "../../lang-ontology/src/ontology.mjs"
import { lowerAsync } from "../src/index.mjs"
import { parameters as emitted } from "../src/emit.mjs"
import { readDefinition } from "../../lang-dsl/src/node.mjs"

const eth = compileDefinition(readDefinition(new URL("../../lang-cli/test/fixtures/eth/language.lang", import.meta.url).href))
const PARAMS = [
  ['(note: string = "a<b, c", y: number)', ["note", "y"]],
  ["(note: string = `x${a < b}, ${c}`, y: number)", ["note", "y"]],
  ["(cmp: boolean = a<b, y: number)", ["cmp", "y"]],
  ["(g: Generic<A, B> = make<A, B>(1, 2), h: number)", ["g", "h"]],
  ["(/* a, b */ z: number, w: string)", ["z", "w"]],
  ["({ a, b }: Pair, [c, d]: [number, number], e: number)", ["{ a, b }", "[c, d]", "e"]],
  ["(to: Address, amount: bigint)", ["to", "amount"]],
]

test("vibelang-lang-code lowers with the scanner's reader (one function, not a copy)", () => {
  assert.equal(emitted, parameters)
})

for (const [params, names] of PARAMS) {
  test(`action params ${params}: the lowered meta and the declared graph agree`, async () => {
    const source = `object Box {\n  key address\n}\n\naction Act on Box ${params} {\n  return 1n\n}\n`
    const program = parse(eth, source, { file: "p.eth" })
    assert.deepEqual(program.diagnostics, [])
    const declared = declaredOntology(eth, [program]).actions.find((a) => a.name === "Act")
    assert.deepEqual(declared.params, names)
    const lowered = await lowerAsync(eth, source, { file: "p.eth", runtime: "eth-slice" })
    const meta = /actionType\(\{ name: "Act", params: \[(.*?)\] \}/.exec(lowered.code)
    assert.ok(meta, lowered.code)
    assert.deepEqual(JSON.parse(`[${meta[1]}]`), ["self", ...names])
    assert.match(lower(eth, source, { file: "p.eth" }).diagnostics.map((d) => d.code).join(" "), /LK0309/, "the core lowerer alone does not emit the action")
  })
}
