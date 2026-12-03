// The canonical printer (design 14 feature 1, 10.5): layout, canonical keys, comments, host text, error files.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { compileDefinition, parse } from "vibelang-lang"
import { tweetFixture } from "vibelang-lang-cli/testing"
import { formatProgram, sameForms } from "../src/format.mjs"
import { readDefinition } from "../../lang-dsl/src/node.mjs"

const tweet = compileDefinition(readDefinition(`${tweetFixture()}/language.lang`))
const read = (name) => readFileSync(new URL(`fixtures/format/${name}`, import.meta.url), "utf8")
const fmt = (source, options) => formatProgram(tweet, source, options)

test("a messy file prints in canonical form: one statement per line, canonical keys, comments kept, host untouched", () => {
  const messy = read("messy.tweet"), want = read("messy.formatted.tweet")
  assert.equal(fmt(messy), want)
  assert.equal(fmt(want), want)
  assert.ok(sameForms(tweet, messy, want))
})

test("a body with one statement stays on one line only when the source had it on one line", () => {
  assert.equal(fmt('voice W {about   "a"}\n'), 'voice W { about "a" }\n')
  assert.equal(fmt('voice W {\nabout "a"}\n'), 'voice W {\n  about "a"\n}\n')
  assert.equal(fmt('voice W {about "a"; handle "@w"}\n'), 'voice W {\n  about "a"\n  handle "@w"\n}\n')
  assert.equal(fmt("rubric Empty {   }\n"), "rubric Empty {}\n")
  assert.equal(fmt("rubric Empty {\n\n}\n"), "rubric Empty {\n}\n")
})

test("canonical key spelling is the first alias; multi-word keys are printed with one space", () => {
  assert.equal(fmt('voice W {\n  examples "a"\n  sounds    like "b"\n  about "c"\n}\n'), 'voice W {\n  example "a"\n  sounds like "b"\n  about "c"\n}\n')
  assert.equal(fmt("schedule S {\n  thread A\n  at \"x\"\n}\n"), "schedule S {\n  post A\n  at \"x\"\n}\n")
})

