// Emission modes (design 5.6): call, call with a block body, lazy object and action, hooks; flat templates;
// line preservation one to one; segments back to names and islands.
import assert from "node:assert/strict"
import { test } from "node:test"
import { compileDefinition, lower, toSource } from "vibelang-lang"
import { countNewlines as nl } from "vibelang-lang/scan"
import { lowerAsync, plugin } from "../src/index.mjs"
import { json, parameters, render } from "../src/emit.mjs"
import { runKodyGate } from "./fixtures/kody-gate.mjs"
import { at, eth, withHooks } from "./fixtures/support.mjs"

const body = (l) => l.code.slice(l.preludeLength)

test("call emission: a contract's loader value spreads into the meta; the declaration keeps its line count", async () => {
  const source = "contract C solidity {\n  uint256 public n;\n  // two\n}\nconst after = 1\n"
  const l = await lowerAsync(eth, source, withHooks())
  assert.equal(body(l), "export const C = __eth.contract({ name: \"C\", language: \"solidity\", abi: [] as const, bytecode: \"0x00\", deployedBytecode: \"0x00\" })\n\n\n\nconst after = 1\n")
  assert.equal(nl(l.code), nl(source))
  assert.deepEqual(l.declarations.map((d) => [d.kind, d.name, d.line]), [["contract", "C", 1]])
  assert.deepEqual(toSource(l, l.code.indexOf("C = ")), { line: 1, column: 10, offset: 9, exact: true })
})

test("block emission: a multi-line header is padded after `{` so the body keeps its line numbers", async () => {
  const source = "query Q on Local (a: bigint,\n  b: bigint = 2 gwei) {\n  return a + b\n}\n"
  const l = await lowerAsync(eth, source, withHooks())
  assert.equal(body(l), "export const Q = __eth.query({ name: \"Q\", chain: Local, params: [{ name: \"a\", type: \"bigint\", optional: false }, { name: \"b\", type: \"bigint\", optional: true }] }, effect (a: bigint,\n  b: bigint = 2000000000n) => {\n  return a + b\n})\n")
  const ret = l.code.indexOf("return a + b")
  assert.deepEqual(toSource(l, ret + 7), { line: 3, column: 10, offset: source.indexOf("a + b"), exact: true })
})

test("object emission: the ObjectRef interface and objectType of design 5.6, one output line per source line", async () => {
  const source = "object T {\n  key address\n  implements Coin\n  title symbol\n  prop symbol: string = self.read.symbol() // label\n  link owner: Holder = self.read.owner()\n  link all: Holder[] = effect {\n    return []\n  }\n}\n"
  const l = await lowerAsync(eth, source, withHooks())
  assert.deepEqual(l.diagnostics, [])
  assert.equal(body(l), [
    "export interface T$Ref extends __eth.ObjectRef<\"T\", \"address\", { symbol: string }, typeof Coin.abi> { readonly owner: __eth.Fx<ReturnType<typeof Holder>>; readonly all: __eth.Fx<ReadonlyArray<ReturnType<typeof Holder>>> } export const T: __eth.ObjectType<T$Ref, \"address\"> = __eth.objectType<T$Ref, \"address\">({ name: \"T\", key: \"address\", backing: Coin, title: \"symbol\" }, [",
    "", "", "",
    "  __eth.prop(\"symbol\", (self: T$Ref): __eth.PropBody<string> => (self.read.symbol())), // label",
    "  __eth.link(\"owner\", () => Holder, false, (self: T$Ref): __eth.LinkBody => (self.read.owner())),",
    "  __eth.link(\"all\", () => Holder, true, (self: T$Ref): __eth.LinkBody => (effect {",
    "    return []",
    "  })),",
    "])", "",
  ].join("\n"))
  const inProp = l.code.indexOf("self.read.symbol()") + 5
  assert.deepEqual(toSource(l, inProp), { line: 5, column: 30, offset: source.indexOf("self.read.symbol()") + 5, exact: true })
})

test("object members: a duplicate is LK0104 and a reserved name is LK0102, at the member name", async () => {
  const l = await lowerAsync(eth, "object T {\n  key address\n  prop a: bigint = 1n\n  prop a: bigint = 2n\n  prop read: bigint = 3n\n}\n", withHooks())
  assert.deepEqual(l.diagnostics.map(at), ["LK0104 4:8", "LK0102 5:8"])
})

