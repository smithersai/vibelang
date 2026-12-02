// reconcile-1: context slices on the eth slice (design 15.4, deferred by context). CoinToken is a type declared in
// source (9.7): its slice holds its props and links, the action Pay with its require lines, and the Ledger service's
// signatures its bodies run against (run.effects). A second declaration of a type in another file adds nothing.
import assert from "node:assert/strict"
import { test } from "node:test"
import { loadLanguage } from "vibelang-lang-cli"
import { ethFixture } from "vibelang-lang-cli/testing"
import { contextSlice } from "vibelang-lang-agent/context"

const loaded = await loadLanguage({ cwd: ethFixture() })
const ids = (s) => s.included.map((i) => i.id)

test("--focus CoinToken: props, links, the action Pay and the Ledger signatures", async () => {
  const s = await contextSlice(loaded, { focus: "CoinToken", files: ["examples/ledger.eth"] })
  for (const line of [
    "type CoinToken (declared in source; key address; backing Coin)",
    "  prop supply: bigint",
    "  link treasury: Holder",
    "link CoinToken.treasury -> Holder: Holder { balance: bigint }",
    "action Pay(to, amount) on CoinToken",
    "  require amount > 0n else \"amount must be positive\"",
    "  require amount <= 500 ether else \"a payment is at most 500 ether\"",
    "signature Ledger (src/Ledger.vibe): export service Ledger { balanceOf(holder: Address): bigint!!; transfer(from: Address, to: Address, amount: bigint): Receipt!! }",
    "signature LedgerSchema (src/Ledger.vibe): export const LedgerSchema",
  ]) assert.ok(s.text.split("\n").includes(line), `${line}\n---\n${s.text}`)
  assert.deepEqual(ids(s), ["focus:CoinToken", "field:CoinToken.supply", "field:CoinToken.treasury", "link:CoinToken.treasury", "action:Pay", "signature:Ledger", "signature:LedgerSchema"])
  assert.deepEqual(s.omitted, [])
  assert.ok(s.tokens <= 1500)
})

test("--focus Pay: the action, its require rules as rules, and the Ledger signatures", async () => {
  const s = await contextSlice(loaded, { focus: "Pay", files: ["examples/ledger.eth"] })
  assert.ok(ids(s).includes("rule:Pay@26") && ids(s).includes("rule:Pay@27"), ids(s).join(", "))
  assert.ok(ids(s).includes("signature:Ledger"), ids(s).join(", "))
  assert.match(s.text, /^type CoinToken \{ supply: bigint, treasury\?: Holder \}$/m)
})

test("all source files: CoinToken declared again in another module (reference/) adds none of its links; the graph keeps the first", async () => {
  const s = await contextSlice(loaded, { focus: "CoinToken" })
  const links = ids(s).filter((i) => i.startsWith("link:"))
  assert.deepEqual(links, ["link:CoinToken.treasury"])
})

test("--focus ContractDef renders a pattern with an optional group (it threw before reconcile-1), and no service signature", async () => {
  const s = await contextSlice(loaded, { focus: "ContractDef", files: ["examples/ledger.eth"] })
  assert.match(s.text, /links\?: \(<name: word> : <to: ObjectType> \[\[\]\] = <body: code:expression>\)\[\]/)
  assert.ok(!ids(s).includes("signature:Ledger"), ids(s).join(", "))
})
