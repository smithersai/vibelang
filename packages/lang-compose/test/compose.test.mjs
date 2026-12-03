// compileComposition: the packs compose clean, and each of the five invariants of spec 3 fails with its LK07xx code
// at the `.lang` text that breaks it.
import assert from "node:assert/strict"
import { test } from "node:test"
import { parseLang } from "vibelang-lang-dsl"
import { checkComposition, compileComposition, CompositionError } from "../src/index.mjs"
import { PACKS, packPath, parseFile, where } from "./support.mjs"

const docs = (...texts) => texts.map((t, i) => {
  const r = parseLang(t, { file: `${i}.lang` })
  assert.deepEqual(r.diagnostics, [])
  return r.document
})
const check = (...texts) => checkComposition(docs(...texts))
const codes = (r) => r.diagnostics.map((d) => `${d.file ?? ""}:${d.line}:${d.column} ${d.code}`)
const texts = (r) => r.diagnostics.map((d) => d.text)

test("vibelang composes its nine packs clean; effect, then typescript, end the order", () => {
  const vibe = PACKS.filter((p) => !["agent", "jsx"].includes(p)).map((p) => parseFile(packPath(p)))
  vibe.forEach((r) => assert.deepEqual(where(r.diagnostics), []))
  const c = compileComposition(vibe.map((r) => r.document).reverse())
  assert.equal(c.root, "vibelang")
  assert.deepEqual(c.order, ["vibelang", "syntax", "proofs", "durable", "brand", "match", "data", "schema", "service", "effect", "typescript"])
  assert.deepEqual(Object.keys(c.languages), c.order.slice(0, -1))
  assert.deepEqual(c.diagnosticPrefixes, { SX: "syntax", PF: "proofs", DUR: "durable", BR: "brand", MT: "match", DT: "data", SC: "schema", SV: "service", EK: "effect" })
  assert.deepEqual(c.monadLattice.monads, {
    "durable.workflow": { language: "durable", name: "workflow", bind: "try", parents: ["effect.effect"] },
    "effect.effect": { language: "effect", name: "effect", bind: "try", parents: [] },
  })
  assert.deepEqual(c.monadLattice.extends, [{ monad: "durable.workflow", base: "effect.effect" }])
  assert.deepEqual(c.bridge.extends, [{ monad: "durable.workflow", base: "effect.effect", language: "vibelang" }])
  assert.deepEqual(c.files.map((f) => `${f.glob}${f.directive ? ` @${f.directive}` : ""}`), ["*.vibe", "*.vibex", "*.ts @@vibe", "*.tsx @@vibe"])
  assert.equal(new Set(Object.values(c.namespaces)).size, c.order.length - 1)
  assert.ok(c.slots.some((s) => s.slot === "operator" && s.token === "|>" && s.language === "syntax"))
  assert.deepEqual(JSON.parse(JSON.stringify(c)), c)
  // agent and jsx parse and compose too, alone and beside the rest.
  const all = PACKS.map((p) => parseFile(packPath(p)).document)
  assert.deepEqual(checkComposition(all).diagnostics, [])
})

test("the target DAG is sorted, rejects unknown targets and cycles (LK0702)", () => {
  const ok = compileComposition(docs('language eth { target effect }', 'language effect {}', 'language tool { target eth }'))
  assert.deepEqual(ok.order, ["tool", "eth", "effect", "typescript"])
  const r = check('language a {\n  target nope\n}')
  assert.deepEqual(codes(r), ["0.lang:2:3 LK0702"])
  assert.match(texts(r)[0], /`target nope`: no language `nope` is in the composition/)
  const cyc = check("language a { target b }", "language b { target c }", "language c { target a }")
  assert.deepEqual(codes(cyc), ["0.lang:1:14 LK0702"])
  assert.equal(texts(cyc)[0], "`target` forms a cycle: a -> b -> c -> a. Lowering must end in `typescript`.")
  assert.deepEqual(texts(check("language a { target a }")), ["Language `a` targets itself."])
})

