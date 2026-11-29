import { strict as assert } from "node:assert"
import { spawnSync } from "node:child_process"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../", import.meta.url))
const smtFile = join(root, "docs/design/formal/vip78-api-soundness.smt2")

function findZ3() {
  for (const candidate of [
    "/home/lane/tools/z3-5.3.3-x64-glibc-2.39/bin/z3",
    "/opt/homebrew/bin/z3",
    "/usr/local/bin/z3",
    "/usr/bin/z3",
    "z3",
  ]) {
    if (candidate === "z3" || existsSync(candidate)) {
      const check = spawnSync(candidate, ["--version"], { encoding: "utf8" })
      if (check.status === 0) return candidate
    }
  }
  return null
}

test("VIP-78 formal api declaration soundness proofs pass in Z3 (8/8 unsat)", (t) => {
  const z3 = findZ3()
  if (!z3) {
    t.skip("z3 not installed on this host")
    return
  }
  const res = spawnSync(z3, [smtFile], { encoding: "utf8" })
  assert.equal(res.status, 0, `z3 exited ${res.status}:\n${res.stderr}`)
  const lines = res.stdout.trim().split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  assert.equal(lines.length, 8, `expected 8 theorem results, got ${lines.length}: ${lines.join(", ")}`)
  assert.deepEqual(lines, Array(8).fill("unsat"), `all 8 theorems must be unsat, got: ${lines.join(", ")}`)
})
