// Compile-time verdicts of every predicate operator (design 9.3) on parsed programs, link traversal through the
// instance graph, and Unknown handling; and the same rules at run time on the value the declaration lowers to, which
// must agree wherever the compile-time verdict is decided.
import assert from "node:assert/strict"
import { test } from "node:test"
import { compileDefinition, parse } from "vibelang-lang"
import { checkOntology } from "../src/ontology.mjs"
import { evaluateRules } from "../src/runtime.mjs"

const ops = compileDefinition({
  kit: 1, name: "ops", extension: ".ops", codes: "OP", runtime: { module: "ops" },
  enums: { Kind: ["a", "b", "c"] },
  forms: {
    item: {
      type: "Item",
      fields: {
        label: { type: "string" }, n: { type: "number" }, kind: { type: "Kind" }, tags: { type: "string", list: true },
        parent: { type: "Item" }, parts: { key: "part", repeat: true, pattern: [{ name: "k", type: "Kind" }, { name: "w", type: "int" }] },
        level: { type: "int", default: { const: "DEFAULT_LEVEL" } },
      },
    },
  },
  ontology: {
    rules: {
      Equals: { on: "Item", code: "OP2001", require: { path: "kind", equals: "a" }, message: "equals" },
      NotEquals: { on: "Item", code: "OP2002", require: { path: "kind", notEquals: "b" }, message: "notEquals" },
      In: { on: "Item", code: "OP2003", require: { path: "kind", in: ["a", "c"] }, message: "in" },
      Gt: { on: "Item", code: "OP2004", require: { path: "n", gt: 1 }, message: "gt" },
      Gte: { on: "Item", code: "OP2005", require: { path: "n", gte: 1 }, message: "gte" },
      Lt: { on: "Item", code: "OP2006", require: { path: "n", lt: 1 }, message: "lt" },
      Lte: { on: "Item", code: "OP2007", require: { path: "n", lte: { path: "parent.n" } }, message: "lte" },
      Exists: { on: "Item", code: "OP2008", require: { path: "label", exists: true }, message: "exists" },
      Includes: { on: "Item", code: "OP2009", require: { path: "tags", includes: "x" }, message: "includes" },
      Matches: { on: "Item", code: "OP2010", require: { path: "label", matches: "^[A-Z]" }, message: "matches" },
      Some: { on: "Item", code: "OP2011", require: { path: "parts", some: { path: "w", gte: 5 } }, message: "some" },
      Every: { on: "Item", code: "OP2012", require: { path: "parts", every: { path: "k", equals: "a" } }, message: "every" },
      Count: { on: "Item", code: "OP2013", require: { path: "tags", count: { gte: 1, lte: 2 } }, message: "count" },
      All: { on: "Item", code: "OP2014", require: { all: [{ path: "kind", equals: "a" }, { path: "n", gt: 0 }] }, message: "all" },
      Any: { on: "Item", code: "OP2015", require: { any: [{ path: "kind", equals: "b" }, { path: "n", gt: 0 }] }, message: "any" },
      Not: { on: "Item", code: "OP2016", require: { not: { path: "kind", equals: "c" } }, message: "not" },
      When: { on: "Item", code: "OP2017", when: { path: "parent", exists: true }, require: { path: "parent.kind", equals: "a" }, message: "when" },
      Linked: { on: "Item", code: "OP2018", require: { path: "parent", equals: "Root" }, message: "a reference compares by its name" },
      Level: { on: "Item", code: "OP2019", require: { path: "level", gte: 1 }, message: "a runtime constant is Unknown" },
    },
  },
})

const SOURCE = `item Root { kind a; n 10 }
item X {
  label "Yes"; n 2; kind a; tags "x"; parent Root
  part a 5
  part a 1
}
item Y { n 0; kind b; tags "y", "z", "w"; parent Other; part b 1 }
item Other { kind c; n -1 }
item Z { parent Nowhere }
`

/** The verdict of every rule on every declaration: "False" (a diagnostic), "Unknown" (undecided) or "True". */
function verdicts(source) {
  const program = parse(ops, source, { file: "x.ops" })
  assert.deepEqual(program.diagnostics, [])
  const r = checkOntology(ops, [program])
  const out = {}
  for (const d of program.declarations) {
    const last = source.slice(0, d.end).split("\n").length
    out[d.name] = Object.fromEntries(ops.rules.map((rule) => [rule.id, r.diagnostics.some((x) => x.rule === rule.id && x.line >= d.line && x.line <= last) ? "False" : r.undecided.some((u) => u.rule === rule.id && u.declaration === d.name) ? "Unknown" : "True"]))
  }
  return { out, r }
}

test("every operator decided at compile time, links followed through the instance graph", () => {
  const { out } = verdicts(SOURCE)
  const T = "True", F = "False", U = "Unknown"
  assert.deepEqual(out.X, { Equals: T, NotEquals: T, In: T, Gt: T, Gte: T, Lt: F, Lte: T, Exists: T, Includes: T, Matches: T, Some: T, Every: T, Count: T, All: T, Any: T, Not: T, When: T, Linked: T, Level: U })
  assert.deepEqual(out.Y, { Equals: F, NotEquals: F, In: F, Gt: F, Gte: F, Lt: T, Lte: F, Exists: F, Includes: F, Matches: F, Some: F, Every: F, Count: F, All: F, Any: T, Not: T, When: F, Linked: F, Level: U })
})

test("Unknown: a runtime constant, a reference outside the instance graph, and `exists` on an Unknown", () => {
  const { out, r } = verdicts(SOURCE)
  // `level` defaults to a runtime constant: every rule over it is undecided, never an error.
  assert.ok(Object.values(out).every((v) => v.Level === "Unknown"))
  // `parent Nowhere` names no declaration: rules through it are Unknown, `exists` on it is Unknown, so `when` is not True.
  assert.equal(out.Z.Lte, "False", "n is absent, so lte is false whatever the parent")
  assert.equal(out.Z.When, "Unknown")
  assert.equal(out.Z.Linked, "Unknown")
  assert.ok(r.undecided.some((u) => u.rule === "When" && u.declaration === "Z" && /parent/.test(u.reason)))
  // An absent optional field is Absent, not Unknown: decided.
  assert.equal(out.Root.Exists, "False")
  assert.equal(out.Root.When, "True", "no parent: the when is false, the rule is not checked")
})

test("the run-time verdict equals every decided compile-time verdict on the values these declarations lower to", () => {
  const { out } = verdicts(SOURCE)
  const DEFAULT_LEVEL = 3
  const Root = { name: "Root", kind: "a", n: 10, level: DEFAULT_LEVEL }
  const Other = { name: "Other", kind: "c", n: -1, level: DEFAULT_LEVEL }
  const values = {
    Root, Other,
    X: { name: "X", label: "Yes", n: 2, kind: "a", tags: ["x"], parent: Root, parts: [{ k: "a", w: 5 }, { k: "a", w: 1 }], level: DEFAULT_LEVEL },
    Y: { name: "Y", n: 0, kind: "b", tags: ["y", "z", "w"], parent: Other, parts: [{ k: "b", w: 1 }], level: DEFAULT_LEVEL },
  }
  let compared = 0
  for (const [name, value] of Object.entries(values)) {
    for (const r of evaluateRules(ops, "Item", value)) {
      if (out[name][r.rule] === "Unknown") continue
      assert.equal(r.holds ? "True" : "False", out[name][r.rule], `${r.rule} on ${name}`)
      compared++
    }
  }
  assert.ok(compared >= 60, `${compared} decided verdicts compared`)
})
