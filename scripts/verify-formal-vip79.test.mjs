import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync } from "node:fs"
import { resolve } from "node:path"
import test from "node:test"

const SMT_FILE = resolve("docs/design/formal/vip79-defer-soundness.smt2")

function findZ3() {
  const candidates = [
    process.env.Z3_BIN,
    "z3",
    "/opt/homebrew/bin/z3",
    "/usr/local/bin/z3",
    "/home/lane/tools/z3-5.3.3-x64-glibc-2.39/bin/z3",
  ].filter(Boolean)

  for (const bin of candidates) {
    if (bin.includes("/") && !existsSync(bin)) continue
    try {
      execFileSync(bin, ["--version"], { stdio: "ignore" })
      return bin
    } catch {
      // try next candidate
    }
  }
  throw new Error("Could not find z3 binary on PATH or standard locations")
}

test("VIP-79 formal soundness theorems pass in Z3 (7/7 unsat)", () => {
  const z3 = findZ3()
  const out = execFileSync(z3, [SMT_FILE], { encoding: "utf8" })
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
