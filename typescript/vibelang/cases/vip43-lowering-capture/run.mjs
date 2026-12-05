// run-seconds: 120
// VIP-43: a lowering file's names when a parameter spells the name of a
// declaration that a reference reaches through an alias or a namespace. The
// copied declaration is renamed, so the lowering states cap === limit about
// two different things and a prover cannot read it as limit === limit. The
// stand-in toolchain proves nothing about the formulas: this case pins the
// text LemmaScript is given.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { proveWorkspace } from "../_vip43-prove.mjs"

const here = dirname(fileURLToPath(import.meta.url))
const { project, prove, cleanup } = proveWorkspace(here)
const sources = Object.fromEntries(["main.vibe", "lib.vibe"].map((file) => [file, readFileSync(join(here, file), "utf8")]))
try {
  const dir = project("capture", sources)
  const r = prove(dir)
  assert.equal(r.status, 0, r.text)
  const lowering = readFileSync(join(dir, "proofs", "main.vibe.ts"), "utf8")
  console.log(lowering.trimEnd())
  assert.equal(lowering.includes("(limit === limit)"), false, "the parameter captured the constant")
  assert.equal(lowering.includes("//@ ensures (limit_m1 === limit)"), true)
  assert.equal(lowering.includes("//@ ensures (twice_m1(twice) === (twice + twice))"), true)
  assert.equal(lowering.includes("//@ ensures forall(k1: nat, ((k1 < xs.length) ==> ((k1 + k0) >= 3)))"), true, "the quantifier index captured the constant k0")
} finally {
  cleanup()
}
