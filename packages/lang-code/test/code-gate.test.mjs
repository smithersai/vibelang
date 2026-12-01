// The differential gate of design 5.6 against eth-lang's real lowerer: every committed reference input that uses
// only the slice's forms lowers byte for byte to eth-lang's output with the same preludeLength and declarations,
// and every failing input gets a kit diagnostic on each line eth-lang reports, with the same origin.
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { referenceDir, runGate } from "./fixtures/eth-gate.mjs"

const results = await runGate()

test("the committed reference is complete: every input's sha256 matches reference.json", () => {
  const meta = JSON.parse(readFileSync(new URL("reference.json", referenceDir), "utf8"))
  assert.equal(Object.keys(meta.inputs).length, results.length)
  for (const [path, digest] of Object.entries(meta.inputs)) assert.equal(createHash("sha256").update(readFileSync(new URL(path, referenceDir))).digest("hex"), digest, path)
})

test("every in-slice reference input is byte-equal to eth-lang's lowering, with the same preludeLength and declarations", () => {
  const lowered = results.filter((r) => r.kind === "lowered" && r.inSlice)
  assert.ok(lowered.length >= 13, `${lowered.length} in-slice inputs`)
  for (const r of lowered) {
    assert.equal(r.equal, true, `${r.input}: ${JSON.stringify(r.firstDifference)}`)
    assert.equal(r.preludeLength.equal, true, r.input)
    assert.equal(r.declarations.equal, true, r.input)
    assert.deepEqual(r.kitErrors, [], r.input)
  }
})

test("the inputs that use eth-lang's chain form are equal too, under the gate's chain form", () => {
  const chain = results.filter((r) => r.kind === "lowered" && !r.inSlice)
  assert.deepEqual(chain.map((r) => [r.input, r.forms, r.equal]), [["inputs/form-1.eth", ["chain"], true], ["inputs/form-2.eth", ["chain"], true]])
})

test("every failing reference input gets a kit diagnostic on each line eth-lang reports, with the same origin and code prefix", () => {
  const failing = results.filter((r) => r.kind === "failing")
  assert.equal(failing.length, 6)
  for (const r of failing) assert.ok(r.ok, `${r.input}: ${JSON.stringify(r.lines)} ${JSON.stringify(r.recovery)}`)
  for (const r of failing) for (const l of r.lines) assert.match(l.kit.code, l.source === "eth" ? /^(LK|ES)\d{4}$/ : /^(SOL|VYP)/, r.input)
  const solidity = failing.find((r) => r.input === "inputs/bad-solidity-error.eth").lines[0]
  assert.deepEqual([solidity.line, solidity.column, solidity.kit.column, solidity.kit.origin, solidity.kit.loader], [4, 5, 5, "loader", "solidity"])
})

test("recovery on failing inputs: the output keeps every source line, and the unclosed body is blank lines (no body text leaks)", () => {
  const failing = results.filter((r) => r.kind === "failing")
  for (const r of failing) assert.equal(r.recovery.kitLines, r.recovery.sourceLines, r.input)
  const unclosed = failing.find((r) => r.input === "inputs/bad-unclosed-body.eth").recovery
  assert.deepEqual(unclosed.placeholders, [{ declaration: "query Open", lines: [1, 2], blank: true }])
})
