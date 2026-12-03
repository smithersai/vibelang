// The declared graph of the lazy strategy (design 9.7) on hand-built parse trees of the eth slice: object types from
// role-tagged fields (key, backing, title, prop, link with many), actions (on, params, run-time `require` rules),
// the merge with the definition's graph, LK0211 for a name declared both ways and LK0102 for a reserved member.
// The trees are built by hand in this wave because the parser reads islands only once code-forms lands (15.1).
import assert from "node:assert/strict"
import { test } from "node:test"
import { compileDefinition, parse, positionAt } from "vibelang-lang"
import { ethFixture, tweetFixture } from "vibelang-lang-cli/testing"
import { checkOntology, declaredOntology } from "../src/ontology.mjs"
import { paramNames } from "../src/declared.mjs"
import { readDefinition } from "../../lang-dsl/src/node.mjs"

const eth = compileDefinition(readDefinition(`${ethFixture()}/language.lang`))
const tweet = compileDefinition(readDefinition(`${tweetFixture()}/language.lang`))

const SOURCE = `contract Coin solidity {
}
object Holder {
  key address
  prop balance: bigint = self.read.balanceOf(self.key)
}
object CoinToken {
  key address
  implements Coin
  title symbol
  prop supply: bigint = 1000 ether
  link treasury: Holder = "0x00000000000000000000000000000000000000a1"
  link holders: Holder[] = effect { return [] }
}
action Pay on CoinToken (to: Address, amount: bigint, memo: Map<string, bigint> = new Map()) {
  require amount > 0n else "amount must be positive"
  require amount <= 500 ether else "a payment is at most 500 ether"
  return amount
}
`

/** A token or island at the n-th occurrence of `text` in the source (spans as the parser makes them). */
function at(text, n = 0, after = 0) {
  let start = SOURCE.indexOf(text, after)
  for (let i = 0; i < n; i++) start = SOURCE.indexOf(text, start + 1)
  assert.ok(start >= 0, text)
  return { start, end: start + text.length }
}
const word = (text, n, after) => ({ kind: "word", text, value: text, ...at(text, n, after) })
const str = (text, after) => ({ kind: "string", text, value: JSON.parse(text), ...at(text, 0, after) })
const op = (text, after) => ({ kind: "op", text, value: text, ...at(text, 0, after) })
const island = (code, text, after) => ({ kind: "code", code, text, dialect: "vibe", ...at(text, 0, after) })

function declaration(form, keyword, name, fields, statements = []) {
  const k = at(`${keyword} ${name}`), d = { start: k.start, end: k.end }
  const close = SOURCE.indexOf("\n}", k.start) + 2
  return {
    form, keyword, keywordSpan: { start: k.start, end: k.start + keyword.length }, type: eth.forms.find((f) => f.id === form).type, name,
    nameSpan: { start: k.start + keyword.length + 1, end: k.end }, exported: false, indent: "", line: positionAt(SOURCE, d.start).line,
    header: { parts: {} }, body: { start: SOURCE.indexOf("{", k.end), end: close }, statements, comments: [], fields, ok: true, start: d.start, end: close,
  }
}
function linkStatement(name, to, many, body) {
  const n = word(name, 0, at("object CoinToken").start), after = n.start
  const values = [n, op(":", after), word(to, 0, n.end), ...(many ? [op("[]", n.end)] : []), op("=", n.end), island("expression", body, n.end)]
  return { start: n.start, end: values[values.length - 1].end, field: "links", key: [word("link", 0, n.start - 5)], values, parts: { name: n, to: values[2], body: values[values.length - 1] }, ok: true }
}

