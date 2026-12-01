// Rewriters (design 5.6): literal rules on code characters only (host runs, islands, template holes; never strings,
// comments or regular expressions), statement rules first and on their line, kind-1 segments for rewritten tokens.
import assert from "node:assert/strict"
import { test } from "node:test"
import { lower, toSource } from "vibelang-lang"
import { lowerAsync, plugin } from "../src/index.mjs"
import { literalCases, statementCases } from "./cases/rewriters.mjs"
import { at, eth, withHooks } from "./fixtures/support.mjs"

for (const c of [...literalCases, ...statementCases]) {
  test(`rewriter: ${c.name}`, async () => {
    const l = await lowerAsync(eth, c.source, withHooks())
    assert.equal(l.code.slice(l.preludeLength), c.lowered)
    assert.deepEqual(l.diagnostics.map(at), c.diagnostics ?? [])
  })
}

test("rewrite messages: the unit a value is not a whole number of, and the checksum hook's text", async () => {
  const l = await lowerAsync(eth, "const a = 1.5 days\nconst b = 0.0000000000000000001 ether\nconst c = 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB49\n", withHooks())
  assert.deepEqual(l.diagnostics.map((d) => d.text), [
    "1.5 days is not a whole number of seconds.",
    "0.0000000000000000001 ether is not a whole number of wei.",
    "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB49 is not a valid checksummed address. Fix the typo, or write it in lowercase to skip the check.",
  ])
})

test("a rewritten literal is a kind-1 segment: positions inside it map to the token, text around it stays exact", async () => {
  const source = "const fee = 1.5 ether + x\n"
  const l = await lowerAsync(eth, source, withHooks())
  const gen = l.code.indexOf("1500000000000000000n"), tail = l.code.indexOf("+ x")
  assert.ok(l.segments.some(([s, e, ss, se, k]) => k === 1 && s === gen && e === gen + 20 && ss === 12 && se === 21))
  assert.deepEqual(toSource(l, gen + 5), { line: 1, column: 18, offset: 17, exact: true })
  assert.deepEqual(toSource(l, tail + 2), { line: 1, column: 25, offset: 24, exact: true })
})

test("the plug-in's rewrite also works on text without a program (line offset kept)", () => {
  const r = plugin.rewrite({ language: eth, text: "x = 1.5 days", line: 4, context: "island", namespace: "__eth" })
  assert.equal(r.text, "x = 0n")
  assert.deepEqual(r.diagnostics.map(at), ["LK0110 4:5"])
  assert.deepEqual(r.segments, [[0, 4, 0, 4, 0], [4, 6, 4, 12, 1]])
})

test("without the plug-in the same text is copied with one LK0309 warning (the seam)", () => {
  const l = lower(eth, "const a = 1 ether\n")
  assert.equal(l.code.slice(l.preludeLength), "const a = 1 ether\n")
  assert.deepEqual(l.diagnostics.map((d) => [d.code, d.category]), [["LK0309", "warning"]])
})
