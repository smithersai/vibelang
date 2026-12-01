// Scanner totality and regex preceders added with the split (design 6.1, D26): the scanner never throws, also on
// deeply nested template literals, and `instanceof`, `new` and `delete` are followed by an operand, so a `/` after
// them starts a regex literal.
import assert from "node:assert/strict"
import { test } from "node:test"
import { matchClose, openDepth, runs, skipNonCode } from "../src/scan.mjs"

const nested = (depth) => `${"`a${".repeat(depth)}x${"}`".repeat(depth)}`
const covers = (text, rs) => {
  let at = 0
  for (const r of rs) {
    assert.equal(r.start, at)
    assert.ok(r.end > r.start)
    at = r.end
  }
  assert.equal(at, text.length)
}

for (const depth of [10, 900, 5000, 60000]) {
  test(`a template literal nested ${depth} deep is scanned without throwing and covered exactly once`, () => {
    const text = `const s = ${nested(depth)}\nconst t = 1\n`
    const rs = runs(text)
    covers(text, rs)
    const end = skipNonCode(text, 10)
    assert.ok(end > 10 && end <= text.length)
    assert.equal(typeof openDepth(text), "number")
    assert.ok(matchClose(`(${text})`, 0) >= -1)
  })
}

test("below the nesting cap the scan is exact: the template ends where it closes and later code is code", () => {
  const text = `const s = ${nested(900)}\nconst t = 1\n`
  assert.equal(skipNonCode(text, 10), text.indexOf("\nconst t"))
  assert.equal(runs(text).at(-1).kind, "code")
  assert.deepEqual(runs(text).filter((r) => r.kind === "template").length > 0, true)
})

test("past the nesting cap the rest of the text is template text, so nothing later is mistaken for code", () => {
  const text = `const s = ${nested(5000)}\nvoice Will {\n`
  const last = runs(text).at(-1)
  assert.equal(last.kind, "template")
  assert.equal(last.end, text.length)
})

const kinds = (text) => runs(text).map((r) => `${r.kind}:${text.slice(r.start, r.end)}`)

test("a `/` after `instanceof`, `new` or `delete` starts a regex literal", () => {
  assert.deepEqual(kinds("x = a instanceof /}/"), ["code:x = a instanceof ", "regex:/}/"])
  assert.deepEqual(kinds("x = new /}/"), ["code:x = new ", "regex:/}/"])
  assert.deepEqual(kinds("delete /a/.b"), ["code:delete ", "regex:/a/", "code:.b"])
  assert.equal(openDepth("if (x instanceof /{/) {}"), 0)
})

test("a property named `new` or `instanceof` is still followed by a division", () => {
  assert.deepEqual(kinds("x = a.new / 2 / 3"), ["code:x = a.new / 2 / 3"])
  assert.deepEqual(kinds("x = a.instanceof / b"), ["code:x = a.instanceof / b"])
  assert.deepEqual(kinds("renew / 2"), ["code:renew / 2"])
})
