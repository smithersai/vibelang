// Seeded defects (design 10.10, feature 12) on both fixture languages: one per rule code, per syntactic mutation kind
// and per rejecting literal rule; pure and deterministic; and checked by the real pipeline (base clean, mutant only
// its expected code).
import assert from "node:assert/strict"
import { test } from "node:test"
import { parse } from "vibelang-lang"
import { loadLanguage } from "vibelang-lang-cli"
import { fixtures, scratchProject } from "vibelang-lang-cli/testing"
import { seededDefects } from "../src/index.mjs"
import { KINDS } from "../src/sample.mjs"
import { verifyDefects } from "../src/quality.mjs"

const tweet = await loadLanguage({ cwd: fixtures().tweet }), eth = await loadLanguage({ cwd: fixtures().eth })
const kinds = (ds) => ds.map((d) => d.kind)

test("tweet: one defect per rule code and per syntactic mutation kind, each kind exactly once", () => {
  const ds = seededDefects(tweet)
  assert.deepEqual(kinds(ds), ["TW2101", "TW2201", "TW2202", "TW2203", ...KINDS])
  for (const d of ds.filter((x) => x.kind.startsWith("TW"))) assert.equal(d.expect, d.kind)
  assert.deepEqual(Object.fromEntries(ds.map((d) => [d.kind, d.expect])), {
    TW2101: "TW2101", TW2201: "TW2201", TW2202: "TW2202", TW2203: "TW2203", "misspell-key": "LK0101", "drop-required": "LK0105", "bad-enum": "LK0102",
    "wrong-kind": "LK0102", "duplicate-key": "LK0104", "dangling-ref": "TS2304", "wrong-ref-type": "LK0210", "delete-token": "LK0101", "swap-tokens": "LK0101",
  })
})

test("eth slice: ES2101, every mutation kind, and LK0110 for the address checksum and a unit literal", () => {
  const ds = seededDefects(eth)
  assert.deepEqual(kinds(ds), ["ES2101", ...KINDS, "literal:address", "literal:unit"])
  assert.equal(ds.find((d) => d.kind === "ES2101").expect, "ES2101")
  for (const d of ds.filter((x) => x.kind.startsWith("literal:"))) assert.equal(d.expect, "LK0110")
  assert.match(ds.find((d) => d.kind === "literal:unit").mutant, /literalProbe = 1\.5 seconds/)
})

test("each base parses clean, and each mutant differs from its base", () => {
  for (const loaded of [tweet, eth]) for (const d of seededDefects(loaded)) {
    assert.deepEqual(parse(loaded.language, d.base).diagnostics, [], `${d.kind} base`)
    assert.notEqual(d.base, d.mutant, d.kind)
  }
})

test("deterministic for a seed, different for another, and `codes` restricts the result", () => {
  assert.deepEqual(seededDefects(tweet, { seed: 3 }), seededDefects(tweet, { seed: 3 }))
  assert.notDeepEqual(seededDefects(tweet, { seed: 1 }).map((d) => d.mutant), seededDefects(tweet, { seed: 9 }).map((d) => d.mutant))
  assert.deepEqual(kinds(seededDefects(tweet, { codes: ["TW2201"] })), ["TW2201"])
  assert.deepEqual(kinds(seededDefects(eth, { codes: ["LK0110"] })), ["literal:address", "literal:unit"])
  assert.deepEqual(seededDefects(tweet, { codes: ["XX9999"] }), [])
})

test("a reference the editor sets names an earlier declaration (a later one is moved up), so seed 99's TW2201 base is in order", () => {
  for (const seed of [99, 114, 120, 4294967295]) {
    const d = seededDefects(tweet, { seed, codes: ["TW2201"] })[0], p = parse(tweet.language, d.base)
    assert.ok(d, `seed ${seed}: TW2201 found`)
    const at = Object.fromEntries(p.declarations.map((x, i) => [x.name, i]))
    for (const x of p.declarations) for (const s of Object.values(x.fields)) if (s.state === "ref") for (const n of s.names) assert.ok(at[n] < at[x.name], `seed ${seed}: ${x.name} names ${n}, declared later\n${d.base}`)
  }
})

test("over many seeds, every kind is produced once, every base checks clean and every mutant reports only its code", async () => {
  for (const [name, seeds] of [["tweet", [...Array(160).keys()].map((i) => i + 1).concat([4294967295, 4294967200])], ["eth", [...Array(60).keys()].map((i) => i + 1)]]) {
    const p = scratchProject({ from: fixtures()[name] })
    try {
      const loaded = await loadLanguage({ cwd: p.root }), all = [], want = kinds(seededDefects(loaded))
      for (const seed of seeds) {
        const ds = seededDefects(loaded, { seed })
        assert.deepEqual(kinds(ds), want, `${name} seed ${seed}`)
        all.push(...ds.map((d) => ({ ...d, kind: `${seed}:${d.kind}` })))
      }
      assert.deepEqual((await verifyDefects(loaded, all)).filter((r) => !r.ok), [], name)
    } finally {
      p.cleanup()
    }
  }
})

test("the real check agrees on both languages: every base is clean and every mutant reports only its expected code", async () => {
  for (const name of ["tweet", "eth"]) {
    const p = scratchProject({ from: fixtures()[name] })
    try {
      const loaded = await loadLanguage({ cwd: p.root }), results = await verifyDefects(loaded, seededDefects(loaded))
      assert.deepEqual(results.filter((r) => !r.ok), [], name)
      assert.ok(results.length >= 12, `${name}: ${results.length} defects`)
    } finally {
      p.cleanup()
    }
  }
})
