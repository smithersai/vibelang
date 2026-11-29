import { strict as assert } from "node:assert"
import { spawnSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../", import.meta.url))
const smtFile = join(root, "docs/design/formal/vip77-schema-brand-where.smt2")
const leanFile = join(root, "docs/design/formal/Vip77SchemaBrandWhere.lean")

function findBinary(candidates) {
  for (const candidate of candidates) {
    if (!candidate.includes("/") || existsSync(candidate)) {
      const check = spawnSync(candidate, ["--version"], { encoding: "utf8" })
      if (check.status === 0) return candidate
    }
  }
  return null
}

test("VIP-77 formal nominal brand & refinement where soundness proofs pass in Z3 (7/7 unsat)", (t) => {
  const z3 = findBinary(["/opt/homebrew/bin/z3", "/usr/local/bin/z3", "/usr/bin/z3", "z3"])
  if (!z3) {
    t.skip("z3 not installed on this host")
    return
  }
  const res = spawnSync(z3, [smtFile], { encoding: "utf8" })
  assert.equal(res.status, 0, `z3 exited ${res.status}:\n${res.stderr}`)
  const lines = res.stdout.trim().split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  assert.equal(lines.length, 7, `expected 7 theorem results, got ${lines.length}: ${lines.join(", ")}`)
  assert.deepEqual(lines, Array(7).fill("unsat"), `all 7 theorems must be unsat, got: ${lines.join(", ")}`)
})

test("VIP-77 formal soundness theorems typecheck in Lean 4 with zero sorrys", (t) => {
  const src = readFileSync(leanFile, "utf8").replace(/\/-[\s\S]*?-\//g, "").replace(/--.*$/gm, "")
  assert.equal(/\bsorry\b/.test(src), false, "Lean proof must contain zero sorrys")
  const lean = findBinary(["/home/lane/.elan/bin/lean", "lean"])
  if (!lean) {
    t.skip("lean not installed on this host")
    return
  }
  const res = spawnSync(lean, [leanFile], { encoding: "utf8" })
  assert.equal(res.status, 0, `lean exited ${res.status}:\n${res.stdout}\n${res.stderr}`)
})
