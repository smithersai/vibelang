// Code islands of the Lark grammar (feature 11, design 5.6, D26): the grammar reads code as the kit's scanner and
// parser do, so what a constrained decoder writes is what the kit accepts. The last test samples programs from
// llguidance's token mask and asks the kit about every one; it needs the grammar venv and is skipped, with the
// reason, without it (the committed differential covers the same grammar without Python).
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { compileDefinition, parse } from "vibelang-lang"
import { ethFixture, tweetFixture } from "vibelang-lang-cli/testing"
import { kitVerdict, larkGrammar } from "vibelang-lang-grammar"
import { readDefinition } from "../../lang-dsl/src/node.mjs"

const E = compileDefinition(readDefinition(join(ethFixture(), "language.lang")))
const T = compileDefinition(readDefinition(join(tweetFixture(), "language.lang")))
const LARK = JSON.parse(readFileSync(new URL("../src/lark.json", import.meta.url), "utf8"))
const verdict = (source) => kitVerdict(E, source)
const rule = (text, name) => text.split("\n").find((l) => l.startsWith(`${name}: `)) ?? ""

test("a form whose body the parser requires has a required body in the grammar (LK0007)", () => {
  const { text } = larkGrammar(E)
  for (const form of ["object", "action", "query"]) assert.doesNotMatch(rule(text, form), /\)\?$|"\}"\)\?/, `${form}: the body is not optional`)
  assert.match(rule(text, "contract"), /\)\?/, "contract declares `body: \"optional\"`")
  assert.match(verdict("query Q\n").reasons.join(" "), /LK0007/)
})

test("a block body is statements: `require` takes its own pattern, and a top statement starts as the parser allows", () => {
  const { text } = larkGrammar(E)
  const st = text.split("\n").filter((l) => /^_st_(action|query)_0: /.test(l))
  assert.equal(st.length, 2)
  for (const l of st) assert.match(l, /^_st_\w+: "require" _IBT _i\d+_id "else" _WS\? STRING$/)
  assert.doesNotMatch(text, /_isl\b|_ISL\b/, "no opaque balanced-text terminal is left")
})

