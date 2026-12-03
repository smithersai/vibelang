// The `.lang` parser: the converted fixtures give exactly the definitions (and hashes) they had as language.ts, the
// spec's examples parse, and the formatter round-trips every construct.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { compileDefinition } from "../../lang/src/index.mjs"
import { compileLang, definitionOf, formatLang, LangError, locate, parseLang } from "../src/index.mjs"
import { readDefinition, readLang } from "../src/node.mjs"
import { PACKS, packPath, parseFile, read, repo, where } from "./support.mjs"

const FIXTURES = ["packages/lang-cli/test/fixtures/tweet", "packages/lang-cli/test/fixtures/eth"]

test("the tweet and eth fixtures' language.lang give the committed definitions and hashes", () => {
  for (const dir of FIXTURES) {
    const { document, diagnostics } = parseFile(`${dir}/language.lang`)
    assert.deepEqual(diagnostics, [])
    const generated = JSON.parse(read(`${dir}/generated/language.json`))
    assert.deepEqual(document.languages[0], generated.definition)
    assert.equal(compileDefinition(document.languages[0]).hash, generated.hash)
    assert.equal(JSON.parse(read(`${dir}/package.json`)).vibelang.hash, generated.hash)
  }
})

test("templates/lang and the ontology fixtures parse to kit-valid definitions", () => {
  for (const rel of ["templates/lang/language.lang", ...["chatops", "hooked", "shopops"].map((n) => `packages/lang-ontology/test/fixtures/${n}/language.lang`)]) {
    const { document, diagnostics } = parseLang(read(rel).replaceAll("__LANG__", "demo").replaceAll("__EXT__", "demo"), { file: rel })
    assert.deepEqual(where(diagnostics), [], rel)
    const L = compileDefinition(document.languages[0])
    assert.ok(L.extension.startsWith("."), rel)
  }
})

test("every fenced example of the spec parses without a diagnostic", () => {
  const blocks = [...read("docs/plugins/tooling/lang-dsl-spec.md").matchAll(/```txt\n([^]*?)```/g)].map((m) => m[1])
  assert.equal(blocks.length, 4)
  const docs = blocks.map((b) => parseLang(b))
  for (const d of docs) assert.deepEqual(where(d.diagnostics), [])
  const eth = docs[1].document.languages[0]
  assert.equal(eth.target, "effect")
  assert.deepEqual(eth.rewrite.literals[0].units, { ether: { decimals: 18 }, gwei: { decimals: 9 }, wei: { times: "1" } })
  assert.deepEqual(eth.rewrite.statements[0], { keyword: "require", forms: ["action"], pattern: [{ name: "cond", type: "code:expression" }, { lit: "else" }, { name: "msg", type: "code:expression" }], as: "if (!($cond)) throw new RequireFailed($msg)" })
  assert.deepEqual(eth.forms.token.header, { from: "abi", parts: [{ lead: "on", field: "chain" }] })
  assert.deepEqual(eth.forms.token.fields.abi, { key: false, type: "string", loader: "solidity" })
  assert.equal(eth.forms.token.type, "Token")
  assert.deepEqual(eth.ontology.rules.PositiveCap, { on: "Token", code: "ETH0101", severity: "error", when: { path: "mintable", equals: true }, require: { path: "cap", gt: 0 }, message: "Mintable tokens must declare a positive cap", fix: { replace: "cap", with: "1" } })
  const effect = docs[0].document.languages[0]
  assert.deepEqual(effect.monads.effect.lower, { run: "$gen", bind: "yield*" })
  assert.equal(effect.monads.effect.type, "Effect<A, E = never, R = never>")
  assert.deepEqual(effect.syntaxForms.brand.syntax.at(-1), { optional: [{ lit: "where" }, { name: "pred", type: "code:expression" }] })
  assert.deepEqual(docs[3].document.files.map((f) => [f.glob, f.directive, f.virtuals.map((v) => v.name)]), [["*.vibe", undefined, ["main.ts", "proofs.ts"]], ["*.ts", "@vibe", ["main.ts"]], ["*.eth", undefined, ["main.ts", "contract.sol"]], ["*.vibe.md", undefined, ["code.ts"]]])
  assert.deepEqual(docs[3].document.files[2].virtuals[1].source, { extract: "solidity", from: { self: true } })
})

test("formatLang round-trips every construct, the fixtures and the packs, and is idempotent", () => {
  const sources = ["packages/lang-dsl/test/fixtures/kitchen-sink.lang", ...FIXTURES.map((d) => `${d}/language.lang`), "templates/lang/language.lang", ...PACKS.map(packPath)]
  for (const rel of sources) {
    const first = parseFile(rel)
    assert.deepEqual(where(first.diagnostics), [], rel)
    const text = formatLang(first.document), again = parseLang(text)
    assert.deepEqual(where(again.diagnostics), [], `${rel}\n${text}`)
    assert.deepEqual(again.document, first.document, rel)
    assert.equal(formatLang(again.document), text, rel)
  }
})

