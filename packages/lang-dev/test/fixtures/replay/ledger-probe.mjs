// Runs in a scratch copy of the eth fixture under `node --import vibelang/register`: records the slice's own
// Ledger service (src/Ledger.vibe) with LedgerSchema and without it, replays both, and prints what came back.
import { readFileSync } from "node:fs"
import { Cause, Effect, Exit, Layer } from "effect"
import { NodeFileSystem } from "@effect/platform-node"
import { Test } from "vibelang-runtime/experimental"
import { Ledger, LedgerSchema, ledgerScripted } from "../src/Ledger.vibe"

const alice = "0x00000000000000000000000000000000000000a1", bob = "0x00000000000000000000000000000000000000b2"
const amount = 2n ** 70n + 5n
const program = Effect.gen(function*() {
  const ledger = yield* Ledger
  const receipt = yield* ledger.transfer(alice, bob, amount)
  return { receipt, bob: yield* ledger.balanceOf(bob), alice: yield* ledger.balanceOf(alice), left: (yield* Test.unconsumedSteps).length }
})
const show = (exit) => Exit.isSuccess(exit)
  ? JSON.parse(JSON.stringify(exit.value, (_, v) => (typeof v === "bigint" ? `${v}n` : v)))
  : { failure: Cause.pretty(exit.cause).split("\n")[0] }
const out = {}
for (const [name, schema] of [["withSchema", LedgerSchema], ["withoutSchema", undefined]]) {
  const path = `probe/${name}.replay.json`
  const recorded = await Effect.runPromiseExit(Effect.provide(program, Test.recordService(Ledger, { live: ledgerScripted(10n ** 24n), schema }).pipe(
    Layer.provideMerge(Test.serviceJournal(path)), Layer.provide(NodeFileSystem.layer))))
  const replayed = await Effect.runPromiseExit(Effect.provide(program, Test.replayService(Ledger, { schema }).pipe(
    Layer.provideMerge(Test.serviceFixture(JSON.parse(readFileSync(path, "utf8")))))))
  out[name] = { service: Ledger.key, recorded: show(recorded), replayed: show(replayed), fixture: JSON.parse(readFileSync(path, "utf8")) }
}
process.stdout.write(`${JSON.stringify(out, null, 2)}\n`)