test("colliding syntax slots fail (LK0701) until the bridge renames or scopes one", () => {
  const a = 'language durable {\n  form task { syntax "task" name: word }\n}'
  const b = 'language agent {\n  form job { syntax "task" name: word }\n}'
  const r = check(a, b)
  assert.deepEqual(codes(r), ["1.lang:2:8 LK0701"])
  assert.equal(texts(r)[0], "The keyword `task` is claimed by `durable.task` and `agent.job`. Resolve it in a bridge: `rename agent.job -> <keyword>` or `scope agent.job inside <language>.<form>`.")
  const renamed = compileComposition(docs(a, b, "language root { compose durable, agent; bridge { rename agent.job -> agentTask } }"))
  assert.deepEqual(renamed.slots.filter((s) => s.owner === "job"), [{ slot: "declaration", token: "agentTask", language: "agent", owner: "job", renamedFrom: "task" }])
  const scoped = compileComposition(docs(a, b, "language root { bridge { scope agent.job inside durable.task } }"))
  assert.equal(scoped.slots.find((s) => s.owner === "job").context, "durable.task")
  // Units, statement rules and monad colors are slots too; a statement rule with `in` is scoped to its forms.
  assert.deepEqual(codes(check("language a { rewrite unit bigint { ether = 1e18 } }", "language b { rewrite unit number { ether = 1e18 } }")), ["1.lang:1:22 LK0701"])
  assert.deepEqual(codes(check('language a { form f { type F } ; rewrite stmt require c: expr in f -> "x" }', 'language b { rewrite stmt require c: expr -> "y" }')), [])
  assert.deepEqual(codes(check("language a { monad effect { bind try } }", "language b { form effect { type E } }")), ["1.lang:1:19 LK0701"])
  // Unknown bridge references are LK0706.
  const bad = check(a, "language root { bridge {\n  rename durable.nope -> x\n  scope durable.task inside durable.nothing\n} }")
  assert.deepEqual(codes(bad), ["1.lang:2:3 LK0706", "1.lang:3:3 LK0706"])
})

test("monads meet only through an explicit lattice (LK0703)", () => {
  const e = "language effect { monad effect { bind try } }", d = "language durable { monad workflow { bind run } }"
  const r = check(e, d)
  assert.deepEqual(codes(r), ["1.lang:1:26 LK0703"])
  assert.match(texts(r)[0], /^Monads `effect.effect` and `durable.workflow` meet in this composition, but no bridge relates them\./)
  assert.deepEqual(check(e, d, "language v { bridge { durable.workflow extends effect.effect } }").diagnostics, [])
  assert.deepEqual(check(e, d, "language v { bridge { lift effect.effect -> durable.workflow via Workflow.fromEffect } }").diagnostics, [])
  assert.deepEqual(check(e, d, "language v { bridge { disallow effect.effect with durable.workflow } }").diagnostics, [])
  // A shared bind keyword is a collision unless the lattice relates the two monads.
  const shared = "language durable { monad workflow { bind try } }"
  assert.deepEqual(codes(check(e, shared, "language v { bridge { disallow effect.effect with durable.workflow } }")), ["1.lang:1:37 LK0701"])
  assert.deepEqual(check(e, shared, "language v { bridge { durable.workflow extends effect.effect } }").diagnostics, [])
  const bad = check(e, d, "language v { bridge {\n  durable.workflow extends effect.effect\n  effect.effect extends durable.workflow\n  disallow effect.effect with durable.workflow\n  lift effect.nope -> durable.workflow via f\n} }")
  assert.deepEqual(codes(bad), ["2.lang:5:3 LK0703", "2.lang:2:3 LK0703", "2.lang:3:3 LK0703", "2.lang:4:3 LK0703"])
})

test("diagnostic prefixes, codes and helper namespaces are unique (LK0704)", () => {
  assert.deepEqual(codes(check('language a { codes "EK" }', 'language b {\n  codes "EK"\n}')), ["1.lang:2:3 LK0704"])
  assert.deepEqual(texts(check('language a { codes "LK" }')), ['`codes "LK"`: a prefix is 2 to 4 capital letters and not LK or TS.'])
  const r = check('language a { codes "AA"\n monad m { bind b; diagnostics { x AA0001 "x"; y BB0001 "y" } } }', 'language b { codes "BB"\n ontology { object T; rule R on T { code AA0001; require x == 1; message "m" } } }')
  assert.deepEqual(texts(r), ["`BB0001` is not under `a`'s prefix (AA and 4 digits).", "`AA0001` is not under `b`'s prefix (BB and 4 digits).", "The code `AA0001` is used twice (also by `a`)."])
  assert.deepEqual(texts(check("language x-y {}", "language xy {}")), ["The helper namespace `__xy` of `xy` is also `x-y`'s. Set `prelude { namespace <unique> }`."])
  assert.deepEqual(texts(check("language a { prelude { namespace __h } }", "language b { prelude { namespace __h } }")).length, 1)
})

