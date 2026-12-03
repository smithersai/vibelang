// Unit tests of the engine: span maps and their composition, splice rendering, collisions, feature flags,
// directives, hygiene, the host parser, the target DAG, routing and the composition adapter.
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { compileComposition, hooksOf, keywordsOf, loadComposition, packsOf } from "vibelang-lang-dag"
import { codecFor } from "vibelang-lang-lower"
import { findKeywords, mask, scanTokens, wordsOf } from "vibelang-lang-lower"
import { CodeEditCollision, CodeHookFailure, render } from "vibelang-lang-lower"
import { Engine } from "vibelang-lang-dag"
import { globMatches, hasDirective, moduleKey } from "vibelang-lang-dag"
import { composeSegments, encodeSegments, FeatureAll, featureMask, virtualToOriginalSpan } from "vibelang-lang-lower"

const here = fileURLToPath(new URL(".", import.meta.url))
const seg = (vs, ve, os, oe, kind = 0, features = FeatureAll) => ({ virtualStart: vs, virtualEnd: ve, originalStart: os, originalEnd: oe, kind, features })

/** In-memory `.lang` definitions: keywords become syntax forms (declaration, prefix) or monad colors (modifier). */
function definition(name, { target, keywords = [], rules = {} } = {}) {
  const syntaxForms = {}, monads = {}
  for (const { word, slot } of keywords) {
    if (slot === "modifier") monads[word] = { bind: `${word}Bind` }
    else syntaxForms[word] = { syntax: [{ lit: word }], ...slot === "prefix" ? { slot: "expression" } : {} }
  }
  const ruleDefs = Object.entries(rules).map(([id, r]) => [id, { on: "T", code: `EK${String(r.code).padStart(4, "0")}`, severity: r.severity, require: true, message: id }])
  return { kit: 1, name, target: target ?? "typescript", syntaxForms, monads, forms: {}, hooks: { lower: "inline" },
    ...ruleDefs.length ? { ontology: { objects: { T: {} }, rules: Object.fromEntries(ruleDefs) } } : {} }
}

/** An engine over in-memory packs: { name: { target?, keywords?, lower?, rules? } }. */
function engine(languages, { root = "lang", pattern = "*.x", rules = {}, virtuals } = {}) {
  // Prefixes are unique in a composition: the first pack declares "EK"; every pack reports under it here.
  const names = Object.keys(languages)
  const defs = names.map((name, i) => ({ ...definition(name, languages[name]), codes: i === 0 ? "EK" : undefined }))
  const files = [{ glob: pattern, virtuals: (virtuals ?? [{ name: "main.ts", language: root }]).map(v => ({ source: { self: true }, ...v })) }]
  const composition = compileComposition([{ kit: 1, name: root, compose: names, forms: {} }, ...defs], { root, files })
  const packs = new Map(names.map(name => [name, { name, language: { name, codes: "EK", keywords: keywordsOf(composition, name) }, hooks: { lower: languages[name].lower } }]))
  return new Engine(composition, packs, rules)
}

/** Every verbatim segment maps equal text. */
function assertVerbatim(projection, source) {
  for (const s of projection.segments) {
    if (s.kind === 0) assert.equal(projection.text.slice(s.virtualStart, s.virtualEnd), source.slice(s.originalStart, s.originalEnd))
  }
}

test("composeSegments chains verbatim, atom and gap segments back to the source", () => {
  // inner: mid "XXabcYY" <- source "abc" at 0 (mid 2..5), mid 0..2 synthesized.
  const inner = [seg(2, 5, 0, 3)]
  // outer: virtual "abc" from mid 2..5 verbatim, then an atom over mid [0, 2) (synthesized there), then an atom over mid [3, 4).
  const outer = [seg(0, 3, 2, 5), seg(3, 6, 0, 2, 1), seg(6, 9, 3, 4, 1)]
  assert.deepEqual(composeSegments(outer, inner), [seg(0, 3, 0, 3), seg(6, 9, 1, 2, 1)])
  assert.deepEqual(composeSegments(outer, undefined), outer)
  // A verbatim outer over two inner pieces splits, and contiguous pieces merge.
  assert.deepEqual(composeSegments([seg(10, 20, 0, 10)], [seg(0, 4, 100, 104), seg(4, 10, 104, 110)]), [seg(10, 20, 100, 110)])
  assert.deepEqual(composeSegments([seg(10, 20, 0, 10)], [seg(0, 4, 100, 104), seg(4, 10, 200, 206)]), [seg(10, 14, 100, 104), seg(14, 20, 200, 206)])
})

