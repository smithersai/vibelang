// formatLang: canonical text that parses back to the same IR, for every construct, the fixtures and the packs.
import assert from "node:assert/strict"
import { test } from "node:test"
import { parseLang } from "vibelang-lang-dsl"
import { formatLang } from "../src/index.mjs"
import { PACKS, packPath, parseFile, where } from "./support.mjs"

const FIXTURES = ["packages/lang-cli/test/fixtures/tweet", "packages/lang-cli/test/fixtures/eth"]

test("formatLang round-trips every construct, the fixtures and the packs, and is idempotent", () => {
  const sources = ["packages/lang-dsl/test/fixtures/kitchen-sink.lang", ...FIXTURES.map((d) => `${d}/language.lang`), "templates/lang/language.lang", ...PACKS.map(packPath)]
  for (const rel of sources) {
    const first = parseFile(rel)
    assert.deepEqual(where(first.diagnostics), [], rel)
    const text = formatLang(first.document), again = parseLang(text)
    assert.deepEqual(where(again.diagnostics), [], `${rel}\n${text}`)
    assert.deepEqual(again.document, first.document, rel)
    assert.equal(formatLang(again.document), text, rel)
  }
})

test("a language with an extension and no binding for it gets `file \"*.x\" { virtual main.ts = name(self) }`", () => {
  const text = formatLang({ languages: [{ kit: 1, name: "tiny", extension: ".tiny", runtime: { module: "tiny" }, forms: {} }] })
  assert.equal(text, 'language tiny {\n  runtime "tiny"\n}\n\nfile "*.tiny" {\n  virtual main.ts = tiny(self)\n}\n')
  assert.equal(parseLang(text).document.languages[0].extension, ".tiny")
})

test("predicates print with the fewest parentheses that keep their nesting", () => {
  const rule = (require) => formatLang({ languages: [{ kit: 1, name: "p", forms: {}, ontology: { rules: { R: { on: "T", code: "P0001", require, message: "m" } } } }] }).match(/require (.*)/)[1]
  const a = { path: "a", equals: 1 }, b = { path: "b", gt: 2 }, c = { path: "c", exists: false }
  assert.equal(rule({ any: [{ all: [a, b] }, c] }), "a == 1 and b > 2 or c absent")
  assert.equal(rule({ all: [{ any: [a, b] }, c] }), "(a == 1 or b > 2) and c absent")
  assert.equal(rule({ all: [{ all: [a, b] }, c] }), "(a == 1 and b > 2) and c absent")
  assert.equal(rule({ any: [{ any: [a, b] }, c] }), "(a == 1 or b > 2) or c absent")
  assert.equal(rule({ not: { any: [a, b] } }), "not (a == 1 or b > 2)")
  assert.equal(rule({ all: [a] }), "all(a == 1)")
  for (const p of [{ any: [{ all: [a, b] }, c] }, { all: [{ any: [a, b] }, c] }, { all: [{ all: [a, b] }, c] }, { any: [{ any: [a, b] }, c] }, { not: { any: [a, b] } }, { all: [a] }, { any: [] }]) {
    const L = { kit: 1, name: "p", forms: {}, ontology: { rules: { R: { on: "T", code: "P0001", require: p, message: "m" } } } }
    assert.deepEqual(parseLang(formatLang({ languages: [L] })).document.languages[0], L)
  }
})
