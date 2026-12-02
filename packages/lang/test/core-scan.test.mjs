// The one masking scanner (design 6.1): unit cases, including the five bugs every earlier superset had.
import assert from "node:assert/strict"
import { test } from "node:test"
import { countNewlines, findTopLevel, lineAt, matchClose, openDepth, quote, runs, skipNonCode, splitTopLevel, splitTrailingComment } from "../src/scan.mjs"

const kinds = (text) => runs(text).map((r) => `${r.kind}:${text.slice(r.start, r.end)}`)

test("skipNonCode skips strings, comments and templates and tells a regex from a division", () => {
  assert.equal(skipNonCode(`"a}b" x`, 0), 5)
  assert.equal(skipNonCode(`'it\\'s' x`, 0), 7)
  assert.equal(skipNonCode("// to the end\nnext", 0), 13)
  assert.equal(skipNonCode("/* a } b */ x", 0), 11)
  assert.equal(skipNonCode("`a ${ { b: `}` } } c` x", 0), 21)
  assert.equal(skipNonCode("x = /}[/]}/g; y", 4), 12)
  assert.equal(skipNonCode("a / b / c", 2), -1)
  assert.equal(skipNonCode("return /x/", 7), 10)
  assert.equal(skipNonCode("x", 0), -1)
  assert.equal(skipNonCode("", 0), -1)
})

test("unterminated strings, comments and templates stop at the end or at the newline", () => {
  assert.equal(skipNonCode(`"never closed`, 0), 13)
  assert.equal(skipNonCode("/* never closed", 0), 15)
  assert.equal(skipNonCode("`never closed", 0), 13)
  assert.equal(skipNonCode(`"line\nnext"`, 0), 5)
})

test("historical bug 1: comments and strings are masked, so braces in them do not count", () => {
  const text = `{ a: "}", /* } */ b: '}' // }\n}`
  assert.equal(matchClose(text, 0), text.length - 1)
  assert.equal(openDepth(`f("(")`), 0)
})

test("historical bug 2: template ${ } holes are code and nest", () => {
  assert.deepEqual(kinds("`a ${b} c`"), ["template:`a ${", "code:b", "template:} c`"])
  assert.deepEqual(kinds("`x ${ `y ${z}` } w`"), ["template:`x ${", "code: ", "template:`y ${", "code:z", "template:}`", "code: ", "template:} w`"])
  const text = "{ `${ { k: \"}\" } }` }"
  assert.equal(matchClose(text, 0), text.length - 1)
})

test("historical bug 3: < and > are never brackets", () => {
  assert.equal(openDepth("if (a < b && c > d) { x }"), 0)
  assert.equal(matchClose("{ a < b }", 0), 8)
  assert.deepEqual(splitTopLevel("a: Map<string, bigint>, b = f(1, 2), c", ",").map((p) => p.trim()), ["a: Map<string", "bigint>", "b = f(1, 2)", "c"])
})

test("historical bug 4: regular expression literals are masked, classes may hold /", () => {
  assert.deepEqual(kinds("const r = /[/}]+/g; x"), ["code:const r = ", "regex:/[/}]+/g", "code:; x"])
  assert.equal(matchClose("{ /}/.test(s) }", 0), 14)
  assert.deepEqual(kinds("a = b / c / d"), ["code:a = b / c / d"])
})

test("historical bug 5: quote escapes newline, carriage return and tab like JSON", () => {
  for (const text of ["plain", `with "quotes"`, "back\\slash", "new\nline\ttab\r", "\u0000\u001f", "\ud800"]) {
    assert.equal(quote(text), JSON.stringify(text))
    assert.equal(JSON.parse(quote(text)), text)
  }
})

test("matchClose returns -1 when nothing closes the bracket or brackets mismatch", () => {
  assert.equal(matchClose("{ a: (1 ", 0), -1)
  assert.equal(matchClose("{ ) }", 0), -1)
  assert.equal(matchClose("{(})", 0), -1)
  assert.equal(matchClose("abc", 0), -1)
})

test("helpers: findTopLevel, splitTrailingComment, lineAt, countNewlines", () => {
  const text = `f(a = 1) + "=" /* = */ = 2`
  assert.equal(findTopLevel(text, 0, (s, i) => s[i] === "="), text.lastIndexOf("="))
  assert.equal(findTopLevel("a) =", 0, (s, i) => s[i] === "="), -1)
  assert.deepEqual(splitTrailingComment(`const u = "http://x" // note`), [`const u = "http://x" `, "// note"])
  assert.deepEqual(splitTrailingComment("no comment"), ["no comment", ""])
  assert.equal(lineAt("a\nb\nc", 0), 1)
  assert.equal(lineAt("a\nb\nc", 4), 3)
  assert.equal(lineAt("a\nb\nc", 999), 3)
  assert.equal(countNewlines("a\nb\nc"), 2)
})

test("runs cover the text exactly once, in order", () => {
  const text = "a // c\n`t ${ \"s\" } u` /r/g + 'q' /* b */"
  const r = runs(text)
  assert.equal(r[0].start, 0)
  assert.equal(r[r.length - 1].end, text.length)
  for (let i = 1; i < r.length; i++) assert.equal(r[i].start, r[i - 1].end)
})