test("the kitchen sink holds each construct as the IR says", () => {
  const L = definitionOf(parseFile("packages/lang-dsl/test/fixtures/kitchen-sink.lang").document)
  assert.deepEqual(L.hooks, { module: "./hooks.mjs", lower: "./src/lower.ts", check: "./src/check.ts", emit: "./src/emit.ts" })
  assert.deepEqual(L.loaders.sol, { module: "./sol.ts", hook: "compileSol", version: "1.2", options: { strict: true, level: 2, name: "x", tags: ["a", "b"] } })
  assert.deepEqual(L.rewrite.literals[0], { kind: "match", id: "addr", match: "0x[0-9a-f]{4}\\b", as: "$lower.str", hook: "check" })
  assert.deepEqual(L.rewrite.literals[1].units, { k: { decimals: 3 }, dozen: { times: "12" } })
  const f = L.forms.thing.fields
  assert.deepEqual(f.label.key, ["label text", "lbl"])
  assert.deepEqual(f.one.key, ["only"])
  assert.deepEqual(f.size.default, { when: { color: "red", label: "x" }, then: 1, else: 2 })
  assert.deepEqual(f.art.dialect, { by: "color", of: { red: "c", green: "python" } })
  assert.deepEqual(f.pairs.pattern, [{ name: "a", type: "word" }, { optional: [{ lit: "=" }, { name: "b", type: "number" }] }, { name: "op", type: ["+", "-"] }])
  assert.deepEqual(L.forms.thing.header, { from: "parent", inline: "label", parts: [{ lead: "on", field: "color" }, { field: "params" }] })
  assert.deepEqual(L.syntaxForms.arrow.syntax.slice(2), [{ oneOf: [[{ name: "right", type: "code:expression" }], [{ lit: "{" }, { name: "body", type: "code:block" }, { lit: "}" }]] }, { optional: [{ lit: "!" }, { oneOf: [[{ lit: "?" }], [{ lit: "~" }]] }] }])
  assert.deepEqual(L.ontology.rules.Positive.when, { any: [{ path: "color", equals: "red" }, { not: { all: [{ path: "size", gt: 1 }, { path: "size", lt: 9 }] } }] })
  assert.deepEqual(L.ontology.rules.Lists.require.all.slice(2), [{ path: "pairs", count: { gte: 1, lte: 3 } }, { all: [{ path: "label", includes: "x" }] }, { any: [{ path: "size", equals: -1.5 }] }])
  assert.deepEqual(L.ontology.actions.make.allowedWhen[0].require, { path: "size", lte: { path: "parent.size" } })
  assert.deepEqual(L.ontology.objects.Empty, {})
  assert.deepEqual(L.bridge, { rename: [{ from: "base.thing", to: "basething" }], scope: [{ name: "base.check", inside: "base.form" }], extends: [{ monad: "sink.sinkm", base: "base.m" }], lift: [{ from: "base.m", to: "sink.sinkm", via: "Sink.fromBase" }], disallow: [{ a: "sink.sinkm", b: "base.other" }] })
  assert.deepEqual(L.run.effects, ["Logger", { service: "Store", schema: "StoreSchema" }])
  assert.deepEqual(L.cli.commands.go, { summary: "Go.", usage: "sink go <x>", subcommands: ["now", "later"], flags: ["fast", "dry-run"] })
  assert.equal(L.extension, ".sink")
})

test("a language with no plain file binding has no extension; a directive binding never gives one", () => {
  const { document } = parseLang('language a { runtime "r" }\nfile "*.ts" when directive "@a" { virtual main.ts = a(self) }\nfile "*.b" { virtual main.ts = a(self) supplemental }')
  assert.equal(document.languages[0].extension, undefined)
  assert.deepEqual(document.languages[0].forms, {})
})

test("locate places IR paths at their text; compileLang throws LangError; the node helpers read files", () => {
  const rel = "packages/lang-cli/test/fixtures/tweet/language.lang"
  const { document } = parseFile(rel), L = document.languages[0], text = read(rel)
  const at = locate(L, ["forms", "tweet", "fields", "max"]), line = text.split("\n").findIndex((l) => l.includes("field max:")) + 1
  assert.deepEqual([at.file, at.line, at.column], [rel, line, 11])
  assert.deepEqual(locate(L, ["forms", "nope", "x"]), { file: rel, line: text.split("\n").findIndex((l) => l.startsWith("language ")) + 1, column: 10, start: text.indexOf("tweet-fixture {"), end: text.indexOf("tweet-fixture {") })
  assert.equal(locate({}, ["forms"]), undefined)
  assert.throws(() => compileLang("language x {", { file: "x.lang" }), (e) => e instanceof LangError && e.diagnostics[0].code === "LK0603" && /x\.lang:1:13 LK0603/.test(e.message))
  const path = new URL(rel, repo).pathname
  assert.equal(readLang(path).languages[0].name, "tweet-fixture")
  assert.equal(readDefinition(path).name, "tweet-fixture")
  assert.throws(() => readDefinition(path, "nope"), /no language named nope/)
  assert.equal(readFileSync(path, "utf8"), text)
})