function program() {
  const holderAt = at("object Holder").start, tokenAt = at("object CoinToken").start, payAt = at("action Pay").start
  const contract = declaration("contract", "contract", "Coin", { language: { state: "literal", value: "solidity", source: "written", spans: [at("solidity")] }, source: { state: "absent" }, artifact: { state: "code", island: island("foreign", "\n", 0) } })
  const holder = declaration("object", "object", "Holder", {
    key: { state: "literal", value: "address", source: "written", spans: [at("address", 0, holderAt)] },
    backing: { state: "absent" }, title: { state: "absent" },
    props: { state: "records", records: [{ name: word("balance", 0, holderAt), type: island("type", "bigint", holderAt), body: island("expression", "self.read.balanceOf(self.key)", holderAt) }] },
    links: { state: "records", records: [] },
  })
  const treasury = linkStatement("treasury", "Holder", false, '"0x00000000000000000000000000000000000000a1"')
  const holders = linkStatement("holders", "Holder", true, "effect { return [] }")
  const token = declaration("object", "object", "CoinToken", {
    key: { state: "literal", value: "address", source: "written", spans: [at("address", 0, tokenAt)] },
    backing: { state: "ref", names: ["Coin"], spans: [at("Coin", 0, tokenAt)] },
    title: { state: "literal", value: "symbol", source: "written", spans: [at("symbol", 0, tokenAt)] },
    props: { state: "records", records: [{ name: word("supply", 0, tokenAt), type: island("type", "bigint", at("supply").start), body: island("expression", "1000 ether", tokenAt) }] },
    links: { state: "records", records: [treasury.parts, holders.parts] },
  }, [treasury, holders])
  const rule = (cond, message) => {
    const c = island("expression", cond, payAt), m = str(message, payAt)
    return { start: c.start - "require ".length, end: m.end, field: "run", key: [], values: [c, op("else", c.end), m], parts: { cond: c, message: m }, rule: "require", ok: true }
  }
  const pay = declaration("action", "action", "Pay", {
    target: { state: "ref", names: ["CoinToken"], spans: [at("CoinToken", 0, payAt)] },
    params: { state: "code", island: island("params", "(to: Address, amount: bigint, memo: Map<string, bigint> = new Map())", payAt) },
    run: { state: "code", island: island("block", "return amount", payAt) },
  }, [rule("amount > 0n", '"amount must be positive"'), rule("amount <= 500 ether", '"a payment is at most 500 ether"'), { ...at("return amount"), field: "run", key: [], values: [], host: true, ok: true }])
  return { file: "ledger.eth", source: SOURCE, declarations: [contract, holder, token, pay], host: [], imports: [], hostNames: [], diagnostics: [] }
}

test("object types from role-tagged fields: key, title, backing, one field per prop and per link, many from `[]`", () => {
  const g = declaredOntology(eth, [program()])
  assert.deepEqual(g.diagnostics, [])
  const token = g.objects.find((o) => o.type === "CoinToken")
  assert.deepEqual({ form: token.form, key: token.key, title: token.title, backing: token.backing, declared: token.declared }, { form: "object", key: "address", title: "symbol", backing: "Coin", declared: true })
  assert.deepEqual(token.fields.map((f) => [f.name, f.kind, f.type, f.list]), [["supply", "code", "bigint", false], ["treasury", "ref", "Holder", false], ["holders", "ref", "Holder", true]])
  assert.deepEqual(g.objects.find((o) => o.type === "Holder").fields.map((f) => `${f.name}: ${f.type}`), ["balance: bigint"])
  assert.deepEqual(g.links.filter((l) => l.from === "CoinToken"), [{ from: "CoinToken", field: "treasury", to: "Holder", many: false, required: false }, { from: "CoinToken", field: "holders", to: "Holder", many: true, required: false }])
  // The definition's graph is kept: the form types are object types too.
  assert.ok(["ContractDef", "ObjectType", "ActionType", "Query"].every((t) => g.objects.some((o) => o.type === t && !o.declared)))
})

test("actions: `on`, parameter names (generic commas kept together) and one run-time rule per `require`, as written", () => {
  const pay = declaredOntology(eth, [program()]).actions.find((a) => a.name === "Pay")
  assert.equal(pay.declared, true)
  assert.equal(pay.on, "CoinToken")
  assert.deepEqual(pay.params, ["to", "amount", "memo"])
  assert.deepEqual(pay.runtimeRules, [
    { kind: "runtime", keyword: "require", condition: "amount > 0n", message: "amount must be positive", line: 16 },
    { kind: "runtime", keyword: "require", condition: "amount <= 500 ether", message: "a payment is at most 500 ether", line: 17 },
  ])
  assert.deepEqual(pay.rules, [], "run-time rules are never compile-time rules")
  assert.deepEqual(paramNames("()"), [])
  assert.deepEqual(paramNames("(a: Array<Map<string, number>>, ...rest: string[])"), ["a", "rest"])
  assert.deepEqual(paramNames("(f: (x: number, y: number) => number, g = (a, b) => a)"), ["f", "g"])
})

