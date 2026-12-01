// Fuzz test of the one scanner (design 6.1): programs built from tagged atoms, so the class of every character is
// known by construction, checked against runs/matchClose and against the compiler's own parser (`--estree`).
// LANG_KIT_SCAN_FUZZ_OUT=<file> writes the run summary (seed, runs, oracle counts, disagreements) for the proof.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { writeFileSync } from "node:fs"
import { test } from "node:test"
import fc from "fast-check"
import { findBinary } from "vibelang/binary"
import { matchClose, quote, runs, skipNonCode, findTopLevel, openDepth, splitTopLevel, splitTrailingComment } from "../src/scan.mjs"

const SEED = 20261201
const RUNS = Number(process.env.LANG_KIT_SCAN_FUZZ_RUNS ?? 240)

const P = (text, kind) => ({ text, kind })
const stringAtom = fc.tuple(fc.constantFrom("\"", "'"), fc.array(fc.constantFrom("a", "}", "{", "//", "/*", "*/", "${", "\\\"", "\\'", "\\n", " ", "`", "x", "\\\\"), { maxLength: 6 }))
  .map(([q, parts]) => [P(`${q}${parts.join("")}${q}`, "string")])
const regexAtom = fc.tuple(fc.array(fc.constantFrom("a", "[/]", "\\/", "}", "{", "x+", "[}{]", "\"", "'", "`", "b?"), { minLength: 1, maxLength: 4 }), fc.constantFrom("", "g", "gi", "u"))
  .map(([parts, flags]) => [P(`/${parts.join("")}/${flags}`, "regex")])
const lineComment = fc.array(fc.constantFrom("note", " ", "}", "{", "\"", "'", "`", "/*", "${"), { maxLength: 5 }).map((p) => [P(`// ${p.join("")}`, "comment")])
const blockComment = fc.array(fc.constantFrom("c", " ", "}", "{", "\"", "'", "`", "//", "\n"), { maxLength: 5 }).map((p) => [P(`/* ${p.join("")} */`, "comment")])
const templateAtom = fc.letrec((tie) => ({
  tpl: fc.tuple(fc.array(fc.constantFrom("t", " ", "}", "{", "\\`", "'", "\"", "//"), { maxLength: 3 }), fc.array(tie("hole"), { maxLength: 2 }))
    .map(([text, holes]) => {
      const out = [P(`\`${text.join("")}`, "template")]
      for (const hole of holes) out.push(P("${", "template"), ...hole, P(`}${text.join("")}`, "template"))
      out.push(P("`", "template"))
      return out
    }),
  hole: fc.oneof(
    { depthSize: "small" },
    fc.constantFrom("x", " y ", "1 + 2", "a < b").map((t) => [P(t, "code")]),
    stringAtom.map((s) => [P(" ", "code"), ...s, P(" ", "code")]),
    stringAtom.map((s) => [P("{ k: ", "code"), ...s, P(" }", "code")]),
    tie("tpl"),
  ),
})).tpl

