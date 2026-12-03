// The analyzers' false-positive sweep on a sample: check-parity.mjs --tsgo --sweep over every k-th acceptance case
// (the ones that expect no owned code included), patched tsgo with lang-mapper as the content mapper. Fails when a
// sampled case reports an owned code it does not expect, or differs without an accepted reason. The full sweep:
//
//   VIBELANG_TSGO_REQUIRE=1 node test/check-parity.mjs --tsgo --sweep --require-all
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { tsgoPath } from "../../tsgo/index.mjs"

let tsgo
try { tsgo = tsgoPath() } catch (error) { if (process.env.VIBELANG_TSGO_REQUIRE === "1") throw error }
const skip = tsgo ? false : "no patched tsgo; run sh scripts/tsgo/build.sh"
const sample = process.env.VIBELANG_SWEEP_SAMPLE ?? "48"

test(`analyzer sweep: ${sample} sampled cases report no false positive`, { skip, timeout: 900_000 }, () => {
  const script = fileURLToPath(new URL("check-parity.mjs", import.meta.url))
  const run = spawnSync(process.execPath, [script, "--tsgo", "--sweep", "--sample", sample, "--require-all", "--show", "20", "--jobs", "3"],
    { encoding: "utf8", env: { ...process.env, VIBELANG_TSGO_REQUIRE: process.env.VIBELANG_TSGO_REQUIRE ?? "" } })
  const out = run.stdout + run.stderr
  if (/check-parity: skipped/.test(out)) return
  const summary = /^sweep \(tsgo\): (\d+) cases, (\d+) expecting no owned code; false positives: (\d+)/m.exec(out)
  assert.ok(summary, out)
  assert.ok(+summary[1] >= Math.min(+sample, 40), `sampled ${summary[1]} cases\n${out}`)
  assert.equal(+summary[3], 0, out)
  assert.equal(run.status, 0, out)
})
