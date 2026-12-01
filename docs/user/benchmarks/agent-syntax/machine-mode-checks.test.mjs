import assert from "node:assert/strict"
import { test } from "node:test"
import { createRequire } from "node:module"
import { emitFailure, hasMachineForm, rejectionFailure, runtimeFailure, tokenFailure } from "./machine-mode-checks.mjs"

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

test("machine forms are detected only when conversion changed the source", () => {
  assert.equal(hasMachineForm("effect function f() {}", "ef f(){}"), true)
  assert.equal(hasMachineForm("const ef = 1", "const ef = 1"), false)
  assert.equal(hasMachineForm("const a = 1", "const a=1"), false)
})

test("token comparison ignores layout between tokens and nothing inside a literal", () => {
  assert.equal(tokenFailure(ts, "function f() {\n    return 1;\n}\n", "function f() { return 1; }\n"), null)
  assert.match(tokenFailure(ts, 'const s = "a  b";', 'const s = "a b";'), /differs/)
  assert.match(tokenFailure(ts, "const s = `a  ${x}  b`;", "const s = `a ${x} b`;"), /differs/)
  assert.match(tokenFailure(ts, "const r = /a  b/;", "const r = /a b/;"), /differs/)
  assert.match(tokenFailure(ts, "f(1);", "f(1); g();"), /differs/)
})
