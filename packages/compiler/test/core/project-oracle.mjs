import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"

// VIBELANG_CHECK_PROJECT_PROOF=1 npm test checks Lean in addition to the
// ordinary assertions. No Lean installation is needed for the regular suite.
export function checkProjectTrace(name, observed, model = "Project") {
  if (process.env.VIBELANG_CHECK_PROJECT_PROOF !== "1") return
  const proof = new URL("../../../../verify/lean/" + model + ".lean", import.meta.url)
  const result = spawnSync("lean", ["-DwarningAsError=true", "--run", fileURLToPath(proof)], {
    cwd: new URL(".", proof), encoding: "utf8"
  })
  assert.equal(result.status, 0, result.error?.message ?? result.stdout + result.stderr)
  assert.deepEqual(observed, JSON.parse(result.stdout)[name])
}
