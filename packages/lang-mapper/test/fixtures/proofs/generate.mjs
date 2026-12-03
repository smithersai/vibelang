#!/usr/bin/env node
// Regenerates the proofs parity fixtures: every raw-string source of typescript/tsc/internal/vibelangmapper/
// proofs_test.go, the composed sources of its TestProofSyntaxErases, proof_form_diagnostics_test.go's shapes,
// and a few forms the tests leave out. See ../write-goldens.mjs.
import { readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { writeGoldens } from "../write-goldens.mjs"

const here = dirname(fileURLToPath(import.meta.url))
const go = readFileSync(join(resolve(here, "../../../../.."), "typescript/tsc/internal/vibelangmapper/proofs_test.go"), "utf8")
const sources = {}
let n = 0
for (const match of go.matchAll(/source(?::|\s*:=)\s*`([^`]*)`/g)) {
  const vibex = go.slice(Math.max(0, match.index - 200), match.index).includes(".vibex")
  sources[`raw-${String(n++).padStart(2, "0")}${vibex ? ".vibex" : ".vibe"}`] = match[1]
}
// TestProofSyntaxErases
const count = "export function count(xs: readonly boolean[]): number {\n%s  let total = 0\n  for (let i = 0; i < xs.length; i++) {\n%s    if (xs[i]) total++\n  }\n  return total\n}\n"
const countPrefix = "spec function countPrefix(xs: readonly boolean[], end: number): number {\n  proof {\n    assume(0 <= end && end <= xs.length)\n    ensures((r) => 0 <= r && r <= end)\n    decreases(end)\n  }\n  if (end <= 0) return 0\n  return countPrefix(xs, end - 1) + (xs[end - 1] ? 1 : 0)\n}\n"
const clamp = "export function clamp(x: number, lo: number, hi: number): number {\n  if (x < lo) return lo\n  if (x > hi) return hi\n  return x\n}\n"
const clampTheorem = "theorem clampInRange(x: number, lo: number, hi: number) {\n  assume(lo <= hi)\n  const result = clamp(x, lo, hi)\n  assert(lo <= result && result <= hi)\n}\n"
const fill = (format, ...a) => a.reduce((f, s) => f.replace("%s", s), format)
Object.assign(sources, {
  "erase-spec-blocks.vibe": countPrefix + fill(count, "  proof {\n    ensures((r) => r === countPrefix(xs, xs.length))\n  }\n",
    "    proof {\n      invariant(total === countPrefix(xs, i))\n      decreases(xs.length - i)\n    }\n"),
  "erase-theorem.vibe": clamp + clampTheorem,
  "erase-before-bracket.vibe": "export function f(n: number): number {\n  let a = n\n  proof {\n    assert(a === n)\n  }\n  ;[a].forEach((x) => x)\n  return a\n}\n",
  "erase-ends-statement.vibe": "export function f(n: number): number {\n  let a = n\n  proof {\n    assert(a === n)\n  }\n  (globalThis as any).seen = a\n  return a\n}\n",
  "erase-modifiers.vibe": "export spec function exported(n: number): number { return n }\nspec effect function running(n: number) { return n }\nexport theorem exportedThm(n: number) { assert(n === n) }\nexport const one = 1\n",
  "erase-import.vibe": "import { helper } from \"./helper.js\"\nspec function lifted(n: number): number {\n  return helper(n)\n}\nexport function f(n: number): number {\n  proof {\n    ensures((r) => lifted(r) === lifted(r))\n  }\n  return n\n}\n",
  // TestProofNoSupplementalWithoutProofSyntax
  "words-only.vibe": "export function add(a: number, b: number): number {\n  const theorem = a\n  const spec = b\n  const proof = theorem + spec\n  return proof\n}\n",
  // TestProofSupplementalProjectionDetails, the .vibex case
  "view.vibex": "export function double(n: number): number {\n  proof {\n    ensures((r) => r === n + n)\n  }\n  return n + n\n}\ntheorem doubleEven(n: number) {\n  assert(double(n) === n + n)\n}\n",
})
// TestProofFormDiagnostics
for (const [i, prefix] of ["", "spec "].entries()) {
  for (const [j, name] of ["r", "source", "type", "café"].entries()) {
    sources[`form-${i}${j}.vibe`] = prefix + `function f(n: number): number {\n  proof { ensures((${name}) => ${name} >= n) }\n  return n\n}\n`
  }
}
// Forms the tests leave out.
Object.assign(sources, {
  "single-statement.vibe": "export function f(n: number): number {\n  if (n > 0) proof {\n    assert(n > 0)\n  }\n  else proof { assume(n <= 0) }\n  while (n > 9) proof { decreases(n) }\n  return n\n}\n",
  "predicates.vibe": "export function isPos(n: number): n is number {\n  proof { ensures((r) => r === true) }\n  return n > 0\n}\nexport function check(n: number): asserts n {\n  proof { ensures((r) => true) }\n}\nexport function untyped(n: number) {\n  proof { ensures((r) => r === n) }\n  return n\n}\n",
  "export-default.vibe": "export default function (n: number): number {\n  proof { assert(n === n) }\n  return n\n}\nexport { helperName }\nconst helperName = 1\ntheorem t(n: number): void { if (n) { assert(n === n) } else assume(n === 0) }\n",
  "nested-proof-calls.vibe": "theorem nested(xs: readonly number[]) {\n  { assert(xs.length >= 0) }\n  xs.forEach((x) => assert(x === x))\n  assert?.(true)\n  assert<boolean>(true)\n  proof { invariant(true) }\n}\nconst x = theorem as unknown\nconst y = spec\nfunction z() { return proof }\n",
  "unicode.vibe": "// é ünïcode 🎉\ntheorem t(s: string) {\n  assert(s !== \"🎉\")\n}\nexport const v = \"é\"\n",
})
console.log(`proofs fixtures: ${writeGoldens(here, sources)} sources, goldens written`)
