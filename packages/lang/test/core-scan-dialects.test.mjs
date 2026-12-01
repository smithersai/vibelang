// The c and python dialects, checked against eth-lang's own test/unit/scan.test.ts cases (transcribed; its "js",
// "solidity" and "vyper" are the kit's vibe, c and python).
import assert from "node:assert/strict"
import { test } from "node:test"
import { matchClose, openDepth, runs, skipNonCode } from "../src/scan.mjs"

const cases = [
  ["vibe: double-quoted string with a brace", () => skipNonCode(`"a}b" x`, 0, "vibe"), 5],
  ["vibe: escaped quote", () => skipNonCode(`'it\\'s' x`, 0, "vibe"), 7],
  ["vibe: line comment", () => skipNonCode("// to the end\nnext", 0, "vibe"), 13],
  ["vibe: block comment", () => skipNonCode("/* a } b */ x", 0, "vibe"), 11],
  ["vibe: template with nested template", () => skipNonCode("`a ${ { b: `}` } } c` x", 0, "vibe"), 21],
  ["vibe: regex", () => skipNonCode("x = /}[/]}/g; y", 4, "vibe"), 12],
  ["vibe: division", () => skipNonCode("a / b / c", 2, "vibe"), -1],
  ["python: # comment", () => skipNonCode("# a } comment\nx", 0, "python"), 13],
  ["python: docstring", () => skipNonCode(`"""doc } string""" x`, 0, "python"), 18],
  ["c: no templates", () => skipNonCode("`", 0, "c"), -1],
  ["c: plain code", () => skipNonCode("x", 0, "c"), -1],
  ["vibe: unterminated string", () => skipNonCode(`"never closed`, 0, "vibe"), 13],
  ["vibe: unterminated comment", () => skipNonCode("/* never closed", 0, "vibe"), 15],
  ["vibe: unterminated template", () => skipNonCode("`never closed", 0, "vibe"), 13],
  ["python: } in a # comment does not close", () => { const v = "{\n  # }\n  x: uint256\n}"; return matchClose(v, 0, "python") === v.length - 1 }, true],
  ["c: } in a Solidity string does not close", () => { const s = `{ string s = "}"; }`; return matchClose(s, 0, "c") === s.length - 1 }, true],
  ["c: } in a Solidity comment does not close", () => { const s = "{ uint256 public n; // }\n}"; return matchClose(s, 0, "c") === s.length - 1 }, true],
  ["python: # is a comment, // is not", () => openDepth("x = 1 // 2 # (", "python"), 0],
  ["c: a backtick is code", () => runs("a ` b", "c").length, 1],
  ["vibe: nested group with strings and comments", () => { const s = `{ a: "}", b: [1, (2)], /* } */ c: \`\${"}"}\` } tail`; return s.slice(matchClose(s, 0, "vibe") + 1) }, " tail"],
]

for (const [name, run, expected] of cases) test(name, () => assert.equal(run(), expected))
