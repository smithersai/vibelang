// reconcile-1: the ontology on the eth slice and in one pipeline with every installed extension (design 15.4,
// deferred by ontology-runtime). declaredOntology reads the parse-tree facts it was written against from the real
// parser; ./lazy swapped into a scratch copy of the slice runs examples/ledger.eth with the same output; `check`
// through the full extension set reports SO2101 and SO2102 on the order desk, LK0507 for a wrong runtime enum, and
// ES2101 on cases/bad.eth from the declared graph. With LANG_KIT_RECON1_LAZY_OUT set, the lazy run is written there.
import assert from "node:assert/strict"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { compileDefinition, parse } from "vibelang-lang"
import { main } from "vibelang-lang-cli"
import { captureIo, ethFixture } from "vibelang-lang-cli/testing"
import { declaredOntology } from "../src/ontology.mjs"
import { fixture, ontologyProject } from "./fixtures/support.mjs"
import { readDefinition } from "../../lang-dsl/src/node.mjs"

const L = compileDefinition(readDefinition(join(ethFixture(), "language.lang")))
const ledger = readFileSync(join(ethFixture(), "examples/ledger.eth"), "utf8")
async function vibeLang(root, ...argv) {
  const io = captureIo(root)
  const code = await main(argv, io)
  return { code, out: io.out.join(""), err: io.err.join("") }
}

test("declaredOntology on the parsed eth slice: the parse-tree facts it reads are the parser's", () => {
  const extra = "object Wallet {\n  key address\n  link owners: Holder[] = []\n}\n"
  const programs = [parse(L, ledger, { file: "examples/ledger.eth" }), parse(L, extra, { file: "wallet.eth" })]
  for (const p of programs) assert.deepEqual(p.diagnostics, [])
  // Role fields as field states: a `key` literal, a `backing` ref, `prop`/`link` records of named parts.
  const coin = programs[0].declarations.find((d) => d.name === "CoinToken")
  assert.deepEqual([coin.fields.key.state, coin.fields.key.value, coin.fields.backing.state, coin.fields.backing.names], ["literal", "address", "ref", ["Coin"]])
  assert.deepEqual(coin.fields.props.records.map((r) => [r.name.text, r.type.text, r.body.text]), [["supply", "bigint", "1000 ether"]])
  // A written `[]` of a link is no token of the parse (ontology-runtime assumed an `op` token): it lies between the
  // `to` token and the body island, where declaredOntology and the lowering both read it.
  const owners = programs[1].declarations[0].fields.links.records[0]
  assert.ok(!programs[1].declarations[0].statements[1].values.some((v) => v.kind === "op"))
  assert.equal(extra.slice(owners.to.end, owners.body.start), "[] = ")
  // A `require` statement: rule "require", parts.cond as written, parts.message a string token.
  const pay = programs[0].declarations.find((d) => d.name === "Pay")
  const requires = pay.statements.filter((s) => s.rule === "require")
  assert.deepEqual(requires.map((s) => [s.parts.cond.text, s.parts.message.kind, s.parts.message.value]), [["amount > 0n", "string", "amount must be positive"], ["amount <= 500 ether", "string", "a payment is at most 500 ether"]])

  const g = declaredOntology(L, programs)
  assert.deepEqual(g.diagnostics, [])
  const holder = g.objects.find((o) => o.type === "Holder"), token = g.objects.find((o) => o.type === "CoinToken")
  assert.deepEqual([holder.declared, holder.key, holder.fields.map((f) => [f.name, f.kind, f.type])], [true, "address", [["balance", "code", "bigint"]]])
  assert.deepEqual([token.backing, token.fields.map((f) => [f.name, f.kind, f.type, f.list])], ["Coin", [["supply", "code", "bigint", false], ["treasury", "ref", "Holder", false]]])
  assert.deepEqual(g.links.filter((k) => k.from !== "ObjectType" && k.from !== "ActionType"), [
    { from: "CoinToken", field: "treasury", to: "Holder", many: false, required: false },
    { from: "Wallet", field: "owners", to: "Holder", many: true, required: false },
  ])
  const action = g.actions.find((a) => a.name === "Pay")
  assert.deepEqual([action.on, action.params, action.runtimeRules.map((r) => [r.condition, r.message, r.line])], ["CoinToken", ["to", "amount"], [["amount > 0n", "amount must be positive", 26], ["amount <= 500 ether", "a payment is at most 500 ether", 27]]])
})

