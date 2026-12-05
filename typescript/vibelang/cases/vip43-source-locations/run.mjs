// run-seconds: 120
// VIP-43: where vibelang prove reports a Dafny error. The stand-in Dafny
// fails the line after the first method's header, the postcondition of
// total, so EK4315 stands at the ensures the clause came from. The
// diagnostic carries the P.dfy location as related information, which this
// output format does not print (TestReportDafnyErrors checks it).
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { proveWorkspace } from "../_vip43-prove.mjs"

const here = dirname(fileURLToPath(import.meta.url))
const { project, prove, cleanup } = proveWorkspace(here)
try {
  const dir = project("located", { "main.vibe": readFileSync(join(here, "main.vibe"), "utf8") })
  const r = prove(dir, [], { FAKE_STAGE: "verify" })
  assert.equal(r.status, 1, r.text)
  const lines = r.text.split("\n").map((line) => line.replace(/^.*<project>\//, ""))
  const at = lines.findIndex((line) => line.includes("error EK4315"))
  assert.notEqual(at, -1, r.text)
  console.log(lines.slice(at).join("\n").trimEnd())
  // Line 14, column 20: the expression of ensures((r) => r === sumTo(n)).
  assert.match(lines[at], /^main\.vibe\(14,20\): error EK4315: total is not proved/)
} finally {
  cleanup()
}
