// Core additions of code-forms (design 5.6, 6): header parts, islands, code bodies with host and statement-rule
// statements, foreign bodies under their dialect, optional pattern groups and the word type.
import assert from "node:assert/strict"
import { test } from "node:test"
import { compileDefinition, lower, parse } from "../src/index.mjs"
import { eth } from "./support.mjs"

const text = (src, v) => src.slice(v.start, v.end)
const codes = (p) => p.diagnostics.map((d) => `${d.code} ${d.line}:${d.column}`)

test("header parts: a lead word and its value, and a code:params island that spans lines", () => {
  const src = "action Pay on CoinToken (to: Address,\n  amount: bigint = 1n) {\n  return amount\n}\n"
  const p = parse(eth, src), [d] = p.declarations
  assert.deepEqual(codes(p), [])
  assert.equal(d.header.parts.target.text, "CoinToken")
  assert.deepEqual([d.header.parts.params.kind, d.header.parts.params.code, d.header.parts.params.text], ["code", "params", "to: Address,\n  amount: bigint = 1n"])
  assert.equal(text(src, d.header.parts.params), d.header.parts.params.text)
  assert.deepEqual([d.fields.target.state, d.fields.target.names], ["ref", ["CoinToken"]])
  assert.equal(d.fields.params.state, "code")
})

test("a lead word without a fitting value is LK0102; a missing optional part is absent", () => {
  const bad = parse(eth, "query Q on 3 () {\n  return 1n\n}\n")
  assert.deepEqual(bad.diagnostics.map((d) => [d.code, d.text]), [["LK0102", "`on` needs a word."], ["LK0001", "Unexpected `3` after the header of `query Q`."]])
  const [d] = parse(eth, "query Q {\n  return 1n\n}\n").declarations
  assert.deepEqual([d.fields.chain.state, d.fields.params.state, d.fields.run.state], ["absent", "absent", "code"])
})

test("islands: code:type ends at the pattern's `=` but not at `=>`; a code:expression runs to the statement end across open brackets", () => {
  const src = "object O {\n  key address\n  prop f: (a: bigint) => bigint = (a) => a == 1n\n  prop g: string = effect {\n    return \"}\" // }\n  } // trailing\n}\n"
  const p = parse(eth, src), [d] = p.declarations
  assert.deepEqual(codes(p), [])
  const [f, g] = d.fields.props.records
  assert.equal(f.type.text, "(a: bigint) => bigint")
  assert.equal(f.body.text, "(a) => a == 1n")
  assert.equal(g.body.text, "effect {\n    return \"}\" // }\n  }")
  assert.deepEqual([g.body.kind, g.body.code, g.name.kind], ["code", "expression", "word"])
  assert.deepEqual(d.comments.map((c) => text(src, c)), ["// }", "// trailing"])
  assert.deepEqual(d.statements.map((s) => text(src, s)), ["key address", "prop f: (a: bigint) => bigint = (a) => a == 1n", "prop g: string = effect {\n    return \"}\" // }\n  }"])
})

test("optional pattern groups: `link x: T[] = ...` and `link x: T = ...` both match", () => {
  const src = "object O {\n  key address\n  link many: Holder[] = self.key\n  link one: Holder = self.key\n}\n"
  const p = parse(eth, src)
  assert.deepEqual(codes(p), [])
  assert.deepEqual(p.declarations[0].fields.links.records.map((r) => [r.name.text, r.to.text, r.body.text]), [["many", "Holder", "self.key"], ["one", "Holder", "self.key"]])
  assert.deepEqual(codes(parse(eth, "object O {\n  key address\n  link x Holder = 1\n}\n")), ["LK0103 3:10"])
})

test("optional groups in a record form's token patterns, and the word type", () => {
  const L = compileDefinition({
    kit: 1, name: "links", extension: ".lk", runtime: { module: "links" },
    forms: { obj: { type: "Obj", fields: {
      label: { type: "word" },
      links: { key: false, repeat: true, default: [], pattern: [{ name: "name", type: "word" }, { lit: "->" }, { name: "to", type: "word" }, { optional: [{ lit: "via" }, { name: "via", type: "string" }] }] },
    } } },
  })
  const src = "obj A {\n  label alpha\n  org -> Org\n  owner -> User via \"owner_id\"\n}\n"
  const l = lower(L, src)
  assert.deepEqual(l.diagnostics, [])
  assert.match(l.code, /label: "alpha", links: \[\{ name: "org", to: "Org" \}, \{ name: "owner", to: "User", via: "owner_id" \}\]/)
  assert.deepEqual(codes(parse(L, "obj A {\n  org -> Org via 3\n}\n")), ["LK0103 2:18"])
  assert.deepEqual(codes(parse(L, "obj A {\n  label \"quoted\"\n}\n")), ["LK0102 2:9"])
})