test("./lazy swapped into a scratch copy of the slice runs examples/ledger.eth with the same output", { timeout: 300_000 }, async () => {
  const s = ontologyProject({ from: ethFixture() })
  try {
    const own = await vibeLang(s.root, "run", "examples/ledger.eth")
    assert.equal(own.code, 0, own.err)
    // The slice's own constructors are replaced by the generic ones of vibelang-lang-ontology/lazy; its types stay.
    const path = join(s.root, "src/Ontology.vibe"), before = readFileSync(path, "utf8")
    let text = before.replace(/export error RequireFailed \{[\s\S]*?\n\}\n/, "import { RequireFailed } from \"vibelang-lang-ontology/lazy\"\nexport { RequireFailed }\n")
    for (const name of ["prop", "link", "objectType", "actionType"]) text = text.replace(new RegExp(`(/\\*\\*[^\\n]*\\*/\\n)?export function ${name}\\b[\\s\\S]*?\\n\\}\\n`), "")
    text += "\nexport { actionType, link, objectType, prop } from \"vibelang-lang-ontology/lazy\"\n"
    assert.doesNotMatch(text, /export function (prop|link|objectType|actionType)\b|export error RequireFailed/)
    writeFileSync(path, text)
    const lazy = await vibeLang(s.root, "run", "examples/ledger.eth")
    assert.equal(lazy.code, 0, lazy.err)
    assert.equal(lazy.out, own.out)
    assert.match(lazy.out, /^Balances: \{ treasury: 1000000000000000000000000n, supply: 1000000000000000000000n \}\nSettle: \{ receipt: \{ [^\n]*amount: 400000000000000000000n \}, treasury: 1000400000000000000000000n \}\n$/)
    // The action's require rules fail with the lazy runtime's RequireFailed before its body (which needs a contract
    // binding the generic runtime does not have); `problems` exists only on the lazy runtime's object types.
    writeFileSync(join(s.root, "examples/probe.eth"), `${ledger}
const bob = "0x00000000000000000000000000000000000000b0"
const refused = (e: unknown): Fx<{ readonly rule: string; readonly message: string }> => Effect.flip(e as Fx<unknown>) as Fx<{ readonly rule: string; readonly message: string }>

query Probe on Local () {
  const coin = CoinToken(0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48)
  const zero = try refused(Pay.as(bob)(coin, bob, 0n))
  const big = try refused(Pay.as(bob)(coin, bob, 501 ether))
  const lazyOnly = (CoinToken as unknown as { readonly problems: ReadonlyArray<string> }).problems
  return { zero: zero.message, big: big.rule, props: CoinToken.propertyNames, links: CoinToken.linkNames, problems: lazyOnly.length }
}
`)
    const probe = await vibeLang(s.root, "run", "examples/probe.eth", "--only", "Probe")
    assert.equal(probe.code, 0, probe.err)
    assert.equal(probe.out, "Probe: { zero: \"amount must be positive\", big: \"amount <= 500 ether\", props: [\"supply\"], links: [\"treasury\"], problems: 0 }\n")
    if (process.env.LANG_KIT_RECON1_LAZY_OUT) writeFileSync(process.env.LANG_KIT_RECON1_LAZY_OUT, JSON.stringify({ ownRuntime: own.out, lazyRuntime: lazy.out, probe: probe.out, ontologyVibe: { before: before.length, after: text.length } }, null, 2))
  } finally {
    s.cleanup()
  }
})

test("check with every installed extension: SO2101 and SO2102 on the order desk, LK0507 for a wrong runtime enum", { timeout: 300_000 }, async () => {
  const s = ontologyProject({ from: fixture("shopops") })
  try {
    const r = JSON.parse((await vibeLang(s.root, "check", "shop.ops", "--json")).out)
    assert.deepEqual(r.diagnostics.map((d) => `${d.code} ${d.line}:${d.column}`), ["SO2101 3:16", "SO2102 3:27"])
    const path = join(s.root, "src/index.vibe")
    writeFileSync(path, readFileSync(path, "utf8").replace("\"shipped\" | \"refunded\"", "\"shipped\" | \"returned\""))
    const wrong = await vibeLang(s.root, "check", "shop.ops", "--json")
    assert.equal(wrong.code, 1)
    assert.deepEqual(JSON.parse(wrong.out).diagnostics.map((d) => d.code).sort(), ["LK0507", "LK0507", "SO2101", "SO2102"])
  } finally {
    s.cleanup()
  }
})

test("check on cases/bad.eth reports ES2101 from the declared graph, once, and not when the object is keyed by address", { timeout: 300_000 }, async () => {
  const s = ontologyProject({ from: ethFixture() })
  try {
    const r = JSON.parse((await vibeLang(s.root, "check", "cases/bad.eth", "--json")).out)
    assert.deepEqual(r.diagnostics.filter((d) => d.code === "ES2101").map((d) => `${d.line}:${d.column} ${d.text}`), ["22:7 An object that implements a contract is keyed by address. (`key` is \"string\")"])
    assert.deepEqual(r.diagnostics.map((d) => d.code), ["LK0110", "LK0110", "LK0104", "LK0105", "SOL", "ES2101", "LK0006"])
    const path = join(s.root, "cases/bad.eth")
    writeFileSync(path, readFileSync(path, "utf8").replace("object Backed {\n  key string", "object Backed {\n  key address"))
    const fixed = JSON.parse((await vibeLang(s.root, "check", "cases/bad.eth", "--json")).out)
    assert.ok(!fixed.diagnostics.some((d) => d.code === "ES2101"), JSON.stringify(fixed.diagnostics.map((d) => d.code)))
  } finally {
    s.cleanup()
  }
})