let n = 0
const name = () => `v${++n}`
const code = (t) => P(t, "code")
const statement = fc.oneof(
  stringAtom.map((s) => [code(`const ${name()} = `), ...s, code(";\n")]),
  templateAtom.map((t) => [code(`const ${name()} = `), ...t, code(";\n")]),
  regexAtom.map((r) => [code(`const ${name()} = `), ...r, code(";\n")]),
  fc.constant(0).map(() => [code(`const ${name()} = a / b / c;\n`)]),
  fc.constant(0).map(() => [code(`const ${name()} = a\n  / b + (c\n  / d);\n`)]),
  fc.tuple(lineComment, stringAtom).map(([c, s]) => [code(`const ${name()} = a `), ...c, code("\n  / b + "), ...s, code(";\n")]),
  fc.tuple(blockComment, regexAtom).map(([c, r]) => [code(`function ${name()}() { return `), ...c, code(" "), ...r, code(" }\n")]),
  fc.tuple(blockComment, stringAtom).map(([c, s]) => [code(`const ${name()} = a `), ...c, code(" / b + "), ...s, code(";\n")]),
  lineComment.map((c) => [...c, code("\n")]),
  blockComment.map((c) => [...c, code(` const ${name()} = 1;\n`)]),
  fc.tuple(regexAtom, stringAtom).map(([r, s]) => [code("f("), ...r, code(", "), ...s, code(");\n")]),
  fc.tuple(regexAtom, regexAtom).map(([r, s]) => [code(`const ${name()} = x ? `), ...r, code(" : "), ...s, code(";\n")]),
  regexAtom.map((r) => [code(`const ${name()} = typeof `), ...r, code(";\n")]),
  regexAtom.map((r) => [code(`const ${name()} = [1, `), ...r, code("];\n")]),
  regexAtom.map((r) => [code(`const ${name()} = !`), ...r, code(".test(s);\n")]),
  regexAtom.map((r) => [...r, code(".test(s);\n")]),
  regexAtom.map((r) => [code(`function ${name()}() { return `), ...r, code(" }\n")]),
  stringAtom.map((s) => [code("if (a < b && c > d) { g("), ...s, code(") }\n")]),
  fc.constant(0).map(() => [code(`const ${name()} = 0x1f + 12n + 1.5 + 1_000 >> 2 <= 3;\n`)]),
  stringAtom.map((s) => [code(`const ${name()} = (x) => ({ k: `), ...s, code(" });\n")]),
  fc.tuple(stringAtom, blockComment).map(([s, c]) => [code(`const ${name()} = [ ( { a: [1, (2)], b: `), ...s, code(", "), ...c, code(" } ) ];\n")]),
)
const program = fc.array(statement, { minLength: 1, maxLength: 8 }).map((stmts) => {
  const pieces = stmts.flat()
  return { text: pieces.map((p) => p.text).join(""), pieces }
})

function expectedRuns(pieces) {
  const out = []
  let at = 0
  for (const p of pieces) {
    if (!p.text) continue
    const last = out[out.length - 1]
    if (last && last.kind === p.kind) last.end += p.text.length
    else out.push({ start: at, end: at + p.text.length, kind: p.kind })
    at += p.text.length
  }
  return out
}

