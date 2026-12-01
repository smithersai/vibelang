// The eth slice's own Ledger service (bigint amounts, LedgerSchema), imported directly from the fixture's
// src/Ledger.vibe and recorded and replayed with Test.recordService / Test.replayService on the checkout runtime.
// The command-level eth run (`replay examples/ledger.eth`) needs code-forms' plug-in to lower; reconcile-1 runs it.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"
import { test } from "node:test"
import { scratch } from "./fixtures/replay/support.mjs"

test("Ledger.transfer and Ledger.balanceOf round-trip bigints above 2^64 with LedgerSchema and through tagged BigInt without it", () => {
  const project = scratch("eth")
  try {
    const root = project.root
    mkdirSync(join(root, "probe"))
    copyFileSync(new URL("./fixtures/replay/ledger-probe.mjs", import.meta.url), join(root, "probe/ledger.mjs"))
    writeFileSync(join(root, "probe/tsconfig.json"), JSON.stringify({ extends: "../tsconfig.json", include: ["../src/Ledger.vibe"] }))
    const register = createRequire(join(root, "package.json")).resolve("vibelang/register")
    const run = spawnSync(process.execPath, ["--import", register, "probe/ledger.mjs"], { cwd: root, encoding: "utf8", env: { ...process.env, VIBELANG_PROJECT: join(root, "probe/tsconfig.json") } })
    assert.equal(run.status, 0, run.stderr)
    const out = JSON.parse(run.stdout)
    const amount = 2n ** 70n + 5n, opening = 10n ** 24n
    for (const name of ["withSchema", "withoutSchema"]) {
      const { recorded, replayed, fixture, service } = out[name]
      assert.equal(service, "eth-slice/src/Ledger#Ledger")
      assert.deepEqual(replayed, recorded, name)
      assert.equal(recorded.receipt.amount, `${amount}n`)
      assert.equal(recorded.bob, `${opening + amount}n`)
      assert.equal(recorded.alice, `${opening - amount}n`)
      assert.equal(replayed.left, 0)
      assert.deepEqual(fixture.steps.map((s) => s.method), ["transfer", "balanceOf", "balanceOf"])
    }
    // With the schema a bigint is a decimal string; without it, the tagged form.
    assert.deepEqual(out.withSchema.fixture.steps[0].request[2], String(amount))
    assert.deepEqual(out.withoutSchema.fixture.steps[0].request[2], { $bigint: String(amount) })
    assert.deepEqual(out.withoutSchema.fixture.steps[1].exit, { _tag: "Success", value: { $bigint: String(opening + amount) } })
  } finally {
    project.cleanup()
  }
})