test("virtualToOriginalSpan reports fidelity like spanmap.VirtualToOriginalSpan", () => {
  const map = [seg(0, 5, 10, 15), seg(8, 10, 20, 30, 1)]
  assert.deepEqual(virtualToOriginalSpan(map, 1, 3), [11, 13, 0])
  assert.deepEqual(virtualToOriginalSpan(map, 8, 9), [20, 30, 1])
  assert.deepEqual(virtualToOriginalSpan(map, 6, 7), [15, 15, 3])
  assert.deepEqual(virtualToOriginalSpan(map, 2, 9), [12, 30, 2])
})

test("SpanFeatures map onto the stock feature mask and wire tuples", () => {
  assert.equal(featureMask(undefined), FeatureAll)
  assert.equal(featureMask({ verify: false }), FeatureAll)
  assert.equal(featureMask({ navigation: false, completion: false, semantic: false }), 0)
  const noNav = featureMask({ navigation: false })
  assert.equal(noNav & 256, 0, "rename off")
  assert.equal(noNav & 1, 1, "hover on")
  assert.deepEqual(encodeSegments([seg(0, 2, 0, 2), seg(2, 4, 2, 4, 0, noNav)]), [[0, 2, 0, 2, 0], [2, 2, 2, 2, 0, noNav]])
})

test("render splices: untouched text is copied, inserts precede replacements, copies map verbatim", () => {
  const input = "keep /* c */ brand X = 1 // tail"
  const out = render(input, [
    { start: 13, end: 13, parts: ["@"], pack: "a" },
    { start: 13, end: 18, parts: ["const", { from: 19, to: 20, features: { navigation: false, verify: false } }], pack: "a" },
  ])
  assert.equal(out.text, "keep /* c */ @constX X = 1 // tail")
  assert.deepEqual(out.segments, [seg(0, 13, 0, 13), seg(19, 20, 19, 20, 0, featureMask({ navigation: false })), seg(20, 34, 18, 32)])
  assert.deepEqual(out.directives, [{ originalStart: 19, originalEnd: 20, virtualStart: 19, virtualEnd: 20 }])
  const atom = render("ab", [{ start: 0, end: 1, parts: ["xyz"], features: { semantic: false }, pack: "a" }])
  assert.deepEqual(atom.segments, [seg(0, 3, 0, 1, 1, featureMask({ semantic: false })), seg(3, 4, 1, 2)])
})

test("overlapping edits from two packs drop the later pack with a diagnostic", () => {
  const e = engine({
    first: { lower: ctx => ctx.edit.replace(0, 3, "AAA") },
    second: { lower: ctx => { ctx.edit.replace(2, 5, "BBB"); ctx.edit.insert(7, "!") } },
  })
  const p = e.project("/f.x", "abcdefgh")
  assert.equal(p.text, "AAAdefgh")
  assert.deepEqual(p.diagnostics.map(d => [d.code, d.pack, d.start]), [[CodeEditCollision, "second", 2]])
  const shared = engine({ one: { lower: ctx => ctx.edit.insert(1, "1") }, two: { lower: ctx => ctx.edit.insert(1, "2") } })
  assert.equal(shared.project("/f.x", "ab").text, "a12b", "inserts at one position apply in pack order")
})

