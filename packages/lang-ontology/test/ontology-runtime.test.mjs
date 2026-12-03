// Run time, static strategy (design 9.5): evaluateAction, evaluateRules and guard over run-time values with the
// shared interpreter (every operator, link traversal, no Unknown), and `action` as a guarded Durable task whose tier,
// capability ceiling and effects come from the definition, type-checked and run under vibelang 0.0.15.
import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { compileDefinition, parse } from "vibelang-lang"
import { captureIo, scratchProject } from "vibelang-lang-cli/testing"
import { main } from "vibelang-lang-cli"
import { checkOntology } from "../src/ontology.mjs"
import { ActionNotAllowed, action, evaluateAction, evaluateRules, guard } from "../src/runtime.mjs"
import { fixture, ontologyProject, projectConfig, runVibe, typecheck } from "./fixtures/support.mjs"
import { readDefinition } from "../../lang-dsl/src/node.mjs"

const shop = compileDefinition(readDefinition(join(fixture("shopops"), "language.lang")))
const Ada = { name: "Ada", email: "ada@example.com" }
const O1 = { name: "O1", customer: Ada, status: "pending", total: 40 }
const R1 = { name: "R1", order: O1, amount: 55, reason: "damaged" }

test("evaluateAction follows links through run-time references and reports every false rule with its values", () => {
  const failures = evaluateAction(shop, "refund", R1)
  assert.deepEqual(failures.map((f) => [f.rule, f.code]), [["refund/SO2101", "SO2101"], ["refund/SO2102", "SO2102"]])
  assert.deepEqual(failures[0].values, { "order.status": "pending" })
  assert.deepEqual(failures[1].values, { amount: 55, "order.total": 40 })
  assert.deepEqual(evaluateAction(shop, "refund", { ...R1, amount: 40, order: { ...O1, status: "shipped" } }), [])
  assert.throws(() => evaluateAction(shop, "cancel", R1), /no action `cancel`.*refund/)
})

test("guard fails with the tagged ActionNotAllowed, an Error carrying the failures; it succeeds when every rule holds", async () => {
  const error = await Effect.runPromise(Effect.flip(guard(shop, "refund", R1)))
  assert.ok(error instanceof ActionNotAllowed && error instanceof Error)
  assert.equal(error._tag, "ActionNotAllowed")
  assert.equal(error.failures.length, 2)
  assert.match(error.message, /^refund\/SO2101: Only a paid or shipped order can be refunded\.\nrefund\/SO2102/)
  assert.equal(await Effect.runPromise(guard(shop, "refund", { ...R1, amount: 1, order: { ...O1, status: "paid" } })), undefined)
  // The guard decides when it runs, not when it is built.
  const subject = { ...R1, amount: 1, order: { ...O1, status: "paid" } }
  const later = guard(shop, "refund", subject)
  subject.amount = 500
  assert.equal((await Effect.runPromise(Effect.flip(later))).failures[0].code, "SO2102")
})

// One rule per operator, decided at run time (two-valued: an absent value is false except for notEquals / exists:false).
const ops = compileDefinition({
  kit: 1, name: "ops", extension: ".ops", codes: "OP", runtime: { module: "ops" },
  enums: { Kind: ["a", "b", "c"] },
  forms: {
    item: { type: "Item", fields: { label: { type: "string" }, n: { type: "number" }, kind: { type: "Kind" }, tags: { type: "string", list: true }, parent: { type: "Item" }, parts: { key: "part", repeat: true, pattern: [{ name: "k", type: "Kind" }, { name: "w", type: "int" }] } } },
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
    },
  },
})

test("BigInt values compare by value with each other and with number literals; the guard fails with ActionNotAllowed, never a defect", async () => {
  const paid = { ...O1, status: "paid", total: 40n }
  assert.deepEqual(evaluateAction(shop, "refund", { ...R1, amount: 20n, order: paid }), [])
  assert.deepEqual(evaluateAction(shop, "refund", { ...R1, amount: 20n, order: { ...paid, total: 40 } }), [])
  const over = evaluateAction(shop, "refund", { ...R1, amount: 41n, order: paid })
  assert.deepEqual(over.map((f) => [f.code, f.values]), [["SO2102", { amount: 41n, "order.total": 40n }]])
  assert.deepEqual(evaluateRules(shop, "Order", { ...paid, total: 5n }).map((r) => r.holds), [true])
  assert.deepEqual(evaluateRules(shop, "Order", { ...paid, total: 0n }).map((r) => r.holds), [false])
  const big = compileDefinition({
    kit: 1, name: "big", extension: ".big", codes: "BG", runtime: { module: "big" },
    forms: { pay: { type: "Pay", fields: { amount: { type: "number" }, tags: { type: "number", list: true } } } },
    ontology: { actions: { pay: { on: "Pay", allowedWhen: [
      { code: "BG2101", require: { path: "amount", equals: 20 }, message: "equals" },
      { code: "BG2102", require: { path: "amount", notEquals: 7 }, message: "notEquals" },
      { code: "BG2103", require: { path: "amount", in: [10, 20] }, message: "in" },
      { code: "BG2104", require: { path: "tags", includes: 3 }, message: "includes" },
    ] } } },
  })
  assert.deepEqual(evaluateAction(big, "pay", { name: "P", amount: 20n, tags: [1n, 3n] }), [])
  assert.deepEqual(evaluateAction(big, "pay", { name: "P", amount: 7n, tags: [] }).map((f) => f.code), ["BG2101", "BG2102", "BG2103", "BG2104"])
  const error = await Effect.runPromise(Effect.flip(guard(big, "pay", { name: "P", amount: 21n, tags: [3n] })))
  assert.ok(error instanceof ActionNotAllowed)
  assert.deepEqual(error.failures.map((f) => [f.code, f.values.amount]), [["BG2101", 21n], ["BG2103", 21n]])
})

