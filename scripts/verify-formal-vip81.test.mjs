import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync } from "node:fs"
import { resolve } from "node:path"
import test from "node:test"

const SMT_FILE = resolve("docs/design/formal/vip81-ffi-abi-soundness.smt2")

function discoverZ3() {
  const candidates = [
    process.env.Z3_BIN,
    "z3",
    "/opt/homebrew/bin/z3",
    "/usr/local/bin/z3",
    "/usr/bin/z3"
  ].filter(Boolean)
  for (const bin of candidates) {
    if (bin.includes("/") && !existsSync(bin)) continue
    try {
      execFileSync(bin, ["--version"], { stdio: "ignore" })
      return bin
    } catch {
      // try next
    }
  }
  return null
}

test("VIP-81 formal FFI ABI & capability soundness theorems pass in Z3 (8/8 unsat)", (t) => {
  const z3 = discoverZ3()
  if (!z3) {
    t.skip("z3 binary not installed on this host")
    return
  }
  const out = execFileSync(z3, [SMT_FILE], { encoding: "utf8" })
  const verdicts = out
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line === "sat" || line === "unsat" || line === "unknown")

  assert.equal(
    verdicts.length,
    8,
    `Expected 8 theorem verdicts from Z3, got ${verdicts.length}:\n${out}`
  )
  for (let i = 0; i < verdicts.length; i++) {
    assert.equal(
      verdicts[i],
      "unsat",
      `Theorem ${i + 1} produced counterexample (${verdicts[i]}):\n${out}`
    )
  }
})