test("the ontology is additive: extensions merge, conflicts fail (LK0705)", () => {
  const base = "language shop { form order { type Order; field total: number } ; ontology { rule Pos on Order { code SH0001; require total > 0; message \"m\" } } ; codes \"SH\" }"
  const c = compileComposition(docs(base, 'language pay {\n  ontology {\n    extend object Order { field paid: boolean }\n    rule Paid on Order { code PY0001; require paid == true; message "p" }\n  }\n  codes "PY"\n}'))
  assert.deepEqual(c.ontology.objects.Order, { language: "shop", extendedBy: ["pay"], fields: { total: { language: "shop", type: "number" }, paid: { language: "pay", type: "boolean" } } })
  assert.deepEqual(c.ontology.rules, { Pos: { language: "shop", on: "Order", code: "SH0001", severity: "error" }, Paid: { language: "pay", on: "Order", code: "PY0001", severity: "error" } })
  const r = check(base, 'language pay {\n  ontology {\n    object Order\n    extend object Order { field total: string }\n    extend object Ghost { field x: int }\n    rule Pos on Order { code PY0001; require x == 1; message "dup" }\n    action ship on Nowhere\n  }\n  codes "PY"\n}')
  assert.deepEqual(codes(r), ["1.lang:3:12 LK0705", "1.lang:4:33 LK0705", "1.lang:5:19 LK0705", "1.lang:6:10 LK0705", "1.lang:7:12 LK0705"])
  assert.deepEqual(texts(r), [
    "Object type `Order` is declared by both `shop` and `pay`. One of them must `extend object Order`.",
    "`Order.total` is `number` in `shop` and `string` in `pay`.",
    "`extend object Ghost`: no language of the composition declares `Ghost`.",
    "Rule `Pos` is declared by both `shop` and `pay`.",
    "Action `ship` is on `Nowhere`, which no language of the composition declares.",
  ])
})

test("file bindings name languages of the composition and have one canonical virtual file (LK0707)", () => {
  const r = check('language a {}\nfile "*.a" { virtual main.ts = a(self); virtual main.ts = a(self) supplemental }\nfile "*.b" { virtual main.ts = b(self) }\nfile "*.c" { virtual x.sol = extract(self, sol) }\nfile "*.b" { virtual main.ts = a(self) }')
  assert.deepEqual(texts(r), [
    '`file "*.a"`: virtual `main.ts` is declared twice.',
    '`file "*.b"`: virtual `main.ts` runs `b`, which is not in the composition.',
    '`file "*.c"` needs exactly one canonical virtual file (`virtual main.ts = <language>(self)`, not supplemental); it has 0.',
    '`file "*.b"` is bound twice.',
  ])
  assert.ok(r.diagnostics.every((d) => d.code === "LK0707"))
  assert.deepEqual(compileComposition(docs("language a {}"), { files: docs('file "*.a" { virtual main.ts = a(self) }')[0].files }).files.length, 1)
})

test("compose lists and duplicate languages are LK0708; compileComposition throws CompositionError", () => {
  assert.deepEqual(codes(check("language a {\n  compose b, c\n}", "language b {}")), ["0.lang:2:3 LK0708"])
  assert.deepEqual(texts(check("language a { compose b }", "language b { compose a }")), ["`compose` forms a cycle: a -> b -> a."])
  assert.deepEqual(texts(check("language a {}", "language a {}")), ["Language `a` is given twice."])
  assert.deepEqual(texts(checkComposition(docs("language a {}"), { root: "zzz" })), ["The root language `zzz` is not in the composition."])
  assert.throws(() => compileComposition(docs("language a { target z }")), (e) => e instanceof CompositionError && e.diagnostics[0].code === "LK0702")
  // Plain definitions (no `.lang` origin) are accepted and placed at 1:1.
  const plain = checkComposition([{ kit: 1, name: "p", target: "q", forms: {} }])
  assert.deepEqual(plain.diagnostics.map((d) => [d.line, d.column, d.code, d.language]), [[1, 1, "LK0702", "p"]])
})

test("codes.json explains every code compileComposition raises", async () => {
  const { default: CODES } = await import("../src/codes.json", { with: { type: "json" } })
  const { readFileSync } = await import("node:fs")
  const raised = [...new Set(readFileSync(new URL("../src/compose.mjs", import.meta.url), "utf8").match(/LK07\d\d/g))].sort()
  assert.deepEqual(Object.keys(CODES).filter((k) => k !== "//").sort(), raised)
  for (const code of raised) assert.ok(CODES[code].title && CODES[code].explain && CODES[code].bad && CODES[code].good, code)
})