const summary = { seed: SEED, runs: 0, oracle: { programs: 0, parsed: 0, rejected: 0, nodes: 0 }, disagreements: [] }
const binary = findBinary()
function oracle(text) {
  const r = spawnSync(binary, ["--estree", "fuzz.vibe"], { input: text, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
  summary.oracle.programs++
  const json = JSON.parse(r.stdout)
  if (!json.ast) return (summary.oracle.rejected++, undefined)
  summary.oracle.parsed++
  return json.ast
}

function checkAgainstOracle(text, ast) {
  const rs = runs(text)
  const overlapping = (s, e) => rs.filter((r) => r.start < e && r.end > s)
  const templates = []
  const nonCode = [], codeOnly = [], holes = []
  const visit = (node) => {
    if (!node || typeof node !== "object") return
    if (Array.isArray(node)) return node.forEach(visit)
    if (node.type === "Literal" && (typeof node.value === "string" || node.regex)) nonCode.push(node)
    if (node.type === "TemplateElement") nonCode.push(node)
    if (node.type === "Identifier") codeOnly.push(node)
    if (node.type === "TemplateLiteral") (templates.push(node.range), holes.push(...node.expressions))
    for (const [k, v] of Object.entries(node)) if (k !== "tokens" && k !== "comments") visit(v)
  }
  visit(ast)
  for (const c of ast.comments ?? []) nonCode.push(c)
  summary.oracle.nodes += nonCode.length + codeOnly.length + holes.length
  for (const node of nonCode) for (const r of overlapping(...node.range)) if (r.kind === "code") summary.disagreements.push({ text, node: node.type, range: node.range, run: r })
  for (const node of codeOnly) for (const r of overlapping(...node.range)) if (r.kind !== "code") summary.disagreements.push({ text, node: "Identifier", range: node.range, run: r })
  const kindAt = []
  for (const r of rs) for (let i = r.start; i < r.end; i++) kindAt[i] = r.kind
  for (const e of holes) for (let i = e.range[0]; i < e.range[1]; i++) {
    if (kindAt[i] === "template" && !templates.some(([s, t]) => s >= e.range[0] && t <= e.range[1] && i >= s && i < t)) {
      summary.disagreements.push({ text, node: "hole", range: e.range, at: i })
      break
    }
  }
}

test("runs equals the constructed classification, and the compiler's parser agrees (oracle)", () => {
  fc.assert(fc.property(program, ({ text, pieces }) => {
    summary.runs++
    assert.deepEqual(runs(text), expectedRuns(pieces))
    const ast = oracle(text)
    if (ast) checkAgainstOracle(text, ast)
  }), { seed: SEED, numRuns: RUNS })
  assert.deepEqual(summary.disagreements, [])
  assert.ok(summary.oracle.parsed >= 200, `the oracle parsed ${summary.oracle.parsed} programs; at least 200 are required`)
  if (process.env.LANG_KIT_SCAN_FUZZ_OUT) writeFileSync(process.env.LANG_KIT_SCAN_FUZZ_OUT, JSON.stringify(summary, null, 2) + "\n")
})

test("matchClose finds the generator's closer for every nested group, and -1 when unclosed", () => {
  const group = fc.letrec((tie) => ({
    node: fc.oneof({ depthSize: "small" },
      fc.constantFrom("a", " ", "1", `"}"`, `'('`, "/* ] */", "`${ [1] }`", "x, y", "a < b", "// )\n"),
      fc.tuple(fc.constantFrom(["{", "}"], ["(", ")"], ["[", "]"]), fc.array(tie("node"), { maxLength: 4 })).map(([[o, c], inner]) => `${o}${inner.join("")}${c}`)),
  })).node
  fc.assert(fc.property(fc.array(group, { maxLength: 5 }), (inner) => {
    const text = `{${inner.join("")}}`
    assert.equal(matchClose(`${text} tail`, 0), text.length - 1)
    assert.equal(matchClose(`(${text}`, 0), -1)
  }), { seed: SEED, numRuns: 300 })
})

test("quote reads back for every string, including lone surrogates and control characters", () => {
  fc.assert(fc.property(fc.string({ unit: "binary", maxLength: 40 }), (s) => {
    assert.equal(JSON.parse(quote(s)), s)
    assert.equal(quote(s), JSON.stringify(s))
  }), { seed: SEED, numRuns: 500 })
})

test("every scanner function is total on arbitrary text", () => {
  fc.assert(fc.property(fc.string({ unit: "binary", maxLength: 60 }), fc.nat(70), fc.constantFrom("vibe", "c", "python"), (text, index, dialect) => {
    const skip = skipNonCode(text, index, dialect)
    assert.ok(skip === -1 || (skip > index && skip <= text.length))
    const close = matchClose(text, index, dialect)
    assert.ok(close === -1 || (close >= index && close < text.length))
    const r = runs(text, dialect)
    assert.equal(r.reduce((n, x) => n + x.end - x.start, 0), text.length)
    assert.equal(typeof openDepth(text, dialect), "number")
    assert.equal(splitTopLevel(text, ",", dialect).join(","), text)
    const at = findTopLevel(text, index, (s, i) => s[i] === ";")
    assert.ok(at === -1 || (at >= index && at < text.length))
    assert.equal(splitTrailingComment(text.replace(/\n/g, " ")).join(""), text.replace(/\n/g, " "))
  }), { seed: SEED, numRuns: 1000 })
})