test("an edit inside another pack's replacement that copies no source is moot: only it is dropped", () => {
  const e = engine({
    eraser: { lower: ctx => ctx.edit.replace(2, 8, "      ") },
    inner: { lower: ctx => { ctx.edit.replace(3, 5, "XX"); ctx.edit.insert(5, "!"); ctx.edit.insert(8, "@"); ctx.edit.replace(9, 10, "Z") } },
  })
  const p = e.project("/f.x", "abcdefghij")
  assert.equal(p.text, "ab      @iZ")
  assert.deepEqual(p.diagnostics, [])
  const copying = engine({ outer: { lower: ctx => ctx.edit.replace(2, 8, ["<", { from: 2, to: 8 }, ">"]) }, inner: { lower: ctx => ctx.edit.replace(3, 5, "XX") } })
  assert.deepEqual(copying.project("/f.x", "abcdefghij").diagnostics.map(d => d.code), [CodeEditCollision], "a replacement that copies its source still collides")
})

test("an edit with every feature but verify off maps nothing, and its directive has no original span", () => {
  const out = render("abcdef", [{ start: 2, end: 4, parts: ["XYZ"], features: { verify: false, navigation: false, completion: false, semantic: false }, pack: "a" }])
  assert.equal(out.text, "abXYZef")
  assert.deepEqual(out.segments, [seg(0, 2, 0, 2), seg(5, 7, 4, 6)])
  assert.deepEqual(out.directives, [{ originalStart: 0, originalEnd: 0, virtualStart: 2, virtualEnd: 5 }])
})

test("a supplemental virtual is emitted only when its own language lowers the file; packs see which virtual they lower", () => {
  const seen = []
  const e = engine({
    base: { lower: ctx => { seen.push([ctx.file.virtual, ctx.file.supplemental]); ctx.edit.insert(0, "/*base*/") } },
    side: { target: "base", lower: ctx => { if (ctx.file.supplemental && ctx.source.includes("side")) ctx.edit.insert(0, "/*side*/") } },
  }, { virtuals: [{ name: "main.ts", language: "lang" }, { name: "side.ts", language: "side", supplemental: true }] })
  assert.deepEqual(e.project("/f.x", "x").supplemental, [], "base lowered it, side did not")
  assert.deepEqual(seen, [["main.ts", false], ["side.ts", true]])
  assert.deepEqual(e.project("/f.x", "side").supplemental.map(s => s.text), ["/*base*//*side*/side"])
})

test("prelude.use can import a type", () => {
  const e = engine({ p: { lower: ctx => ctx.edit.insert(0, `${ctx.prelude.use("rt", "T", { type: true })} ${ctx.prelude.use("rt", "v")} ${ctx.prelude.use("rt", "U", { type: true })}`) } })
  assert.equal(e.project("/f.x", "let U\n").text, "import { type T, v, type U as U_1 } from \"rt\";\nT v U_1let U\n")
})

test("a throwing hook is skipped with a diagnostic and its edits never apply", () => {
  const p = engine({ bad: { lower: ctx => { ctx.edit.replace(0, 1, "Z"); throw new Error("boom") } } }).project("/f.x", "abc")
  assert.equal(p.text, "abc")
  assert.equal(p.diagnostics[0].code, CodeHookFailure)
  assert.match(p.diagnostics[0].message, /boom/)
})

test("scope.fresh avoids every word of the input and earlier fresh names, across packs and stages", () => {
  const seen = []
  const e = engine({
    early: { target: "late", lower: ctx => { seen.push(ctx.scope.fresh("$gen"), ctx.scope.fresh("$gen")); ctx.edit.insert(0, `${seen[1]};`) } },
    late: { lower: ctx => seen.push(ctx.scope.fresh("$gen"), ctx.scope.fresh("tmp")) },
  })
  e.project("/f.x", "// $gen in a comment\nconst s = \"$gen_1\"\n")
  assert.deepEqual(seen, ["$gen_2", "$gen_3", "$gen_4", "tmp"])
})

test("prelude.use imports each name once per module, aliasing a name the file spells", () => {
  const e = engine({ p: { lower: ctx => {
    const a = ctx.prelude.use("rt", "Effect"), b = ctx.prelude.use("rt", "Layer"), c = ctx.prelude.use("rt", "Effect")
    ctx.edit.insert(ctx.source.length, `${a} ${b} ${c}`)
  } } })
  const p = e.project("/f.x", "let Layer\n")
  assert.equal(p.text, "import { Effect, Layer as Layer_1 } from \"rt\";\nlet Layer\nEffect Layer_1 Effect")
  assertVerbatim(p, "let Layer\n")
})

