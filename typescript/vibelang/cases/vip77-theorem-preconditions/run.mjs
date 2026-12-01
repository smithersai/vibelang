// run-seconds: 120
// VIP-77 §4: vibelang prove writes each schema parameter's `where` range and
// predicate as //@ requires lines, and the schema's type as its base type.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { proveWorkspace } from "../_vip43-prove.mjs"

const here = dirname(fileURLToPath(import.meta.url))
const { project, prove, cleanup } = proveWorkspace(here)
try {
  const dir = project("proved", { "main.vibe": readFileSync(join(here, "main.vibe"), "utf8") })
  const r = prove(dir)
  assert.equal(r.status, 0, r.text)
  console.log(readFileSync(join(dir, "proofs", "main.vibe.ts"), "utf8").trimEnd())
} finally {
  cleanup()
}
