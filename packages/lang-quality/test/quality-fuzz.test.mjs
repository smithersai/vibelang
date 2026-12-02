// The parser fuzzer (feature 12) on Experimental.Fuzz: both targets pass on both fixture languages with explicit
// executions, the file-backed store keeps failures as values that replay, and the checks have teeth.
import assert from "node:assert/strict"
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import * as Arbitrary from "effect/Arbitrary"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { lower, parse } from "vibelang-lang"
import { runs } from "vibelang-lang/scan"
import { scanGenerator } from "vibelang-lang/scan-gen"
import { loadLanguage } from "vibelang-lang-cli"
import { fixtures } from "vibelang-lang-cli/testing"
import { fileStore, fuzzParser, fuzzStructure, structured } from "../src/index.mjs"
import { fuzzTarget, loweringProblem, mutatedText } from "../src/fuzz.mjs"
import { rng } from "../src/sample.mjs"

const tweet = await loadLanguage({ cwd: fixtures().tweet }), eth = await loadLanguage({ cwd: fixtures().eth })

for (const [name, loaded] of [["tweet", tweet], ["eth", eth]]) {
  test(`${name}: target parser passes 400 executions (parse, lower${name === "eth" ? ", lowerAsync with scripted loaders" : ""})`, async () => {
    const r = await fuzzParser(loaded, { seed: 7, executions: 400, store: false })
    assert.equal(r.tag, "Passed", JSON.stringify(r.findings).slice(0, 2000))
    assert.equal(r.executions, 400)
  })
  test(`${name}: target structure passes 800 executions (scanner classes and declarations by construction)`, async () => {
    const r = await fuzzStructure(loaded, { seed: 7, executions: 800, store: false })
    assert.equal(r.tag, "Passed", JSON.stringify(r.findings).slice(0, 2000))
    assert.equal(r.executions, 800)
  })
}

test("structured programs are what they say: pieces join to the text, and the kit agrees on classes and declarations", () => {
  for (let seed = 1; seed <= 30; seed++) {
    const v = structured(tweet.language, [seed, Array.from({ length: 10 }, (_, k) => [(seed + k) % 11, seed * 13 + k])])
    assert.equal(v.pieces.map((p) => p[0]).join(""), v.text)
    assert.ok(v.decls.length > 0, `seed ${seed} has declarations`)
    assert.deepEqual(parse(tweet.language, v.text).declarations.map((d) => [d.name, d.line]), v.decls.map((d) => [d.name, d.line]))
    assert.deepEqual(new Set(runs(v.text).map((r) => r.kind)).has("code"), true)
  }
  const all = Array.from({ length: 60 }, (_, s) => structured(tweet.language, [s, Array.from({ length: 8 }, (_, k) => [(s + k) % 11, s + k])]).text).join("\n")
  for (const atom of ["/*", "//", "`", "/g.test(s)", "voice Fake9 {", "a / b / c"]) assert.ok(all.includes(atom), atom)
})

test("host text comes from the scanner fuzz test's own generator (vibelang-lang/scan-gen), with the language's header in it", () => {
  for (let salt = 0; salt < 40; salt++) {
    const r = rng(salt + 1), want = scanGenerator((n) => Math.floor(r() * n), { header: "voice Fake9 {" }).statement()
    const got = structured(tweet.language, [salt, [[0, salt]]])
    assert.equal(got.text, (want[0].kind === "regex" ? ";" : "") + want.map((x) => x.text).join(""))
    assert.deepEqual(got.decls, [])
  }
})

test("loweringProblem catches an out-of-range diagnostic, overlapping segments and a changed line count", () => {
  const source = "voice V {\n  about \"x\"\n}\n", good = lower(tweet.language, source)
  assert.equal(loweringProblem(source, good), "")
  assert.match(loweringProblem(source, { ...good, diagnostics: [{ code: "LK0001", line: 9, column: 1 }] }), /^OffsetRange/)
  assert.match(loweringProblem(source, { ...good, segments: [[10, 20, 0, 5, 0], [15, 25, 5, 9, 0]] }), /^SegmentOrder/)
  assert.match(loweringProblem(source, { ...good, code: `${good.code}\n` }), /^LineCount/)
})

test("mutated texts are deterministic and do break programs", () => {
  const v = [5, [[0, 17, 0], [1, 3, 2], [2, 99, 0]]]
  assert.equal(mutatedText(tweet.language, v), mutatedText(tweet.language, v))
  const broken = Array.from({ length: 40 }, (_, i) => mutatedText(tweet.language, [i, [[i % 4, i * 31, i % 50]]])).filter((t) => parse(tweet.language, t).diagnostics.length)
  assert.ok(broken.length >= 10, `${broken.length} of 40 mutated texts have diagnostics`)
})

test("the file-backed store keeps a failure as a value, and the next run replays it with zero executions", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lang-quality-store-"))
  try {
    const arb = Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1000 })))
    const property = (n) => (n > 500 ? Effect.fail({ _tag: "TooBig", message: `${n}` }) : Effect.succeed(true))
    const codec = { id: "int/1", encode: String, decode: Number }
    const first = await fuzzTarget(arb, property, { id: "store-test", codec, seed: 1, executions: 300, store: dir })
    assert.equal(first.tag, "Falsified")
    const files = readdirSync(join(dir, "store-test"))
    assert.ok(files.some((f) => f.startsWith("failure-")), files.join(", "))
    const saved = JSON.parse(readFileSync(join(dir, "store-test", files.find((f) => f.startsWith("failure-"))), "utf8"))
    assert.equal(saved.kind, "Failure")
    const again = await fuzzTarget(arb, property, { id: "store-test", codec, seed: 2, executions: 0, store: dir })
    assert.equal(again.tag, "Falsified", "the saved failure replays as a regression")
    assert.equal(again.findings[0].signature, "PropertyError:TooBig")
    const store = fileStore(dir), entries = await Effect.runPromise(store.load("store-test"))
    assert.equal(entries.length, files.length)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
