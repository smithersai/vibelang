// The proofs pack against the Go mapper's goldens (test/fixtures/proofs and the corpus's VIP-43 cases), with the
// effect pack's prelude line from its stand-in (test/packs/vibe-proofs), plus exact span-map positions.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { parity } from "./parity.mjs"
import { Engine, loadComposition, loadPacks } from "vibelang-lang-dag"
import { virtualToOriginalSpan } from "vibelang-lang-lower"

const here = fileURLToPath(new URL(".", import.meta.url))
const repo = join(here, "../../..")
const fixtures = join(here, "fixtures/proofs")
const composition = join(here, "packs/vibe-proofs/vibe.lang")

test("proofs fixtures match the Go mapper byte for byte, except recorded differences", async () => {
  const accepted = JSON.parse(readFileSync(join(fixtures, "accepted.json"), "utf8"))
  const result = await parity({ composition, goldens: join(fixtures, "goldens"), root: join(fixtures, "app/src"), accepted, show: 0 })
  assert.deepEqual(result.failed, [])
  assert.equal(result.total, 32)
  assert.equal(result.matched, 32 - Object.keys(accepted).length)
})

test("every corpus golden with proof syntax matches, but the two whose difference is the effect pack's lowering", async () => {
  const all = JSON.parse(readFileSync(join(repo, "packs/proofs/parity-accepted.json"), "utf8"))
  const accepted = Object.fromEntries(Object.entries(all).filter(([, why]) => !why.includes("stand-in")))
  const result = await parity({ composition, goldens: join(repo, "artifacts/plugin-arch/goldens"), root: repo, pack: "proofs", accepted, show: 0 })
  assert.deepEqual(result.failed, [])
  assert.equal(result.total, 48)
  assert.equal(result.matched, 42)
})

async function project(source, name = "exact.vibe") {
  const { composition: c } = loadComposition(composition)
  return new Engine(c, await loadPacks(c)).project(join(fixtures, "app/src", name), source)
}

test("the main file keeps every line and maps nothing in erased proof syntax", async () => {
  const source = "export function f(n: number): number {\n  proof {\n    assert(n === n)\n  }\n  (globalThis as any).n = n\n  return n\n}\ntheorem t(x: number) {\n  assert(x === x)\n}\n"
  const p = await project(source)
  assert.equal(p.text.split("\n").length, source.split("\n").length + 1, "the prelude line, then every source line")
  assert.ok(p.text.includes("{\n  ;      \n                   \n   \n  (globalThis"), "the erased block starts with ; before a `(`")
  const erased = source.indexOf("proof {")
  for (const s of p.segments) assert.ok(s.originalEnd <= erased || s.originalStart >= source.indexOf("\n  (globalThis"), "no segment maps into the erased block")
  assert.equal(p.supplemental.length, 1)
})

test("the supplemental file maps proof syntax exactly and ignores diagnostics everywhere else", async () => {
  const source = "export function clamp(x: number, lo: number, hi: number): number {\n  return x\n}\ntheorem inRange(x: number, lo: number, hi: number) {\n  assume(lo <= hi)\n  assert(clamp(x, lo, hi) <= hi)\n}\n"
  const [s] = (await project(source)).supplemental
  const at = text => s.text.lastIndexOf(text)
  assert.deepEqual(virtualToOriginalSpan(s.segments, at("function inRange"), at("function inRange") + 8), [source.indexOf("theorem"), source.indexOf("theorem") + 7, 1])
  assert.deepEqual(virtualToOriginalSpan(s.segments, at("$assume"), at("$assume") + 7), [source.indexOf("assume"), source.indexOf("assume") + 6, 1])
  const body = "(lo <= hi)"
  assert.deepEqual(virtualToOriginalSpan(s.segments, at(body), at(body) + body.length), [source.indexOf(body), source.indexOf(body) + body.length, 0])
  assert.ok(s.segments.every(seg => seg.originalStart >= source.indexOf("theorem")), "clamp maps nothing in the proofs file")
  const ignored = (from, to) => s.directives.some(d => d.virtualStart <= from && to <= d.virtualEnd)
  assert.ok(ignored(0, at("function clamp") + 10), "the header and clamp are ignored")
  assert.ok(ignored(at("; void inRange;"), s.text.length), "the tail is ignored")
  assert.ok(!ignored(at("$assume"), at("$assume") + 1), "proof syntax is checked")
  assert.ok(s.directives.every(d => d.originalStart === 0 && d.originalEnd === 0))
})

test("no supplemental file without proof syntax, and the words stay identifiers", async () => {
  const source = "export function add(a: number, b: number): number {\n  const theorem = a\n  const spec = b\n  const proof = theorem + spec\n  return proof\n}\n"
  const p = await project(source)
  assert.deepEqual(p.supplemental, [])
  assert.ok(p.text.endsWith(source))
})
