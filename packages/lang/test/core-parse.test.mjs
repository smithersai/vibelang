// The parser (design 6): one pass, every error, recovery per statement and declaration (D4).
import assert from "node:assert/strict"
import { test } from "node:test"
import { parse } from "../src/index.mjs"
import { at, fixtureDir, read, tweet } from "./support.mjs"

const bad = read(new URL("cases/bad.tweet", fixtureDir("tweet")))

test("bad.tweet: the parser reports its three syntax defects in one pass and keeps every declaration", () => {
  const p = parse(tweet, bad, { file: "cases/bad.tweet" })
  assert.deepEqual(p.diagnostics.map(at), ["LK0101 9:3", "LK0102 10:9", "LK0102 19:12"])
  assert.deepEqual(p.declarations.map((d) => `${d.keyword} ${d.name} ${d.line}`), ["voice Will 7", "thought T 12", "rubric Loose 13", "tweet A 16", "tweet B 22", "schedule S 26"])
  assert.deepEqual(p.hostNames, ["NotAVoice", "s"])
  assert.equal(p.declarations[0].ok, false)
  assert.equal(p.declarations[1].fields.text.value, "say \"hi\" now")
})

test("a form inside a comment, string or template is host text", () => {
  const p = parse(tweet, "/*\nvoice A { about \"x\" }\n*/\nconst s = `\nvoice B { about \"y\" }\n`\nconst t = \"voice C\"\nvoice D { about \"z\" }\n")
  assert.deepEqual(p.declarations.map((d) => d.name), ["D"])
})

test("form recognition: an operator after the name means host text; a form needs line start and depth 0", () => {
  const p = parse(tweet, "const voice = 3\nvoice.x = 1\nfunction f() {\n  voice Inner { about \"no\" }\n}\nexport voice Out { about \"yes\" }\n")
  assert.deepEqual(p.declarations.map((d) => [d.name, d.exported]), [["Out", true]])
})

test("required fields, duplicates, inline strings and missing bodies", () => {
  const p = parse(tweet, "voice A {\n  handle \"@a\"\n}\nvoice B {\n  about \"a\"\n  about \"b\"\n}\nrubric C \"no inline\" {\n}\nvoice D\n")
  assert.deepEqual(p.diagnostics.map(at), ["LK0105 1:7", "LK0104 6:3", "LK0106 8:10", "LK0007 10:1"])
})

test("tokens: malformed numbers, bare < and >, unterminated strings, unexpected characters", () => {
  const p = parse(tweet, "tweet A from T {\n  max 1.2.3\n}\nrubric R {\n  slop < 2\n}\nvoice V {\n  about \"open\n}\nvoice W {\n  about @x\n}\n")
  assert.deepEqual(p.diagnostics.map((d) => d.code), ["LK0004", "LK0005", "LK0002", "LK0001"])
  assert.match(p.diagnostics[1].text, /Use `<=` or `>=` here/)
})

test("a missing closing brace is reported and the rest of the file still parses", () => {
  const p = parse(tweet, "voice A {\n  about \"x\"\nvoice B {\n  about \"y\"\n}\n")
  assert.ok(p.diagnostics.some((d) => d.code === "LK0006" && d.line === 1))
})

test("headers: from, inline strings on a reference and on a string, positional statements, keyword defaults", () => {
  const p = parse(tweet, "thought J \"joke\"\nthread L \"we shipped\" {\n  posts 4\n}\ntweet T from J {\n  max 100\n}\nthought K {\n  \"positional text\"\n}\n")
  assert.deepEqual(p.diagnostics, [])
  const [j, l, t, k] = p.declarations
  assert.equal(j.fields.text.value, "joke")
  assert.equal(l.fields.thought.state, "inline")
  assert.equal(l.fields.format.value, "thread")
  assert.deepEqual(t.fields.thought, { state: "ref", names: ["J"], spans: [t.header.from] })
  assert.equal(t.fields.max.value, 100)
  assert.equal(t.fields.voice.state, "const")
  assert.equal(k.fields.text.value, "positional text")
})

test("host imports of other language files and host names", () => {
  const p = parse(tweet, "import { Will, Other as O } from \"./voices.tweet.vibe\"\nimport * as rt from \"../src/index.vibe\"\nexport effect function main() {}\n")
  assert.deepEqual(p.imports, [{
    specifier: "./voices.tweet.vibe", names: ["Will", "Other"],
    bindings: [{ imported: "Will", local: "Will" }, { imported: "Other", local: "O" }]
  }])
  assert.deepEqual(p.hostNames, ["Will", "O", "rt", "main"])
})

test("parse never throws on arbitrary text", () => {
  for (const text of ["", "voice", "voice A", "voice A {", "tweet T from", "rubric R { slop <= }", "}}}", "voice A { about \"\\", "thought T \"x", "\u0000voice A {}"]) parse(tweet, text)
})

test("recovery: an unclosed body takes its indented lines, so one defect gives one diagnostic and the next form parses", () => {
  const p = parse(tweet, "voice Open {\n  about \"never closed\"\n\nthought T \"x\"\n")
  assert.deepEqual(p.diagnostics.map(at), ["LK0006 1:12"])
  assert.deepEqual(p.declarations.map((d) => `${d.name} ${d.start}-${d.end}`), ["Open 0-36", "T 37-50"])
  assert.equal(p.declarations[0].fields.about.value, "never closed")
  assert.deepEqual(p.host, [{ start: 36, end: 37 }, { start: 50, end: 51 }])
})

test("an unterminated `/*` that hides a body's `}` is LK0003 at the comment, not LK0006 (design 8.4)", () => {
  assert.deepEqual(parse(tweet, "voice Will {\n  about \"x\" /* says little\n}\n").diagnostics.map(at), ["LK0003 2:13"])
  assert.deepEqual(parse(tweet, "voice Will {\n  /* says\n  about \"x\"\n}\n").diagnostics.map(at), ["LK0003 2:3"])
  // The body is unclosed for its own reason: the comment after it does not change that.
  assert.deepEqual(parse(tweet, "voice Will {\n  about \"x\"\n/* trailing").diagnostics.map(at), ["LK0006 1:12"])
  assert.deepEqual(parse(tweet, "voice Will {\n  about \"x\" /* closed */\n}\n").diagnostics.map(at), [])
})

test("recovery: an unreadable header skips the body below it without asking for its fields", () => {
  const p = parse(tweet, "voice Will x {\n  about \"x\"\n}\nthought T \"x\"\n")
  assert.deepEqual(p.diagnostics.map(at), ["LK0001 1:12"])
  assert.deepEqual(p.declarations.map((d) => `${d.name} ${d.end}`), ["Will 28", "T 42"])
})