test("a foreign body is read in the dialect its header names, and as VibeLang when the header leaves it at its default", () => {
  const contract = rule(larkGrammar(E).text, "contract")
  assert.match(contract, /_WS "vyper" \(_WS\? "\{" _fpython\? "\}"\)\?/)
  assert.match(contract, /_WS "solidity" \(_WS\? "\{" _fc\? "\}"\)\?/)
  assert.match(contract, /^contract: \("export" _WS\)\? \("contract" \| "abi"\) _WS NAME \(\(_WS\? "\{" _i\d+_x\? "\}"\)\?/)
})

test("kitVerdict keeps code to the grammar's islands, and the manifest says what that leaves out", () => {
  const out = (s) => assert.match(verdict(s).reasons.join(" "), /outside the grammar's islands/, JSON.stringify(s))
  const ok = (s) => assert.deepEqual(verdict(s), { accept: true, reasons: [] }, JSON.stringify(s))
  out('query Q {\n  const s = "abc\n}\n')
  out("query Q {\n  const r = /abc\n}\n")
  out("query Q {\n  return (a) / 2\n}\n")
  out("query Q {\n  return a++ / 2\n}\n")
  out("query Q {\n  return /a*/ / 2\n}\n")
  out("query Q {\n  return /x/in\n}\n")
  out("query Q {\n  return x /* a /* b */ / 2\n}\n")
  out('contract C vyper {\n  x = ""\n}\n')
  ok("query Q {\n  return /}/.test(a / b)\n}\n")
  ok("query Q {\n  return x\u0000 / 2\n}\n")
  ok("query Q {\n  return `${a}${ { b: 1 }.b }$`\n}\n")
  ok('contract C vyper {\n  x: uint256 # }\n  y = """}"""\n}\n')
  const { manifest } = larkGrammar(E)
  assert.deepEqual(manifest.restricted.map((r) => `${r.form ?? "-"} ${r.kind}`), ["- name", "contract code", "object code", "action code", "query code"])
  assert.match(manifest.restricted[0].detail, /abi, action, contract, export, from, object, on, query/)
  assert.deepEqual(larkGrammar(T).manifest.restricted.map((r) => r.kind), ["name"])
})

test("kitVerdict refuses a block statement that starts with a dividing slash, and a slash right after a regex, as the grammar does", () => {
  const out = (s) => assert.match(verdict(s).reasons.join(" "), /outside the grammar's islands/, JSON.stringify(s))
  const ok = (s) => assert.deepEqual(verdict(s), { accept: true, reasons: [] }, JSON.stringify(s))
  // The scanner reads each of these slashes as dividing; the grammar starts a statement at the line break.
  for (const s of ["query Q {\n  return a\n  / 2\n}\n", "query Q {\n  const r = a\n  /x/.test(b)\n}\n", "query Q {\n  return a\n  /2/g\n}\n",
    "query Q {\n  return a // c\n  / 2\n}\n", "query Q {\n  return a /* c */\n  / 2\n}\n", "query Q {\n  return a\n  /=2\n}\n",
    "action A on H () {\n  x = a\n  /b\n}\n", "query Q {\n  return {a: b\n  / 2}\n}\n", "query Q {\n  return a\n  // c\n  / 2\n}\n",
    "query Q {\n  f(() => {\n a\n / 2 })\n}\n", 'query Q {\n  require x else "m"\n  / 2\n}\n', "query Q {\n  x = `${ {\n a\n / 2} }`\n}\n",
    "query Q {\n  x = /x//c\n}\n", "query Q {\n  x = /(//c\n}\n", "query Q {\n  x = /a*//x/\n}\n"]) out(s)
  // Not a statement start: a comment after the line break, brackets, a template hole, a keyword's statement, `;`.
  for (const s of ["query Q {\n  return a\n  /* c */ / 2\n}\n", "query Q {\n  return (a\n  / 2)\n}\n", "query Q {\n  return `${a\n  / 2}`\n}\n",
    'query Q {\n  require f({\n a\n / 2 }) else "m"\n}\n', 'query Q {\n  if (x) {\n    require f({\n a\n / 2 }) else "m"\n  }\n}\n',
    "query Q {\n  return a;\n  /x/.test(b)\n}\n", "query Q {\n  return a /* x\n */ / 2\n}\n", "query Q {\n  x = /x/ // c\n}\n", "query Q {\n  /x//*c*/\n}\n",
    "contract C {\n  x = a\n  / 2\n}\n", "contract C solidity {\n  uint x = (a) / 2;\n}\n", "contract C vyper {\n  x = (a) / 2\n}\n"]) ok(s)
})

test("host text is classified with every declaration blanked, so a foreign body never reads as VibeLang", () => {
  // In the `c` dialect a backtick is plain text; read as VibeLang it would open a template that swallows the rest.
  assert.deepEqual(verdict("abi C abi {\n  x `y\n}\nquery Q {\n}\n"), { accept: true, reasons: [] })
})

test("the island data names the scanner's own regex keywords", () => {
  // vibelang-lang/scan re-exports the scanner of vibelang-lang-syntax, where the keyword set lives.
  const lang = createRequire(createRequire(fileURLToPath(new URL("../package.json", import.meta.url))).resolve("vibelang-lang/scan"))
  const listed = /const WORDS = new Set\(\[([^\]]*)\]\)/.exec(readFileSync(lang.resolve("vibelang-lang-syntax/scan"), "utf8"))
  assert.ok(listed, "the scanner's WORDS set")
  assert.deepEqual([...listed[1].matchAll(/"(\w+)"/g)].map((m) => m[1]).sort(), [...LARK.island.words].sort())
})

const pkg = fileURLToPath(new URL("..", import.meta.url)), python = join(pkg, ".cache/venv/bin/python")
const venvMissing = existsSync(python) ? undefined : "the grammar venv is absent (sh packages/lang-grammar/scripts/grammar-venv.sh)"
const WORDS = ["require ", ' else "m"', "return ", "typeof ", " in ", "/x/", "/a*/", "${", "++", ")", " / ", "x.", "/* c */", "// c\n", "`", "prop ", "link "]
// kitVerdict leaves out what the manifest lists as not enforced (LK0105; LK0104 in forms over the exact limit), so the
// parser's own errors on the accepted programs must be those codes only.
test("every program llguidance finishes under the mask is one kitVerdict accepts, and the parser rejects none except with the manifest's not-enforced LK0104/LK0105", { skip: venvMissing }, () => {
  for (const [L, n] of [[E, 150], [T, 80]]) {
    const r = spawnSync(python, [join(pkg, "test/fixtures/grammar/sample.py")], { input: JSON.stringify({ grammar: larkGrammar(L).text, n, seed: 11, words: WORDS }), encoding: "utf8", maxBuffer: 1 << 28 })
    assert.equal(r.status, 0, r.stderr)
    const { sources } = JSON.parse(r.stdout)
    assert.ok(sources.length >= n / 3, `${L.name}: ${sources.length} finished programs`)
    for (const s of sources) assert.deepEqual(kitVerdict(L, s).reasons, [], `${L.name}: ${JSON.stringify(s)}`)
    for (const s of sources) for (const d of parse(L, s).diagnostics) if (d.category === "error") assert.match(d.code, /^LK010[45]$/, `${L.name}: ${JSON.stringify(s)}`)
    if (L === E) assert.ok(sources.some((s) => /^\s*require .* else "m"/m.test(s)), "the samples include require statements")
  }
})