test("prelude.use in a stage with a target hands the names on; the target takes them or renders them", () => {
  const upper = ctx => { ctx.edit.insert(0, `${ctx.prelude.use("rt", "$service")};`) }
  const taking = engine({
    early: { target: "late", lower: upper },
    late: { lower: ctx => { const names = ctx.prelude.take("rt"); ctx.edit.insert(0, `/* ${[...names].map(([n, l]) => `${n}:${l}`)} */`) } },
  })
  assert.equal(taking.project("/f.x", "let $service\n").text, "/* $service:$service_1 */$service_1;let $service\n")
  const keeping = engine({ early: { target: "late", lower: upper }, late: { lower: () => {} } })
  assert.equal(keeping.project("/f.x", "x\n").text, "import { $service } from \"rt\";\n$service;x\n")
})

test("prelude.use with an explicit local name keeps it although the file spells the name", () => {
  const e = engine({ p: { lower: ctx => { ctx.edit.insert(0, ctx.prelude.use("rt", "Schema", "Schema") + ";") } } })
  assert.equal(e.project("/f.x", "Schema.String\n").text, "import { Schema } from \"rt\";\nSchema;Schema.String\n")
})

test("the host scanner skips strings, comments, templates and regexes; keywords match their slots", () => {
  const text = "brand A = 1\nconst brand = 2; x.brand = `brand ${brand}`; // brand B\n/brand C/.test(s)\nexport brand D = 3\ntry x\ntry { }\neffect function f() {}\n"
  const tokens = scanTokens(text, false)
  assert.ok(tokens.some(t => t.text.startsWith("/brand C/")), "regex literal")
  const found = findKeywords(tokens, [{ word: "brand", slot: "declaration" }, { word: "try", slot: "prefix" }, { word: "effect", slot: "modifier" }])
  assert.deepEqual(found.get("brand"), [0, text.indexOf("brand D")])
  assert.deepEqual(found.get("try"), [text.indexOf("try x")])
  assert.deepEqual(found.get("effect"), [text.indexOf("effect")])
  const masked = mask(text, found)
  assert.equal(masked.length, text.length)
  assert.ok(masked.startsWith("      A = 1"))
  assert.ok(wordsOf("a $b /* c_d */ é").has("c_d"))
  const blocks = "proof { x }\nconst proof = 1\nproof\n{ }\n"
  assert.deepEqual(findKeywords(scanTokens(blocks, false), [{ word: "proof", slot: "declaration" }]).get("proof"), [0], "a declaration word may open a block")
})

test("ctx.ast parses the masked stage input with exact offsets", () => {
  let name
  engine({ k: { keywords: [{ word: "effect", slot: "modifier" }], lower: ctx => {
    const fn = ctx.ast.statements[0]
    name = [ctx.ts.SyntaxKind[fn.kind], ctx.source.slice(fn.name.getStart(ctx.ast), fn.name.end)]
  } } }).project("/f.x", "effect function go() {}\n")
  assert.deepEqual(name, ["FunctionDeclaration", "go"])
})

test("the target DAG runs the deepest language first and composes every stage back to the source", () => {
  const source = "a b c\n"
  const e = engine({
    sugar: { target: "core", lower: ctx => { ctx.edit.replace(2, 3, "B", { navigation: false }); ctx.report({ start: 4, length: 1, code: 1, message: "on c" }) } },
    core: { lower: ctx => {
      assert.equal(ctx.source, "a B c\n", "core reads sugar's output")
      ctx.edit.insert(0, "/*core*/")
      ctx.edit.insert(2, "!", { verify: false })
      ctx.report({ start: 4, length: 1, code: 2, message: "on c too" })
    } },
  })
  const p = e.project("/f.x", source)
  assert.equal(p.text, "/*core*/a !B c\n")
  assert.deepEqual(p.segments, [seg(8, 10, 0, 2), seg(11, 12, 2, 3, 1, featureMask({ navigation: false })), seg(12, 15, 3, 6)])
  assert.deepEqual(p.diagnostics.map(d => [d.code, d.start, d.length]), [[1, 4, 1], [2, 4, 1]])
  assert.deepEqual(p.directives, [{ originalStart: 2, originalEnd: 2, virtualStart: 10, virtualEnd: 11 }])
})

