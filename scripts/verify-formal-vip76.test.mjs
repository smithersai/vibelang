import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { resolve } from "node:path"
import test from "node:test"

const SMT_FILE = resolve("docs/design/formal/vip76-tsrx-soundness.smt2")

test("VIP-76 formal soundness & type-equivalence theorems pass in Z3 (7/7 unsat)", () => {
  const out = execFileSync("z3", [SMT_FILE], { encoding: "utf8" })
  const lines = out
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)

  const verdicts = lines.filter((line) => line === "sat" || line === "unsat" || line === "unknown")
  assert.equal(
    verdicts.length,
    7,
    `Expected 7 theorem verdicts from Z3, got ${verdicts.length}:\n${out}`
  )
  for (let i = 0; i < verdicts.length; i++) {
    assert.equal(
      verdicts[i],
      "unsat",
      `Theorem ${i + 1} produced counterexample (${verdicts[i]}):\n${out}`
    )
  }
})