test("every predicate operator at run time, through links, records and lists", () => {
  const Root = { name: "Root", kind: "a", n: 10, tags: [], parts: [] }
  const holds = (v) => Object.fromEntries(evaluateRules(ops, "Item", v).map((r) => [r.rule, r.holds]))
  const a = holds({ name: "X", label: "Yes", n: 2, kind: "a", tags: ["x"], parent: Root, parts: [{ k: "a", w: 5 }, { k: "a", w: 1 }] })
  assert.deepEqual(a, { Equals: true, NotEquals: true, In: true, Gt: true, Gte: true, Lt: false, Lte: true, Exists: true, Includes: true, Matches: true, Some: true, Every: true, Count: true, All: true, Any: true, Not: true, When: true, Linked: true })
  const b = holds({ name: "Y", n: 0, kind: "b", tags: ["y", "z", "w"], parent: { ...Root, name: "Other", kind: "c", n: -1 }, parts: [{ k: "b", w: 1 }] })
  assert.deepEqual(b, { Equals: false, NotEquals: false, In: false, Gt: false, Gte: false, Lt: true, Lte: false, Exists: false, Includes: false, Matches: false, Some: false, Every: false, Count: false, All: false, Any: true, Not: true, When: false, Linked: false })
  // Absent fields: false for every operator but notEquals and exists:false; a false `when` makes the rule hold.
  const c = holds({ name: "Z" })
  assert.deepEqual(Object.entries(c).filter(([, v]) => v).map(([k]) => k), ["NotEquals", "Not", "When"])
})

test("action(): the definition supplies key, tier, capabilities and effects; options cannot override them", () => {
  const t = action(shop, "refund", { payload: { subject: Schema.Unknown } })
  assert.equal(t.key, "shopops/refund")
  assert.equal(t.action, "refund")
  assert.equal(t.tier, "irreversible")
  assert.equal(t.tierDeclared, true)
  assert.deepEqual(t.capabilities, ["net:post:https://api.stripe.com/**"])
  assert.deepEqual(t.effects, { reads: [], writes: ["net:post:https://api.stripe.com/**"] })
  assert.equal(t["~durable"], true)
  assert.throws(() => action(shop, "refund", { payload: { order: Schema.Unknown } }), /payload must have a `subject`/)
  assert.throws(() => action(shop, "refund", { payload: { subject: Schema.Unknown }, tier: "sealed" }), /`tier` comes from the definition/)
})

test("the refund action as a Durable task: type-checks and runs under vibelang 0.0.15; the plan shows its tier and capabilities; the guard runs before the handler; the ceiling holds", { timeout: 300_000 }, async () => {
  const s = ontologyProject({ from: fixture("shopops") })
  try {
    const io = captureIo(s.root)
    assert.equal(await main(["compile", "shop.ops"], io, { extensions: [] }), 0, io.err.join(""))
    const project = projectConfig(s.root, "tsconfig.desk.json", ["desk.vibe", "desk-run.vibe", "shop.ops.vibe", "src", "language.ts"])
    assert.deepEqual((await typecheck(s.root, project)).errors, [])
    const r = runVibe(s.root, project, "desk-run.vibe")
    assert.equal(r.code, 0, r.stderr)
    const out = JSON.parse(r.stdout)
    if (process.env.LANG_KIT_ONTOLOGY_DURABLE_OUT) writeFileSync(process.env.LANG_KIT_ONTOLOGY_DURABLE_OUT, JSON.stringify(out, null, 2))
    assert.deepEqual(out.task, { key: "shopops/refund", tier: "irreversible", capabilities: ["net:post:https://api.stripe.com/**"], effects: { reads: [], writes: ["net:post:https://api.stripe.com/**"] } })
    assert.deepEqual(out.plan, { workflow: "Desk", tasks: [{ key: "shopops/refund", tier: "irreversible", tierDeclared: true, capabilities: ["net:post:https://api.stripe.com/**"], effects: { reads: [], writes: ["net:post:https://api.stripe.com/**"] } }] })
    assert.equal(out.denied, "denied SO2101 SO2102")
    assert.equal(out.allowed, "refunded R2 20 (stripe allowed; disk outside capability ceiling)")
    assert.equal(out.handlerRuns, 1, "the denied refund never reached the handler")
  } finally {
    s.cleanup()
  }
})