test("directives of an earlier stage move through later stages", () => {
  const p = engine({
    first: { target: "second", lower: ctx => ctx.edit.insert(1, "<hidden>", { verify: false }) },
    second: { lower: ctx => ctx.edit.insert(0, "++") },
  }).project("/f.x", "ab")
  assert.equal(p.text, "++a<hidden>b")
  assert.deepEqual(p.directives, [{ originalStart: 1, originalEnd: 1, virtualStart: 3, virtualEnd: 11 }])
})

test("rule severities apply, with project overrides by rule name or code", () => {
  const lower = ctx => { ctx.report({ start: 0, length: 1, code: 7, rule: "R", message: "r" }); ctx.report({ start: 0, length: 1, code: 8, message: "plain", category: "warning" }) }
  const rules = { R: { code: 7, severity: "suggestion" } }
  assert.deepEqual(engine({ p: { lower, rules } }).project("/f.x", "x").diagnostics.map(d => d.category), ["suggestion", "warning"])
  assert.deepEqual(engine({ p: { lower, rules } }, { rules: { R: "off", EK0008: "error" } }).project("/f.x", "x").diagnostics.map(d => [d.code, d.category]), [[8, "error"]])
})

test("routing: globs, directives, unrouted files and supplemental virtuals", () => {
  assert.ok(globMatches("*.vibe", "/a/b/c.vibe"))
  assert.ok(!globMatches("*.vibe", "/a/b/c.vibex"))
  assert.ok(globMatches("**/src/*.eth", "/w/src/t.eth"))
  assert.ok(hasDirective("#!/usr/bin/env node\n// @vibe\nconst x = 1", "@vibe"))
  assert.ok(hasDirective("\"use strict\";\n/* @vibe strict */\n", "@vibe"))
  assert.ok(!hasDirective("const x = 1 // @vibe", "@vibe"))
  assert.ok(!hasDirective("// @vibes\n", "@vibe"))
  const e = engine({ p: { lower: ctx => ctx.edit.insert(0, ctx.file.virtualExtension) } }, {
    virtuals: [{ name: "main.tsx", language: "lang" }, { name: "extra.ts", language: "lang", supplemental: true }] })
  const p = e.project("/f.x", "x")
  assert.equal(p.text, ".tsxx")
  assert.equal(p.extension, ".tsx")
  assert.deepEqual(p.supplemental.map(s => [s.text, s.extension]), [[".tsx", ".ts"]])
  assert.equal(e.project("/f.y", "x"), undefined)
})

