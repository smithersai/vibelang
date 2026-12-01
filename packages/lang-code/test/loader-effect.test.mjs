// vibelang-lang-code/effect (design 10.3): lowering as Lowered!LowerFailed!Loaders, with the Loaders service
// swapped by a layer the way eth-lang's tests swap its Compiler layer.
import assert from "node:assert/strict"
import { test } from "node:test"
import { Effect } from "effect"
import { Loaders, LowerFailed, loadersLayer, lowerEffect } from "../src/effect.mjs"
import { eth, hooks } from "./fixtures/support.mjs"

const source = "contract C solidity {\n  uint n;\n}\n"
const run = (layer) => Effect.runPromise(Effect.result(Effect.provide(lowerEffect(eth, source, { hooks }), layer)))

test("lowerEffect takes its loaders from the Loaders service; a swapped layer changes the artifact", async () => {
  const live = await run(loadersLayer(hooks.loaders))
  assert.equal(live._tag, "Success")
  assert.match(live.success.code, /abi: \[\] as const, bytecode: "0x00", deployedBytecode: "0x00"/)
  const swapped = await run(loadersLayer({ solidity: () => ({ value: { abi: [{ type: "function", name: "n" }] } }) }))
  assert.equal(swapped._tag, "Success")
  assert.match(swapped.success.code, /abi: \[\{"type":"function","name":"n"\}\] as const \}\)/)
})

test("an error diagnostic fails with LowerFailed carrying every diagnostic", async () => {
  const failed = await run(loadersLayer({ solidity: () => ({ value: null, diagnostics: [{ line: 2, column: 3, category: "error", code: "SOL", text: "bad" }] }) }))
  assert.equal(failed._tag, "Failure")
  assert.ok(failed.failure instanceof LowerFailed)
  assert.equal(failed.failure._tag, "LowerFailed")
  assert.deepEqual(failed.failure.diagnostics.map((d) => [d.code, d.line, d.column, d.origin]), [["SOL", 2, 3, "loader"]])
  const missing = await run(loadersLayer({}))
  assert.deepEqual(missing.failure.diagnostics.map((d) => d.code), ["LK0109"])
})

test("Loaders is a service: a program that reads it sees the layer's implementations", async () => {
  const names = await Effect.runPromise(Effect.provide(Effect.map(Effect.service(Loaders), (l) => Object.keys(l)), loadersLayer(hooks.loaders)))
  assert.deepEqual(names, ["solidity", "vyper", "abi"])
})