test("action emission: lead parameters from the template, `self` from `on`, params as written, require rules on their lines", async () => {
  const source = "action Pay on CoinToken (to: Address, amount: bigint) {\n  require amount > 0n else \"positive\"\n  return { to, amount }\n}\n"
  const l = await lowerAsync(eth, source, withHooks())
  assert.equal(body(l), "export const Pay = __eth.actionType({ name: \"Pay\", params: [\"self\", \"to\", \"amount\"] }, effect (sender: __eth.Address, self: ReturnType<typeof CoinToken>, to: Address, amount: bigint) => {\n  if (!(amount > 0n)) throw new __eth.RequireFailed({ where: \"Pay\", rule: \"amount > 0n\", message: \"positive\" })\n  return { to, amount }\n})\n")
})

test("templates: `$x?` drops back to the previous comma, an unwritten hole is undefined, .str/.raw/.names/.specs", () => {
  const value = (n, s) => ({ a: "A", q: s === "str" ? "\"q\"" : "q" })[n]
  assert.equal(render("{ x: $a, y: $missing?, z: $q.str }", value).text, "{ x: A, z: \"q\" }")
  assert.equal(render("f($missing)", value).text, "f(undefined)")
  assert.deepEqual(parameters("a: Map<string, bigint>, b?: number, c: string = \"x, y\", d"), [
    { name: "a", type: "Map<string, bigint>", optional: false }, { name: "b", type: "number", optional: true },
    { name: "c", type: "string", optional: true }, { name: "d", type: "unknown", optional: false },
  ])
  assert.equal(json({ abi: [], bytecode: "0x00" }), "abi: [] as const, bytecode: \"0x00\"")
  assert.equal(json([1, 2]), "[1,2] as const")
})

test("collect: a repeat pattern field with `as` joins as an array or an object; `as` on a value field; default meta", async () => {
  const L = compileDefinition({
    kit: 1, name: "col", extension: ".col", runtime: { module: "col" },
    forms: { thing: { type: "Thing", body: "optional", emit: { call: "thing" }, fields: {
      size: { type: "int", as: "BigInt($value)" },
      tags: { key: "tag", repeat: true, pattern: [{ name: "t", type: "word" }], as: "$t.str", collect: "array" },
      map: { key: "map", repeat: true, pattern: [{ name: "k", type: "word" }, { lit: "=" }, { name: "v", type: "number" }], as: "$k: $v", collect: "object" },
    } } },
  })
  const l = await lowerAsync(L, "thing A {\n  size 3\n  tag red\n  tag blue\n  map x = 1\n  map y = 2.5\n}\nthing B\n", { services: { loaders: {} } })
  assert.deepEqual(l.diagnostics, [])
  assert.equal(body(l), "export const A = __col.thing({ name: \"A\", size: BigInt(3), tags: [\"red\", \"blue\"], map: { x: 1, y: 2.5 } })\n\n\n\n\n\n\nexport const B = __col.thing({ name: \"B\" })\n")
})

test("hook emission: the hooks module lowers the declaration; a wrong line count is LK0108; a missing hook is LK0109", async () => {
  const L = compileDefinition({ kit: 1, name: "hk", extension: ".hk", runtime: { module: "hk" }, hooks: "./hooks.mjs", forms: { box: { type: "Box", emit: { hook: "box" }, fields: { n: { type: "int" } } } } })
  const src = "box B {\n  n 1\n}\n"
  const good = await lowerAsync(L, src, { hooks: { forms: { box: ({ declaration: d, namespace }) => ({ text: `export const ${d.name} = ${namespace}.box(${d.fields.n.value})\n\n`, segments: [] }) } }, services: { loaders: {} } })
  assert.equal(body(good), "export const B = __hk.box(1)\n\n\n")
  const bad = await lowerAsync(L, src, { hooks: { forms: { box: () => ({ text: "x", segments: [] }) } }, services: { loaders: {} } })
  assert.deepEqual(bad.diagnostics.map(at), ["LK0108 1:5"])
  const missing = await lowerAsync(L, src, { services: { loaders: {} } })
  assert.deepEqual(missing.diagnostics.map(at), ["LK0109 1:5"])
  assert.equal(body(missing), "\n\n\n")
})

test("lowered synchronously with the plug-in but without loader results, a loader field is LK0109 and blank", () => {
  const l = lower(eth, "contract C solidity {\n  uint x;\n}\n", { plugins: [plugin] })
  assert.deepEqual(l.diagnostics.map(at), ["LK0109 1:10"])
  assert.equal(body(l), "\n\n\n")
})

