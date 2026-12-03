// LK06xx: each syntax error is reported once, at its span, and parsing goes on with the next statement.
import assert from "node:assert/strict"
import { test } from "node:test"
import { lex } from "../src/lex.mjs"
import { parseLang } from "../src/index.mjs"

const diag = (text) => parseLang(text, { file: "t.lang" }).diagnostics.map((d) => `${d.line}:${d.column}-${d.endLine}:${d.endColumn} ${d.code} ${d.text}`)

test("the lexer: words with hyphens, numbers, both string kinds, comments, operators", () => {
  const { tokens, diagnostics } = lex('publish-due a->b = -1.5e3 "q\\"\\u0041" \'r\\d\' /* c\n */ x // y\n|> == != >= <= ;')
  assert.deepEqual(diagnostics, [])
  assert.deepEqual(tokens.map((t) => [t.t, t.v]), [["id", "publish-due"], ["id", "a"], ["op", "->"], ["id", "b"], ["op", "="], ["num", -1500], ["str", 'q"A'], ["str", "r\\d"], ["id", "x"], ["op", "|>"], ["op", "=="], ["op", "!="], ["op", ">="], ["op", "<="], ["op", ";"], ["eof", ""]])
  assert.deepEqual(tokens.map((t) => t.nl), [true, false, false, false, false, false, false, false, true, true, false, false, false, false, false, true])
  assert.deepEqual(lex('"abc\nx').diagnostics.map((d) => d.code), ["LK0602"])
  assert.deepEqual(lex("/* open").diagnostics.map((d) => d.code), ["LK0602"])
  assert.deepEqual(lex("a ` b").diagnostics.map((d) => [d.code, d.start]), [["LK0601", 2]])
  assert.deepEqual(lex('"\\q"').diagnostics.map((d) => d.code), ["LK0601"])
})

test("`uses` is LK0608: the keyword is `target`", () => {
  assert.deepEqual(diag("language a {\n  uses effect\n}"), ["2:3-2:7 LK0608 `uses` is not a keyword: a language names what it lowers into with `target <language>`."])
})

test("unknown statements list what is valid in their context (LK0604)", () => {
  const [d] = diag("language a {\n  frm x {}\n}")
  assert.match(d, /^2:3-2:6 LK0604 Unknown statement `frm` in language `a`\. Valid here: target, codes, doc, .*form, monad, ontology, compose, bridge, run, skill, cli\.$/)
  assert.match(diag("language a { form f { fild x: int } }")[0], /^1:23-1:27 LK0604 Unknown statement `fild` in form `f`/)
  assert.match(diag("blah")[0], /^1:1-1:5 LK0604 Unknown statement `blah` in a \.lang file\. Valid here: language, file\.$/)
})

test("syntax errors are LK0603 at the offending token, and the next statement still parses", () => {
  const r = parseLang("language a {\n  codes 12\n  doc \"ok\"\n  form f { field x: int = }\n  runtime \"r\"\n}", { file: "t.lang" })
  assert.deepEqual(r.diagnostics.map((d) => `${d.line}:${d.column} ${d.code} ${d.text}`), [
    "2:9 LK0603 Expected a quoted string, found `12`.",
    "4:27 LK0603 Expected a literal (string, number, boolean or [list]), found `}`.",
  ])
  assert.equal(r.document.languages[0].doc, "ok")
  assert.deepEqual(r.document.languages[0].runtime, { module: "r" })
  assert.equal(r.diagnostics[0].file, "t.lang")
  assert.deepEqual(diag("language a {"), ["1:13-1:13 LK0603 Expected `}`, found the end of the file."])
  assert.deepEqual(diag("language a { codes \"A\" \"B\" }"), ["1:24-1:27 LK0603 Expected the end of the statement, found \"B\"."])
})

test("enumerated values name their choices", () => {
  assert.deepEqual(diag("language a { ontology { rule R on T { code A0001; severity fatal; require x == 1; message \"m\" } } }"), ["1:60-1:65 LK0603 Expected severity: `error`, `warning`, `suggestion`, `off`, found `fatal`."])
  assert.deepEqual(diag("language a { form f { body maybe } }"), ["1:28-1:33 LK0603 Expected body: `required`, `optional`, found `maybe`."])
})

test("duplicates are LK0605 at the second declaration", () => {
  assert.deepEqual(diag("language a {\n  form f { type F }\n  form f { type G }\n}").map((d) => d.slice(0, 14)), ["3:8-3:9 LK0605"])
  assert.deepEqual(diag("language a { form f { field x: int; field x: string } }"), ["1:43-1:44 LK0605 Field `x` is declared twice."])
  assert.deepEqual(diag("language a { codes \"A\"; codes \"B\" }"), ["1:25-1:30 LK0605 `codes` is given twice."])
  assert.deepEqual(diag("language a {}\nlanguage a {}"), ["2:10-2:11 LK0605 Language `a` is declared twice."])
  assert.deepEqual(diag("language a { enum E { x }; enum E { y } }"), ["1:33-1:34 LK0605 Enum `E` is declared twice."])
})

test("required members of a monad and a rule (LK0603), and what a syntax form may hold (LK0606)", () => {
  assert.deepEqual(diag("language a { monad m { type M<A> } }"), ["1:20-1:21 LK0603 Monad `m` needs `bind <keyword>`."])
  assert.deepEqual(diag("language a { ontology { rule R on T { code A0001 } } }"), ["1:37-1:38 LK0603 Rule `R` needs `require`.", "1:37-1:38 LK0603 Rule `R` needs `message`."])
  assert.deepEqual(diag("language a { form f { syntax \"f\" x: expr; field y: int } }"), ["1:19-1:20 LK0606 A `syntax` form takes keywords, syntax, lower, doc and slot only, not `fields`."])
})

test("units are `1eN` (N decimals) or a positive whole number", () => {
  assert.deepEqual(diag("language a { rewrite unit bigint { x = 2.5 } }"), ["1:40-1:43 LK0603 Expected `1eN` (N decimals) or a positive whole number, found `2.5`."])
})

test("bridge statements are checked for shape", () => {
  assert.match(diag("language a { bridge { a.b frobs c.d } }")[0], /^1:23-1:24 LK0604 Unknown statement `a` in bridge\. Valid here: rename A\.x -> y/)
})

test("file bindings: sources are self, blocks(\"tag\") or extract(source, language)", () => {
  assert.deepEqual(diag('file "*.x" { virtual main.ts = a(other) }'), ["1:34-1:39 LK0603 Expected `self`, `blocks(\"tag\")` or `extract(source, language)`, found `other`."])
  assert.deepEqual(diag('file "*.x" when "@x" { }'), ["1:17-1:21 LK0603 Expected `directive`, found \"@x\"."])
})

test("codes.json explains every code the parser and the composition raise, and each Bad example raises it", async () => {
  const { default: CODES } = await import("../src/codes.json", { with: { type: "json" } })
  const { readFileSync } = await import("node:fs")
  const src = ["parse.mjs", "lex.mjs", "compose.mjs"].map((f) => readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8")).join("\n")
  const raised = [...new Set(src.match(/LK0[67]\d\d/g))].sort()
  assert.deepEqual(Object.keys(CODES).filter((k) => k !== "//").sort(), raised)
  for (const code of raised.filter((c) => c.startsWith("LK06"))) {
    assert.ok(parseLang(CODES[code].bad).diagnostics.some((d) => d.code === code), code)
    assert.deepEqual(parseLang(CODES[code].good).diagnostics, [], code)
  }
})
