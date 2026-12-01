// run-seconds: 120
// VIP-43: the names of a lowering file. A reference names the copied
// declaration directly, whatever alias, namespace or default import the
// source reaches it through, and a copied declaration that shares its name
// with one of another module is renamed name_mN.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { proveWorkspace } from "../_vip43-prove.mjs"

const here = dirname(fileURLToPath(import.meta.url))
const { project, prove, cleanup } = proveWorkspace(here)
const sources = Object.fromEntries(["main.vibe", "lib.vibe", "other.vibe"].map((file) => [file, readFileSync(join(here, file), "utf8")]))
try {
  const dir = project("names", sources)
  const r = prove(dir)
  assert.equal(r.status, 0, r.text)
  console.log(r.text.trimEnd())
  const lowering = readFileSync(join(dir, "proofs", "main.vibe.ts"), "utf8")
  console.log("--- proofs/main.vibe.ts")
  console.log(lowering.trimEnd())
  // No alias, namespace qualifier or default-import name reaches LemmaScript.
  for (const name of ["double", "lib.twice", "lib.helper", "lib.Pair", "zero", "cap ==="]) assert.equal(lowering.includes(name), false, name)
} finally {
  cleanup()
}
