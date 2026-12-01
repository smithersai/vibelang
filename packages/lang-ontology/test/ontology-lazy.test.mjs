// The generic lazy runtime (vibelang-lang-ontology/lazy, design 9.7): references whose properties and links are
// Effects evaluated on demand and cached per reference, links resolved to references of the target type, and actions
// whose `require` rules fail with RequireFailed before the body; then a hand-written VibeLang program in the shape of
// the lazy emission, type-checked and run under vibelang 0.0.15. With LANG_KIT_ONTOLOGY_LAZY_OUT set, the program's
// report is written there for the proof.
import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { test } from "node:test"
import * as Effect from "effect/Effect"
import { ActionContext, RequireFailed, actionType, link, objectType, prop } from "../src/lazy.mjs"
import { fixture, ontologyProject, projectConfig, runVibe, typecheck } from "./fixtures/support.mjs"

const run = (e) => Effect.runPromise(e)

test("a property runs only when asked for, once per reference; a plain value and an Effect body both work", async () => {
  const calls = []
  const Account = objectType({ name: "Account", key: "id" }, [
    prop("balance", (self) => Effect.sync(() => (calls.push(`balance ${self.key}`), 100n))),
    prop("label", (self) => (calls.push(`label ${self.key}`), `account ${self.key}`)),
  ])
  const a = Account("a1"), b = Account("b2")
  assert.deepEqual(calls, [], "making references reads nothing")
  const pending = a.balance
  assert.deepEqual(calls, [], "asking for the property returns an Effect; nothing runs until it is run")
  assert.equal(await run(pending), 100n)
  assert.equal(await run(a.balance), 100n)
  assert.equal(await run(a.label), "account a1")
  assert.equal(await run(b.balance), 100n)
  assert.deepEqual(calls, ["balance a1", "label a1", "balance b2"])
  assert.deepEqual(JSON.parse(JSON.stringify(a)), { $type: "Account", $key: "a1" })
  assert.deepEqual([Account.typeName, Account.keyField, Account.propertyNames, Account.linkNames], ["Account", "id", ["balance", "label"], []])
})

test("an uncached property asked for concurrently runs once; a failure is not kept, so the next request runs it again", async () => {
  let runs = 0, fail = true
  const Slow = objectType({ name: "Slow", key: "id" }, [
    prop("v", () => Effect.as(Effect.sleep("10 millis"), ++runs)),
    prop("flaky", () => Effect.flatMap(Effect.sleep("10 millis"), () => (runs++, fail ? Effect.fail("down") : Effect.succeed("up")))),
  ])
  const s = Slow("a")
  assert.deepEqual(await run(Effect.all([s.v, s.v, s.v], { concurrency: "unbounded" })), [1, 1, 1])
  assert.equal(await run(s.v), 1)
  assert.equal(runs, 1)
  const both = await run(Effect.all([Effect.flip(s.flaky), Effect.flip(s.flaky)], { concurrency: 2 }))
  assert.deepEqual([both, runs], [["down", "down"], 2])
  fail = false
  assert.deepEqual([await run(s.flaky), await run(s.flaky), runs], ["up", "up", 3])
})

test("links resolve to references of the target type: one or many, from keys or references", async () => {
  const Person = objectType({ name: "Person", key: "id" }, [prop("name", (self) => `person ${self.key}`)])
  const Team = objectType({ name: "Team", key: "id" }, [
    link("lead", () => Person, false, () => "p1"),
    link("members", () => Person, true, () => Effect.succeed(["p1", Person("p2"), 3n])),
  ])
  const t = Team("t")
  const lead = await run(t.lead)
  assert.equal(lead.type, "Person")
  assert.equal(await run(lead.name), "person p1")
  const members = await run(t.members)
  assert.deepEqual(members.map((m) => [m.type, m.key]), [["Person", "p1"], ["Person", "p2"], ["Person", 3n]])
})

test("an action's require rules fail with RequireFailed before the rest of the body; the lead comes from ActionContext or as(lead)", async () => {
  let transfers = 0
  const Pay = actionType({ name: "Pay", params: ["amount"] }, (sender, amount) => Effect.gen(function* () {
    if (!(amount > 0n)) return yield* Effect.fail(new RequireFailed({ where: "Pay", rule: "amount > 0n", message: "amount must be positive" }))
    transfers++
    return `${sender} paid ${amount}`
  }))
  const failure = await run(Effect.flip(Pay.as("ann")(0n)))
  assert.ok(failure instanceof RequireFailed && failure instanceof Error)
  assert.deepEqual([failure._tag, failure.where, failure.rule, failure.message], ["RequireFailed", "Pay", "amount > 0n", "amount must be positive"])
  assert.equal(transfers, 0)
  assert.equal(await run(Pay.as("ann")(5n)), "ann paid 5")
  assert.equal(await run(Effect.provideService(Pay(7n), ActionContext, { sender: "ctx" })), "ctx paid 7")
  assert.deepEqual([Pay.actionName, Pay.params], ["Pay", ["amount"]])
  // A RequireFailed thrown synchronously by a body is a failure, not a defect.
  const Sync = actionType({ name: "Sync" }, () => { throw new RequireFailed({ where: "Sync", rule: "false", message: "no" }) })
  assert.equal((await run(Effect.flip(Sync.as(undefined)()))).rule, "false")
})

test("objectType never throws: a reserved member is left out, a duplicate dies when asked for, both listed", async () => {
  const T = objectType({ name: "T", key: "id" }, [prop("key", () => 1), prop("x", () => 1), prop("x", () => 2)])
  assert.deepEqual(T.problems, ["`key` is reserved by the object reference", "`x` is declared 2 times"])
  const t = T("k")
  assert.equal(t.key, "k")
  const exit = await Effect.runPromiseExit(t.x)
  assert.equal(exit._tag, "Failure")
})

test("a hand-written lazy program over ./lazy type-checks and runs: properties on demand, a link resolved, RequireFailed before the body", { timeout: 300_000 }, async () => {
  const s = ontologyProject({ from: fixture("lazy") })
  try {
    const project = projectConfig(s.root, "tsconfig.json", ["ledger.vibe", "run.vibe"])
    assert.deepEqual((await typecheck(s.root, project)).errors, [])
    const r = runVibe(s.root, project, "run.vibe")
    assert.equal(r.code, 0, r.stderr)
    assert.equal(r.stderr, "")
    const out = JSON.parse(r.stdout)
    if (process.env.LANG_KIT_ONTOLOGY_LAZY_OUT) writeFileSync(process.env.LANG_KIT_ONTOLOGY_LAZY_OUT, JSON.stringify(out, null, 2))
    assert.deepEqual(out.untouched, { balance: 0, supply: 0, treasury: 0, transfers: 0 }, "a reference reads nothing when made")
    assert.deepEqual(out.afterSupply, { balance: 0, supply: 1, treasury: 0, transfers: 0 }, "supply asked twice, evaluated once; nothing else ran")
    assert.deepEqual(out.link, { type: "Holder", key: "0xa1", balance: "700" })
    assert.equal(out.zero, "RequireFailed amount > 0n: amount must be positive")
    assert.equal(out.tooMuch, "RequireFailed amount <= (try self.supply): a payment is at most the supply")
    assert.equal(out.transfersAfterFailures, 0, "neither failing call reached the body")
    assert.equal(out.paid, "0xcontext paid 30 to 0xb2")
    assert.deepEqual(out.after, { balance: 1, supply: 1, treasury: 1, transfers: 1 })
  } finally {
    s.cleanup()
  }
})