test("moduleKey follows the nearest package.json, as vibelangmapper.moduleKey", () => {
  const dir = mkdtempSync(join(tmpdir(), "lang-mapper-key-"))
  try {
    mkdirSync(join(dir, "pkg/src/deep"), { recursive: true })
    writeFileSync(join(dir, "pkg/package.json"), `{ "name": "@scope/pkg" }`)
    writeFileSync(join(dir, "pkg/src/deep/package.json"), `not json`)
    const names = new Map()
    assert.equal(moduleKey(join(dir, "pkg/src/main.vibe"), names), "@scope/pkg/src/main")
    assert.equal(moduleKey(join(dir, "pkg/src/view.ts"), names), "@scope/pkg/src/view.ts")
    assert.equal(moduleKey(join(dir, "pkg/src/deep/x.vibe"), names), "deep/x")
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test("the composition adapter reads .lang files with vibelang-lang-dsl, composes them and resolves hooks", () => {
  const { composition, files } = loadComposition(join(here, "packs/vibe-prelude/vibe.lang"))
  assert.ok(files.some(f => f.endsWith("packs/brand/brand.lang")))
  assert.deepEqual(keywordsOf(composition, "brand"), [{ word: "brand", slot: "declaration" }])
  assert.equal(composition.languages.brand.target, "effect")
  assert.equal(composition.diagnosticPrefixes.BR, "brand")
  assert.ok(hooksOf(composition.languages.brand).lower.endsWith("packs/brand/src/lower.ts"), "relative to brand.lang")
  assert.ok(hooksOf(composition.languages.effect).lower.endsWith("packs/vibe-prelude/lower.ts"), "relative to vibe.lang")
  assert.ok(composition.order.indexOf("brand") < composition.order.indexOf("effect"))
  assert.deepEqual(packsOf(composition, "vibe").sort(), ["brand", "effect"])
  assert.deepEqual(composition.files.map(f => f.glob), ["*.vibe", "*.vibex"])
  const vibelang = loadComposition(join(here, "../../../packs/vibelang/vibelang.lang"))
  assert.equal(vibelang.composition.root, "vibelang")
  assert.deepEqual(Object.keys(vibelang.composition.diagnosticPrefixes).sort(), ["BR", "DT", "DUR", "EK", "MT", "PF", "SC", "SV", "SX"])
  const dir = mkdtempSync(join(tmpdir(), "lang-mapper-json-"))
  try {
    writeFileSync(join(dir, "a.lang"), "language a {\n  target b\n}\nlanguage b {\n  target a\n}\n")
    assert.throws(() => loadComposition(join(dir, "a.lang")), /LK0702/)
    writeFileSync(join(dir, "c.json"), JSON.stringify(compileComposition({ kit: 1, name: "x", forms: {}, hooks: { lower: "./l.ts" } })))
    assert.equal(hooksOf(loadComposition(join(dir, "c.json")).composition.languages.x).lower, join(dir, "l.ts"))
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test("offset codecs convert UTF-16 and UTF-8 positions", () => {
  const text = "aé🎉b"
  const c = codecFor(text, "utf-8")
  assert.deepEqual([0, 1, 2, 4, 5].map(c.toWire), [0, 1, 3, 7, 8])
  assert.deepEqual([0, 1, 3, 7, 8].map(c.fromWire), [0, 1, 2, 4, 5])
  assert.equal(codecFor(text, "utf-16").toWire(4), 4)
})

test("a frozen range or frozen text keeps other packs' edits and diagnostics out, in its stage and the later ones", () => {
  const source = "a [k] b\n"
  const e = engine({
    sugar: { target: "core", lower: ctx => {
      ctx.edit.freeze(2, 5)
      ctx.edit.replace(3, 4, "K")
      ctx.edit.insert(7, [" = ", { frozen: "[k]" }])
    } },
    peer: { target: "core", lower: ctx => { ctx.edit.replace(3, 4, "x"); ctx.edit.insert(2, "<") } },
    core: { lower: ctx => {
      assert.equal(ctx.source, "a <[K] b = [k]\n")
      for (const at of [4, 12]) { ctx.edit.replace(at, at + 1, "!"); ctx.report({ start: at, length: 1, code: 3, message: "in a key" }) }
      ctx.edit.replace(0, 1, "A")
      ctx.report({ start: 0, length: 1, code: 4, message: "outside" })
    } },
  })
  const p = e.project("/f.x", source)
  assert.equal(p.text, "A <[K] b = [k]\n", "the peer's edit inside, and every later edit inside a copy, are dropped; an insert at the edge stays")
  assert.deepEqual(p.diagnostics.map(d => d.code), [4])
})

test("a pack reports another pack's code with owner; stages' diagnostics merge in source order", () => {
  const e = engine({
    sugar: { target: "core", lower: ctx => { ctx.report({ start: 4, length: 1, code: 9001, message: "owned", owner: "core" }) } },
    core: { lower: ctx => { ctx.report({ start: 0, length: 1, code: 2, message: "first" }) } },
  })
  assert.deepEqual(e.project("/f.x", "a b c\n").diagnostics.map(d => [d.pack, d.code, d.start]), [["core", 2, 0], ["core", 9001, 4]])
})
