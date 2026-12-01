// The frozen parse-tree contract (design 10.1): Declaration.comments and Statement spans.
import assert from "node:assert/strict"
import { test } from "node:test"
import { parse } from "../src/index.mjs"
import { tweet } from "./support.mjs"

const source = [
  "voice Will { // who",
  "  // the handle",
  "  handle \"@fucory\" /* inline */",
  "  about \"Builds compilers.\"; never \"hashtags\", \"emoji\"",
  "  /* block",
  "     comment */",
  "}",
  "",
].join("\n")

test("Declaration.comments lists every comment inside the declaration, in source order", () => {
  const [d] = parse(tweet, source).declarations
  assert.deepEqual(d.comments.map((c) => source.slice(c.start, c.end)), ["// who", "// the handle", "/* inline */", "/* block\n     comment */"])
})

test("a statement's span covers its key and values and nothing else", () => {
  const [d] = parse(tweet, source).declarations
  assert.deepEqual(d.statements.map((s) => source.slice(s.start, s.end)), ["handle \"@fucory\"", "about \"Builds compilers.\"", "never \"hashtags\", \"emoji\""])
  assert.deepEqual(d.statements.map((s) => [s.field, s.key.map((k) => k.text), s.values.map((v) => v.text)]), [
    ["handle", ["handle"], ["\"@fucory\""]],
    ["about", ["about"], ["\"Builds compilers.\""]],
    ["never", ["never"], ["\"hashtags\"", "\"emoji\""]],
  ])
})

test("the declaration span runs from the line start to the closing brace; the body span is the braces", () => {
  const [d] = parse(tweet, `  ${source}`).declarations
  assert.equal(d.start, 0)
  assert.equal(d.indent, "  ")
  assert.equal(`  ${source}`.slice(d.body.start, d.body.end).at(-1), "}")
  assert.equal(d.end, d.body.end)
})