test("code:block: host statements, statement-rule statements with their parts, and a non-matching rule word is host code", () => {
  const src = "query Q (n: bigint) {\n  const x = { a: [1, 2] }; require n > 0n else \"positive\" // why\n  require(n)\n  if (n > 1n) {\n    require n < 9n else 'small'\n  }\n  return x\n}\n"
  const p = parse(eth, src), [d] = p.declarations
  assert.deepEqual(codes(p), [])
  assert.deepEqual(d.statements.map((s) => [s.host ? "host" : s.rule, text(src, s)]), [
    ["host", "const x = { a: [1, 2] }"],
    ["require", "require n > 0n else \"positive\""],
    ["host", "require(n)"],
    ["host", "if (n > 1n) {\n    require n < 9n else 'small'\n  }"],
    ["require", "require n < 9n else 'small'"],
    ["host", "return x"],
  ])
  const rule = d.statements[1]
  assert.deepEqual([rule.parts.cond.text, rule.parts.cond.code, rule.parts.message.text], ["n > 0n", "expression", "\"positive\""])
  assert.equal(d.fields.run.island.text, src.slice(d.body.start + 1, d.body.end - 1))
  assert.deepEqual(d.comments.map((c) => text(src, c)), ["// why"])
})

test("statement rules apply only in the forms they list (an object body has no `require`)", () => {
  assert.deepEqual(codes(parse(eth, "object O {\n  key address\n  require ok else \"x\"\n}\n")), ["LK0101 3:3"])
})

test("code:foreign: the body is one island, ended under its dialect", () => {
  const sol = "contract C solidity {\n  string s = \"}\"; // }\n  /* } */\n}\nconst after = 1\n"
  const [c] = parse(eth, sol).declarations
  assert.deepEqual([c.fields.artifact.island.code, c.fields.artifact.island.dialect], ["foreign", "c"])
  assert.equal(c.fields.artifact.island.text, "\n  string s = \"}\"; // }\n  /* } */\n")
  const vy = "contract V vyper {\n  n: public(uint256)  # }\n}\n"
  const [v] = parse(eth, vy).declarations
  assert.deepEqual([v.fields.artifact.island.dialect, v.end], ["python", vy.length - 1])
  const [a] = parse(eth, "abi A {\n  function f() view returns (uint256)\n}\n").declarations
  assert.deepEqual([a.keyword, a.fields.language.value, a.fields.language.source], ["abi", "abi", "default"])
})

test("required fields of code-bearing forms are checked (LK0105), and a body is required unless optional (LK0007)", () => {
  assert.deepEqual(codes(parse(eth, "object Keyless {\n  prop a: bigint = 1n\n}\n")), ["LK0105 1:8"])
  assert.deepEqual(codes(parse(eth, "query Q\n")), ["LK0007 1:1"])
  assert.deepEqual(codes(parse(eth, "query Open {\n  return 1n\n")), ["LK0006 1:12"])
  assert.deepEqual(codes(parse(eth, "contract C from \"./C.sol\"\n")), [])
})

test("a duplicate non-repeat keyed statement in a code-bearing form is LK0104", () => {
  assert.deepEqual(codes(parse(eth, "object O {\n  key address\n  key string\n}\n")), ["LK0104 3:3"])
})

test("the eth slice's examples parse with no diagnostics", async () => {
  const { readFileSync } = await import("node:fs")
  const { fixtureDir } = await import("./support.mjs")
  for (const file of ["examples/ledger.eth", "examples/units.eth", "cases/boom-forms.eth"]) assert.deepEqual(codes(parse(eth, readFileSync(new URL(file, fixtureDir("eth")), "utf8"))), [], file)
})

test("a rule keyword followed by a space must match its pattern (LK0103 on that line, ok false); a nested one too", () => {
  const src = "query Q (n: bigint) {\n  require n > 0n\n  if (n > 1n) {\n    require n < 9n else `t ${n}`\n  }\n}\n"
  const p = parse(eth, src), [d] = p.declarations
  assert.deepEqual(codes(p), ["LK0103 2:17", "LK0103 4:25"])
  assert.deepEqual(d.statements.filter((s) => s.rule).map((s) => [text(src, s), s.ok]), [["require n > 0n", false], ["require n < 9n else `t ${n}`", false]])
})

test("an unclosed code-bearing body takes the indented lines below it, as a record form's does", () => {
  const src = "const ok = 1\nquery C on Mainnet (z: bigint) {\n  return z\nconst after = 2\n"
  const p = parse(eth, src), [d] = p.declarations
  assert.deepEqual(codes(p), ["LK0006 2:32"])
  assert.equal(text(src, d), "query C on Mainnet (z: bigint) {\n  return z")
  assert.equal(d.body, undefined)
  assert.deepEqual(p.host.map((h) => text(src, h)), ["const ok = 1\n", "\nconst after = 2\n"])
})