test("kodylang's object form through emit { call } and collect object: every declaration equals the golden by value", async () => {
  const r = await runKodyGate()
  assert.deepEqual(r.diagnostics, [])
  assert.equal(r.total, 39)
  assert.equal(r.valueEqual, r.total)
  assert.ok(r.textEqual >= 20, `${r.textEqual} of ${r.total} equal as text`)
  for (const d of r.declarations.filter((x) => !x.textEqual)) assert.equal(d.kit.replace(/\s+/g, ""), d.kodylang.replace(/\s+/g, "").replace(/,via:"(\w+)_id"/g, (m, n) => (d.kit.includes(`${n}: {`) ? "" : m)), d.name)
})

test("block emission: an `inBody` keyed statement is replaced by its `as` on its own line", async () => {
  const L = compileDefinition({
    kit: 1, name: "steps", extension: ".st", runtime: { module: "steps" },
    forms: { job: { type: "Job", emit: { call: "job", body: "run", prefix: "() =>" }, fields: {
      log: { key: "log", type: "string", repeat: true, inBody: true, as: "console.log($value)" },
      wait: { key: "wait", inBody: true, repeat: true, pattern: [{ name: "n", type: "int" }, { lit: "ms" }], as: "await sleep($n)" },
      run: { key: false, type: "code:block" },
    } } },
  })
  const l = await lowerAsync(L, "job J {\n  log \"start\"\n  const x = 1\n  wait 20 ms\n  return x\n}\n", { services: { loaders: {} } })
  assert.deepEqual(l.diagnostics, [])
  assert.equal(l.code.slice(l.preludeLength), "export const J = __steps.job({ name: \"J\" }, () => {\n  console.log(\"start\")\n  const x = 1\n  await sleep(20)\n  return x\n})\n")
})

test("a repeat pattern field without `as` is emitted as the core emits records (words as strings)", async () => {
  const L = compileDefinition({ kit: 1, name: "rec", extension: ".rc", runtime: { module: "rec" }, forms: { box: { type: "Box", emit: { call: "box" }, fields: {
    sides: { key: "side", repeat: true, pattern: [{ name: "name", type: "word" }, { lit: "=" }, { name: "size", type: "int" }] },
  } } } })
  const l = await lowerAsync(L, "box B {\n  side left = 2\n  side top = 3\n}\n", { services: { loaders: {} } })
  assert.equal(l.code.slice(l.preludeLength), "export const B = __rec.box({ name: \"B\", sides: [{ name: \"left\", size: 2 }, { name: \"top\", size: 3 }] })\n\n\n\n")
})

test("recovery: an unclosed code-bearing body is a placeholder of blank lines, with or without the plug-in", async () => {
  const source = "const ok = 1\nquery C on Mainnet (z: bigint) {\n  return z\nconst after = 2\n"
  for (const l of [lower(eth, source, withHooks()), await lowerAsync(eth, source, withHooks())]) {
    assert.equal(body(l), "const ok = 1\n\n\nconst after = 2\n")
    assert.ok(l.diagnostics.some((d) => d.code === "LK0006" && d.line === 2))
  }
})

test("a `require` that does not match its rule is LK0103 on its line and lowers to its indentation only; `require(...)` stays host code", async () => {
  const source = "query Q (a: bigint) {\n  require a > 0n\n  require a > 1n else `big ${a}`\n  require(a)\n  return a\n}\n"
  const l = await lowerAsync(eth, source, withHooks())
  assert.deepEqual(l.diagnostics.map((d) => `${d.code} ${d.line}:${d.column}`), ["LK0103 2:17", "LK0103 3:23"])
  assert.deepEqual(body(l).split("\n").slice(1, 5), ["  ", "  ", "  require(a)", "  return a"])
  assert.equal(nl(l.code), nl(source))
})

test("same-line members retain runtime order, positions and one trailing comment", async () => {
  for (const [second, kind] of [["prop b: bigint = 2n", "prop"], ["link b: Holder = self.read.owner()", "link"]]) {
    const source = `object T {\n  key address\n  prop a: bigint = 1n; ${second} // tail\n}\n`
    const l = await lowerAsync(eth, source, withHooks())
    assert.deepEqual(l.diagnostics, [])
    assert.equal(nl(l.code), nl(source))
    assert.deepEqual([...l.code.matchAll(/__eth\.(prop|link)\("([ab])"/g)].map((m) => m.slice(1)), [["prop", "a"], [kind, "b"]])
    assert.equal(l.code.split("// tail").length, 2)
    for (const name of ["a", "b"]) {
      const where = toSource(l, l.code.indexOf(`"${name}"`))
      assert.equal(where.offset, source.indexOf(`${name}:`))
      assert.equal(where.exact, true)
    }
    for (const expr of ["1n", second.split(" = ")[1]]) assert.equal(toSource(l, l.code.indexOf(expr)).offset, source.indexOf(expr))
  }
})
