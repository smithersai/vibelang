// The compiler diagnostic-code table (design 8.4): generated from three checked-in inputs, current, and read by
// `vibe-lang explain` through its guarded import of vibelang-lang-dev/codes/vibe-codes.json.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { test } from "node:test"
import { main } from "vibelang-lang-cli"
import { captureIo } from "vibelang-lang-cli/testing"
import { generate } from "../scripts/vibe-codes.mjs"

const tablePath = fileURLToPath(new URL("../codes/vibe-codes.json", import.meta.url))
const script = fileURLToPath(new URL("../scripts/vibe-codes.mjs", import.meta.url))
const table = JSON.parse(readFileSync(tablePath, "utf8"))
const explain = async (code) => {
  const io = captureIo(process.cwd())
  const exit = await main(["explain", code], io, { extensions: [] })
  return { exit, out: io.out.join(""), err: io.err.join("") }
}

test("vibe-codes --check passes: the committed table equals a fresh generation", () => {
  const r = spawnSync(process.execPath, [script, "--check"], { encoding: "utf8" })
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /is up to date \(\d+ EK codes, \d+ TS codes\)/)
  assert.equal(generate(), readFileSync(tablePath, "utf8"))
  assert.equal(spawnSync(process.execPath, [script], { encoding: "utf8" }).status, 2)
})

test("the table covers the three inputs: 130 imported lint rules, Appendix B and TypeScript's 2,228 messages", () => {
  const lint = JSON.parse(readFileSync(new URL("../../../docs/design/inventory/lint-codes.json", import.meta.url), "utf8"))
  for (const r of lint.rules) assert.match(table.codes[r.code]?.explain ?? "", new RegExp(`effecttsgo/${r.rule}\\b`), r.code)
  assert.equal(lint.rules.length, 130)
  assert.equal(table.counts.TS, 2228)
  assert.ok(table.counts.EK > 130 + 200, `EK codes: ${table.counts.EK}`)
  assert.deepEqual(table.codes.TS2322, { title: "Type '{0}' is not assignable to type '{1}'.", category: "error", explain: "TypeScript error. TypeScript publishes only this message template, no longer text." })
  assert.match(table.codes.EK4402.explain, /reaches the platform/)
  assert.match(table.codes.EK4402.explain, /VIP: 33\./)
  assert.equal(table.codes.EK0708.title, "Retired code; it will never be reassigned")
  assert.deepEqual(table.inputs.map((i) => i.file), ["docs/design/inventory/lint-codes.json", "docs/design/src/900-appendices.md", "typescript/tsc/internal/diagnostics/diagnosticMessages.json"])
})

test("explain prints text for EK4402, TS2322, TS2552 and TS2741", async () => {
  const want = {
    EK4402: /^EK4402: A value import of a Node builtin/,
    TS2322: /^TS2322: Type '\{0\}' is not assignable to type '\{1\}'\.\n\nTypeScript error\. TypeScript publishes only this message template, no longer text\.\n$/,
    TS2552: /^TS2552: Cannot find name '\{0\}'\. Did you mean '\{1\}'\?\n/,
    TS2741: /^TS2741: Property '\{0\}' is missing in type '\{1\}' but required in type '\{2\}'\.\n/,
  }
  for (const [code, pattern] of Object.entries(want)) {
    const r = await explain(code)
    assert.equal(r.exit, 0, `${code}: ${r.err}`)
    assert.match(r.out, pattern)
  }
  assert.equal((await explain("ts2322")).exit, 0)
})

test("explain of a code in none of the inputs exits 2", async () => {
  for (const code of ["TS999999", "EK9999", "XX0001"]) {
    const r = await explain(code)
    assert.equal(r.exit, 2, code)
    assert.match(r.err, new RegExp(`^Unknown (compiler )?code ${code}\\.$`, "m"))
  }
})