test("strings keep their quote style and text; spacing between tokens keeps adjacency and puts one space after commas", () => {
  const out = fmt("voice W {\n  about 'it\\'s'\n  never \"a\"  ,'b' ,  `c`\n}\n")
  assert.match(out, /never "a", 'b', `c`/)
  assert.match(out, /about 'it\\'s'/)
  assert.equal(fmt("rubric R {\n  slop<=1\n  hook   >=   3\n}\n"), "rubric R {\n  slop<=1\n  hook >= 3\n}\n")
})

test("comments: on the brace line, own-line, trailing and inside a statement (which is then kept as written)", () => {
  const src = "voice W { /* lead */\n  // own line\n  about   \"a\" // trails\n  never \"x\", /* mid */ \"y\"\n}\n"
  assert.equal(fmt(src), "voice W { /* lead */\n  // own line\n  about \"a\" // trails\n  never \"x\", /* mid */ \"y\"\n}\n")
  assert.deepEqual(parse(tweet, fmt(src)).declarations[0].comments.length, 4)
})

test("at most one blank line between statements and none at the edges of a body", () => {
  assert.equal(fmt('voice W {\n\n\n  about "a"\n\n\n\n  handle "@w"\n\n}\n'), 'voice W {\n  about "a"\n\n  handle "@w"\n}\n')
})

test("CRLF bodies keep CRLF line ends", () => {
  assert.equal(fmt('voice W {\r\n  about   "a"\r\n  handle "@w" }\r\n'), 'voice W {\r\n  about "a"\r\n  handle "@w"\r\n}\r\n')
})

test("the indent option sets the statement indent", () => {
  assert.equal(fmt('voice W {\n about "a"\n}\n', { indent: "\t" }), 'voice W {\n\tabout "a"\n}\n')
})

test("a file with error diagnostics is returned unchanged", () => {
  const bad = readFileSync(`${tweetFixture()}/cases/bad.tweet`, "utf8")
  assert.ok(parse(tweet, bad).diagnostics.some((d) => d.category === "error"))
  assert.equal(fmt(bad), bad)
  const unclosed = 'voice   W {\n  about "a"\n'
  assert.equal(fmt(unclosed), unclosed)
})

test("host text is never changed, including text after a closing brace and before the first form", () => {
  const src = "import { x }   from \"./y.vibe\"\nvoice W {about \"a\"}   ;const  z = 1 // after\nconst q=2\n"
  const out = fmt(src)
  assert.equal(out, "import { x }   from \"./y.vibe\"\nvoice W { about \"a\" }   ;const  z = 1 // after\nconst q=2\n")
  const host = (s) => parse(tweet, s).host.map((h) => s.slice(h.start, h.end))
  assert.deepEqual(host(out), host(src))
})

test("a printing that would change the parse is not applied: that declaration keeps its source text", () => {
  const def = {
    kit: 1, name: "keys", extension: ".keys", codes: "KS", runtime: { module: "keys" },
    forms: { route: { type: "Route", fields: { go: { key: ["go", "g"], type: "word" }, goTo: { key: "go to", type: "word" } } } },
  }
  const keys = compileDefinition(def)
  const src = "route A {\n  g   to\n}\nroute B {\n  go   home\n}\n"
  assert.equal(parse(keys, src).diagnostics.length, 0)
  const out = formatProgram(keys, src)
  assert.equal(out, "route A {\n  g   to\n}\nroute B {\n  go home\n}\n")
  assert.equal(formatProgram(keys, out), out)
  assert.ok(sameForms(keys, src, out))
})

test("the shared tweet fixture's examples and corpus are already canonical", () => {
  for (const f of ["examples/shower-thought.tweet", "examples/launch-thread.tweet", "examples/with-main.tweet", "corpus/ok-plain.tweet"]) {
    const s = readFileSync(`${tweetFixture()}/${f}`, "utf8")
    assert.equal(fmt(s), s, f)
  }
})

test("code-bearing forms (eth slice): statements of record-like fields are spaced around their islands; islands, statement-rule lines and block host statements are kept byte for byte", async (t) => {
  const { ethFixture } = await import("vibelang-lang-cli/testing")
  const eth = compileDefinition(readDefinition(`${ethFixture()}/language.lang`))
  const src = [
    "object CoinToken {",
    "  key   address  // k",
    "  title    symbol",
    "  prop supply:  bigint =  self.read.totalSupply()",
    "}",
    "action Pay on CoinToken (to: Address,   amount: bigint) {",
    "  require amount >   0n else \"amount must be positive\"",
    "    const x =   1",
    "}",
    "",
  ].join("\n")
  const out = formatProgram(eth, src)
  const statements = parse(eth, src).declarations.flatMap((d) => d.statements)
  if (!statements.length) return t.skip("the core parser does not read code-bearing bodies yet (package code-forms)")
  assert.equal(out, src.replace("key   address  // k", "key address // k").replace("title    symbol", "title symbol").replace("supply:  bigint =  self", "supply: bigint = self"))
  assert.equal(formatProgram(eth, out), out)
})

test("code-bearing forms: the header on one line with one space between tokens, statements at the two-space indent", async () => {
  const { ethFixture } = await import("vibelang-lang-cli/testing")
  const eth = compileDefinition(readDefinition(`${ethFixture()}/language.lang`))
  const src = [
    "object   Spaced {",
    "    key address",
    "    prop  x: bigint = 1n",
    "",
    "",
    "      link   t: Spaced = effect {",
    "        return \"0x00000000000000000000000000000000000000a1\"",
    "      }   ",
    "   }",
    "export   action\tPay  on   Spaced   (to: Address,   amount: bigint)   {",
    "    require amount > 0n else \"amount must be positive\"",
    "}",
    "query  Q   on Local ()   {   return 1n }",
    "object One { key address }",
    "",
  ].join("\n")
  const out = formatProgram(eth, src)
  assert.equal(out, [
    "object Spaced {",
    "  key address",
    "  prop x: bigint = 1n",
    "",
    "  link t: Spaced = effect {",
    "        return \"0x00000000000000000000000000000000000000a1\"",
    "      }",
    "}",
    "export action Pay on Spaced (to: Address,   amount: bigint) {",
    "    require amount > 0n else \"amount must be positive\"",
    "}",
    "query Q on Local () {   return 1n }",
    "object One { key address }",
    "",
  ].join("\n"))
  assert.equal(formatProgram(eth, out), out)
  assert.ok(sameForms(eth, src, out))
})