test("paramNames reads code only: `<` and commas in strings, templates and comments, a comparison default, destructuring", () => {
  const cases = [
    ['(note: string = "a<b, c", y: number)', ["note", "y"]],
    ["(note: string = `x${a < b}, ${c}`, y: number)", ["note", "y"]],
    ["(cmp: boolean = a<b, y: number)", ["cmp", "y"]],
    ["(g: Generic<A, B> = make<A, B>(1, 2), h: number)", ["g", "h"]],
    ["(/* a, b */ z: number, w: string)", ["z", "w"]],
    ["(a: number, // trailing, comment\n b: string)", ["a", "b"]],
    ["(x = '>', y: Map<string, (a: 1, b: 2) => void>)", ["x", "y"]],
    ["({ a, b }: Pair, [c, d]: [number, number], e: number,)", ["{ a, b }", "[c, d]", "e"]],
  ]
  for (const [source, names] of cases) assert.deepEqual(paramNames(source), names, source)
})

test("LK0102 for a reserved member name, at the member; LK0211 for a name declared in source and in the definition", () => {
  const p = program()
  p.declarations[1].fields.props.records[0].name = { ...p.declarations[1].fields.props.records[0].name, text: "read", value: "read" }
  const withDefinitionObject = compileDefinition({ ...eth.definition, ontology: { ...eth.definition.ontology, objects: { CoinToken: { key: "address", fields: { address: { type: "string" } } } } } })
  const g = declaredOntology(withDefinitionObject, [p])
  assert.deepEqual(g.diagnostics.map((d) => `${d.code} ${d.line}:${d.column}`), ["LK0102 5:8", "LK0211 7:8"])
  assert.match(g.diagnostics[0].text, /`read` is reserved/)
  assert.match(g.diagnostics[1].text, /declared in source as an object type and also in the definition's ontology/)
  assert.equal(g.objects.filter((o) => o.type === "CoinToken").length, 1, "the definition's CoinToken is kept, the source one is not added twice")
  // LK0211 is a duplicate within one file (design 8.4): another module may declare its own type of the same name.
  // The merged graph keeps the first one, with its links only.
  const twice = declaredOntology(eth, [program(), { ...program(), file: "other.eth" }])
  assert.deepEqual(twice.diagnostics, [])
  assert.equal(twice.objects.filter((o) => o.type === "CoinToken").length, 1)
  assert.equal(twice.links.filter((l) => l.from === "CoinToken").length, 2)
  const q = program(), again = { ...q, declarations: [...q.declarations, { ...q.declarations[2], line: 40 }] }
  assert.deepEqual(declaredOntology(eth, [again]).diagnostics.map((d) => `${d.code} ${d.file}`), ["LK0211 ledger.eth"])
})

test("check over two modules that each declare `object Thing`: no LK0211; a duplicate inside one file still is", () => {
  const thing = "object Thing {\n  key address\n}\n"
  const two = checkOntology(eth, [parse(eth, thing, { file: "a.eth" }), parse(eth, thing, { file: "b.eth" })]).diagnostics
  assert.deepEqual(two.filter((d) => d.code === "LK0211"), [])
  const one = checkOntology(eth, [parse(eth, thing + thing, { file: "a.eth" })]).diagnostics
  assert.deepEqual(one.filter((d) => d.code === "LK0211").map((d) => `${d.file}:${d.line}:${d.column}`), ["a.eth:4:8"])
})

test("checkOntology reports the declared graph's diagnostics and evaluates definition rules (ES2101) over object declarations", () => {
  const p = program()
  assert.deepEqual(checkOntology(eth, [p]).diagnostics, [])
  // A backed object keyed by hash breaks BackedByAddress.
  p.declarations[2].fields.key = { state: "literal", value: "hash", source: "written", spans: [at("address", 0, at("object CoinToken").start)] }
  p.declarations[1].fields.props.records[0].name = { ...p.declarations[1].fields.props.records[0].name, text: "write", value: "write" }
  const r = checkOntology(eth, [p])
  // The reserved member name is LK0102 of the lowering (vibelang-lang-code), not repeated here (reconcile-1).
  assert.deepEqual(r.diagnostics.map((d) => `${d.code} ${d.line}:${d.column}`), ["ES2101 8:7"])
  assert.deepEqual(declaredOntology(eth, [p]).diagnostics.map((d) => `${d.code} ${d.line}:${d.column}`), ["LK0102 5:8"])
  // An object whose backing names nothing in the program is undecided, not an error.
  p.declarations.splice(0, 1)
  assert.deepEqual(checkOntology(eth, [p]).diagnostics.map((d) => d.code), [])
})

test("a language with no lazy forms gets the definition's graph unchanged", () => {
  const g = declaredOntology(tweet, [])
  assert.deepEqual(g, { objects: tweet.objects, links: tweet.links, actions: tweet.actions, diagnostics: [] })
})
