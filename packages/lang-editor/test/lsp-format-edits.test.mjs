// formatEdits: the line edits the proxy answers formatting with. Applying them gives the formatter's text, and
// a line the formatter does not change is never inside an edit.
import assert from "node:assert/strict"
import { test } from "node:test"
import fc from "fast-check"
import { formatEdits } from "../src/lsp/index.mjs"
import { applyEdits } from "./fixtures/lsp/client.mjs"

test("no change gives no edits; a changed middle line gives one edit of that line", () => {
  assert.deepEqual(formatEdits("a\nb\n", "a\nb\n"), [])
  assert.deepEqual(formatEdits("a\nb  \nc\n", "a\nb\nc\n"), [{ range: { start: { line: 1, character: 0 }, end: { line: 2, character: 0 } }, newText: "b\n" }])
})

test("two changes around an unchanged run give two edits that leave the run alone", () => {
  const before = "x {a}\nkeep 1\nkeep 2\ny {b}\n", after = "x {\n  a\n}\nkeep 1\nkeep 2\ny {\n  b\n}\n"
  const edits = formatEdits(before, after)
  assert.equal(edits.length, 2)
  assert.equal(applyEdits(before, edits), after)
  assert.ok(edits.every((e) => e.range.end.line <= 1 || e.range.start.line >= 3))
})

test("a change touching the last line falls back to one whole-document edit that still applies", () => {
  const edits = formatEdits("a\nb", "a\nc")
  assert.equal(edits.length, 1)
  assert.equal(applyEdits("a\nb", edits), "a\nc")
})

test("property: applying formatEdits(before, after) to before gives after", () => {
  const lines = fc.array(fc.constantFrom("a", "b", "c", "  d", "", "e {", "}"), { maxLength: 12 })
  fc.assert(fc.property(lines, lines, fc.boolean(), (x, y, nl) => {
    const before = x.join("\n") + (nl ? "\n" : ""), after = y.join("\n") + (nl ? "\n" : "")
    assert.equal(applyEdits(before, formatEdits(before, after)), after)
  }), { numRuns: 400, seed: 7 })
})