// Feature 2 audit: a rule left undecided at compile time had no run-time check unless it was an action rule. The guard
// also decides the invariants of the subject and of every object it reaches through the definition's links.
test("guard decides the invariants of the subject and of the objects it links to, including ones undecided at compile time", async () => {
  // A refund of an order that is not in the instance graph: its rules are undecided at compile time.
  const program = parse(shop, "refund R9 { of Elsewhere; amount 0; reason \"x\" }\n", { file: "r9.ops" })
  const { diagnostics, undecided } = checkOntology(shop, [program])
  assert.deepEqual(diagnostics, [])
  assert.deepEqual(undecided.map((u) => u.rule), ["refund/SO2101", "refund/SO2102"])
  // At run time the order is known: paid, with a total of 0. The action rules hold; the order's invariant does not.
  const R9 = { name: "R9", order: { ...O1, name: "Elsewhere", status: "paid", total: 0 }, amount: 0, reason: "x" }
  assert.deepEqual(evaluateAction(shop, "refund", R9), [])
  const error = await Effect.runPromise(Effect.flip(guard(shop, "refund", R9)))
  assert.ok(error instanceof ActionNotAllowed)
  assert.deepEqual(error.failures.map((f) => [f.action, f.rule, f.code, f.values]), [["refund", "PositiveTotal", "SO2001", { total: 0 }]])
  assert.equal(await Effect.runPromise(guard(shop, "refund", { ...R9, order: { ...R9.order, total: 5 } })), undefined)

  // The subject's own type, a link cycle (visited once) and a list link; action rules come first.
  const inv = compileDefinition({
    kit: 1, name: "inv", extension: ".inv", codes: "IV", runtime: { module: "inv" },
    forms: { item: { type: "Item", fields: { n: { type: "number" }, parent: { type: "Item" }, parts: { type: "Item", list: true } } } },
    ontology: {
      rules: { Positive: { on: "Item", code: "IV2001", require: { path: "n", gt: 0 }, message: "positive" } },
      actions: { ship: { on: "Item", allowedWhen: [{ code: "IV2101", require: { path: "n", lte: 10 }, message: "small" }] } },
    },
  })
  const a = { name: "A", n: 20 }, b = { name: "B", n: -1, parent: a }, c = { name: "C", n: 0 }
  Object.assign(a, { parent: b, parts: [c, a] })
  const failures = (await Effect.runPromise(Effect.flip(guard(inv, "ship", a)))).failures
  assert.deepEqual(failures.map((f) => [f.code, f.values]), [["IV2101", { n: 20 }], ["IV2001", { n: -1 }], ["IV2001", { n: 0 }]])
  assert.deepEqual(evaluateAction(inv, "ship", a).map((f) => f.code), ["IV2101"])
})

// Feature 2 audit: with this package linked from a checkout (as a scaffolded repo or packages/lang-cli/node_modules links
// it) its own devDependency copies of effect and vibelang-runtime were loaded, and the task's journal rejected values of
// the program's copy (SchemaError at shopops/refund/1). The peers now come from the program's project.
test("the Durable task runs with this package linked rather than copied: effect and vibelang-runtime are the program's", { timeout: 300_000 }, async () => {
  const s = scratchProject({ from: fixture("shopops") })
  try {
    const io = captureIo(s.root)
    assert.equal(await main(["compile", "shop.ops"], io, { extensions: [] }), 0, io.err.join(""))
    const project = projectConfig(s.root, "tsconfig.desk.json", ["desk.vibe", "desk-run.vibe", "shop.ops.vibe", "src", "language.ts"])
    assert.deepEqual((await typecheck(s.root, project)).errors, [])
    const r = runVibe(s.root, project, "desk-run.vibe")
    assert.equal(r.code, 0, r.stderr)
    const out = JSON.parse(r.stdout)
    if (process.env.LANG_KIT_ONTOLOGY_DURABLE_LINKED_OUT) writeFileSync(process.env.LANG_KIT_ONTOLOGY_DURABLE_LINKED_OUT, JSON.stringify(out, null, 2))
    assert.equal(out.denied, "denied SO2101 SO2102")
    assert.equal(out.allowed, "refunded R2 20 (stripe allowed; disk outside capability ceiling)")
    assert.equal(out.handlerRuns, 1)
  } finally {
    s.cleanup()
  }
})
