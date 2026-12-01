import assert from "node:assert/strict"
import { test } from "node:test"
import { createRequire } from "node:module"
import { emitFailure, equivalentJsFailure, hasHumanOnlyForm, rejectionFailure, runtimeFailure, tokenFailure } from "./machine-mode-checks.mjs"

const ts = createRequire(import.meta.url)("../../../tools/node_modules/typescript")

test("an accepted compile is a failed rejection, as is a failure without EK3014", () => {
  assert.match(rejectionFailure({ status: 0, stdout: "", stderr: "" }), /accepted/)
  assert.match(rejectionFailure({ status: 2, stdout: "error TS2304", stderr: "" }), /without EK3014/)
  assert.equal(rejectionFailure({ status: 2, stdout: "main.vibe(1,1): error EK3014: ...", stderr: "" }), null)
})

test("emit comparison is exact, including whitespace inside string literals", () => {
  assert.equal(emitFailure('const s = "a b";\n', 'const s = "a b";\n'), null)
  assert.match(emitFailure('const s = "a  b";\n', 'const s = "a b";\n'), /differs at byte 13/)
  assert.match(emitFailure("a . b", "a.b"), /differs/)
  assert.match(emitFailure("x\n", ""), /differs at byte 0/)
})

test("a runtime result is compared with the fixture, not with another run", () => {
  const expected = { found: "Ada", fallback: "Guest" }
  assert.equal(runtimeFailure({ status: 0, stdout: '{"fallback":"Guest","found":"Ada"}\n' }, expected), null)
  assert.match(runtimeFailure({ status: 0, stdout: '{"found":"Ada","fallback":"Wrong"}\n' }, expected), /expected/)
  assert.match(runtimeFailure({ status: 0, stdout: "" }, expected), /no JSON/)
  assert.match(runtimeFailure({ status: 1, stdout: "", stderr: "boom" }, expected), /exited 1/)
})

test("mode-specific forms are read from the human tokens, never from literal text or converter output", () => {
  assert.equal(hasHumanOnlyForm(ts, "effect function f() {}"), true)
  assert.equal(hasHumanOnlyForm(ts, "export effect function* f(): string!NotFound { yield 1 }"), true)
  assert.equal(hasHumanOnlyForm(ts, "export effect function run() {\n  const a = try load()\n  return a\n}"), true)
  assert.equal(hasHumanOnlyForm(ts, "const f = effect () => { uninterruptible { g() } }"), true)
  assert.equal(hasHumanOnlyForm(ts, "const f = effect () => { interruptible { g() } }"), true)
  // A string that happens to spell a machine word is not a machine form.
  assert.equal(hasHumanOnlyForm(ts, 'const label = "ef"'), false)
  assert.equal(hasHumanOnlyForm(ts, 'const label = "effect function f() {}"'), false)
  assert.equal(hasHumanOnlyForm(ts, "const label = `effect function ${name} uninterruptible {`"), false)
  assert.equal(hasHumanOnlyForm(ts, "// effect function f() {}\n/* uninterruptible { } */\nconst a = 1"), false)
  assert.equal(hasHumanOnlyForm(ts, "const effect = 1; const uninterruptible = 2; f(effect, uninterruptible)"), false)
  assert.equal(hasHumanOnlyForm(ts, "const g = effect () => 1\nconst h = effect { 1 }"), false)
})

test("token comparison ignores layout between tokens and nothing inside a literal", () => {
  assert.equal(tokenFailure(ts, "function f() {\n    return 1;\n}\n", "function f() { return 1; }\n"), null)
  assert.match(tokenFailure(ts, 'const s = "a  b";', 'const s = "a b";'), /differs/)
  assert.match(tokenFailure(ts, "const s = `a  ${x}  b`;", "const s = `a ${x} b`;"), /differs/)
  assert.match(tokenFailure(ts, "const r = /a  b/;", "const r = /a b/;"), /differs/)
  assert.match(tokenFailure(ts, "f(1);", "f(1); g();"), /differs/)
})

test("JS equivalence sets aside layout and trailing commas, and nothing else", () => {
  assert.equal(equivalentJsFailure(ts, "f({\n    a: 1,\n});\n", "f({ a: 1 });\n"), null)
  assert.equal(equivalentJsFailure(ts, "const x = [1, 2,];", "const x = [1, 2];"), null)
  assert.match(equivalentJsFailure(ts, "f({ a: 1, b: 2 });", "f({ a: 1 });"), /differs/)
  assert.match(equivalentJsFailure(ts, "f(a, b);", "f(a);"), /differs/)
  assert.match(equivalentJsFailure(ts, 'const s = "a,}";', 'const s = "a}";'), /differs/)
  assert.match(equivalentJsFailure(ts, "const x = [1, , 2];", "const x = [1, 2];"), /differs/)
  assert.match(equivalentJsFailure(ts, "const x = [1, ,];", "const x = [1];"), /differs/)
})

test("JS equivalence compares parsed structure: a line break that ends a statement is a different program", () => {
  // Same tokens, but the second `return` returns undefined and `1` is a statement of its own.
  assert.match(equivalentJsFailure(ts, "function f(){return 1}", "function f(){return\n1}"), /differs/)
  assert.match(equivalentJsFailure(ts, "function f(){throw e}", "function f(){throw\ne}"), /differs/)
  assert.match(equivalentJsFailure(ts, "a = b\n++c", "a = b++\nc"), /differs/)
  assert.match(equivalentJsFailure(ts, "for(;;){ break out }", "for(;;){ break\nout }"), /differs/)
  assert.match(equivalentJsFailure(ts, "const g = async x => x", "const g = async\nx => x"), /differs/)
  // A line break where no statement can end is layout.
  assert.equal(equivalentJsFailure(ts, "function f(){return 1}", "function f(){\n  return 1\n}"), null)
  assert.equal(equivalentJsFailure(ts, "const y = a + b;", "const y = a\n  + b;"), null)
})

test("JS equivalence keeps an elision: [,] has one element and [] has none", () => {
  assert.match(equivalentJsFailure(ts, "const x = [,];", "const x = [];"), /differs/)
  assert.match(equivalentJsFailure(ts, "const x = [,,];", "const x = [,];"), /differs/)
  assert.match(equivalentJsFailure(ts, "const [, a] = b;", "const [a] = b;"), /differs/)
  assert.equal(equivalentJsFailure(ts, "const x = [1,\n];", "const x = [1];"), null)
  assert.equal(equivalentJsFailure(ts, "f(a,\n);", "f(a);"), null)
})