test("a division after a postfix ++ or -- is not a regex; after `)` only an if, while, for or with condition starts one", () => {
  const program = "let a = 1; function f() { return a++ / 2 }\nconst z = { k: 1 }"
  assert.deepEqual(kinds(program), [`code:${program}`])
  assert.equal(openDepth(program), 0)
  assert.deepEqual(kinds("x = a-- / b / c"), ["code:x = a-- / b / c"])
  assert.deepEqual(kinds("f(x) / 2 / 3"), ["code:f(x) / 2 / 3"])
  assert.deepEqual(kinds(`if (true) /re{/.test("a")`), ["code:if (true) ", "regex:/re{/", "code:.test(", `string:"a"`, "code:)"])
  assert.deepEqual(kinds("while (x) /a/g.test(y)"), ["code:while (x) ", "regex:/a/g", "code:.test(y)"])
  assert.equal(openDepth(`if (true) /re{/.test("a")`), 0)
})

test("a `/` that starts a line continues the expression above it, as in JavaScript (across `//` and `/* */` comments)", () => {
  assert.deepEqual(kinds("const a = 4\nconst x = a\n  / 2 + \"{\""), ["code:const a = 4\nconst x = a\n  / 2 + ", "string:\"{\""])
  assert.equal(openDepth("function f(a, b) {\n  return a\n    / 2 + g(\"a/b\", (\n    1))\n}"), 0)
  assert.deepEqual(kinds("x = a // c\n/ 2"), ["code:x = a ", "comment:// c", "code:\n/ 2"])
  assert.deepEqual(kinds("x = 1; // c\n/re/.test(s)"), ["code:x = 1; ", "comment:// c", "code:\n", "regex:/re/", "code:.test(s)"])
  assert.deepEqual(kinds("x = 1;\n/* c */\n/re/.test(s)"), ["code:x = 1;\n", "comment:/* c */", "code:\n", "regex:/re/", "code:.test(s)"])
})

test("the line above a `/` is read from where its block comment closes (found by the shared generator, scan-gen)", () => {
  // The line ` */ /\// }` read on its own would start a regex at `*/` and a line comment at `//`.
  assert.deepEqual(kinds("function f() { return /* c\n */ /\\// }\n/a/.test(s);\n"), ["code:function f() { return ", "comment:/* c\n */", "code: ", "regex:/\\//", "code: }\n", "regex:/a/", "code:.test(s);\n"])
  assert.deepEqual(kinds("x = /* c\n */ a // (\n/ 2"), ["code:x = ", "comment:/* c\n */", "code: a ", "comment:// (", "code:\n/ 2"])
})

test("a `*/` in a line comment, a string or at the end of a regex is not a block comment's close", () => {
  // Only a line that starts inside an open block comment is read from its first `*/`.
  assert.deepEqual(kinds("total = count // */\n/ 2"), ["code:total = count ", "comment:// */", "code:\n/ 2"])
  assert.deepEqual(kinds("y = a // closes */ here (\n/ 2"), ["code:y = a ", "comment:// closes */ here (", "code:\n/ 2"])
  assert.deepEqual(kinds('x = "*/" // (\n/ 2'), ["code:x = ", 'string:"*/"', "code: ", "comment:// (", "code:\n/ 2"])
  assert.deepEqual(kinds("x = /a*/ // (\n/ 2"), ["code:x = ", "regex:/a*/", "code: ", "comment:// (", "code:\n/ 2"])
  assert.deepEqual(kinds("x = /* a */ b /* c\n */ // (\n/re/.test(s)"), ["code:x = ", "comment:/* a */", "code: b ", "comment:/* c\n */", "code: ", "comment:// (", "code:\n/re/.test(s)"])
})

test("a block comment inside a template hole is a comment, so a regex after it is a regex", () => {
  const t = 'x = `${f(/* c */ /}/)}` + "q"'
  assert.deepEqual(kinds(t), ["code:x = ", "template:`${", "code:f(", "comment:/* c */", "code: ", "regex:/}/", "code:)", "template:}`", "code: + ", 'string:"q"'])
  assert.equal(matchClose(t, 6), 21)
  assert.equal(skipNonCode(t, 4), 23)
  assert.deepEqual(kinds("`${f(/* c */ /a/)}`"), ["template:`${", "code:f(", "comment:/* c */", "code: ", "regex:/a/", "code:)", "template:}`"])
})

test("the scanner stays fast when a `*/` and a line-start `/` repeat on many lines", () => {
  // Each line read on its own is cached next to the whole text; it must never push out a text mid-scan (that
  // restarted the scan from inside itself: 20 such lines took 6 to 8 seconds).
  for (const line of [(i) => `f(/* a */ /r${i}/)\n/ 2\n`, (i) => `x${i} = (/* a */ /r${i}/) + y // */\n/ 2\n`]) {
    for (const n of [20, 2000]) {
      const t = Array.from({ length: n }, (_, i) => line(i)).join(""), start = performance.now()
      assert.equal(runs(t).filter((r) => r.kind === "regex").length, n)
      assert.ok(performance.now() - start < 1000, `${n} lines took ${Math.round(performance.now() - start)} ms`)
    }
  }
})

test("a regex after a block comment is a regex: what precedes the comment decides", () => {
  assert.deepEqual(kinds("function f(s) { return /* c */ /[\"{]/.test(s) }"), ["code:function f(s) { return ", "comment:/* c */", "code: ", "regex:/[\"{]/", "code:.test(s) }"])
  assert.deepEqual(kinds("y = a /* c */ / 2"), ["code:y = a ", "comment:/* c */", "code: / 2"])
  assert.equal(openDepth("function f(s) { return /* c */ /[\"{]/.test(s) }"), 0)
})
