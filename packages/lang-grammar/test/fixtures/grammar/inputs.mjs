// Inputs of the grammar differential (design feature 11): for each profile, the Lark grammar, its sha256 and the
// kit's verdict on sampled programs, syntactic mutants, byte mutants, the fixture's own files and hand-written edge
// cases. Tweet: the forms profile, form:voice and a closed-world scope (the declarations of
// examples/shower-thought.tweet). Eth slice: the forms profile, whose islands are code (design 15.2 rule 7).
// Printed as JSON for scripts/grammar-differential.py, which adds the lark and llguidance verdicts.
//   node packages/lang-grammar/test/fixtures/grammar/inputs.mjs [--samples <n>] [--mutants <n>] [--bytes <n>]
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { compileDefinition, parse, sha256 } from "vibelang-lang"
import { mutateProgram, sampleProgram } from "vibelang-lang-quality/sample"
import { ethFixture, tweetFixture } from "vibelang-lang-cli/testing"
import { kitVerdict, larkGrammar } from "../../../src/index.mjs"
import { readDefinition } from "../../../../lang-dsl/src/node.mjs"

const arg = (name, fallback) => process.argv.includes(`--${name}`) ? Number(process.argv[process.argv.indexOf(`--${name}`) + 1]) : fallback
const data = (file) => JSON.parse(readFileSync(new URL(file, import.meta.url), "utf8"))
// The byte mutants' alphabet and the edge cases are data, beside this file.
const BYTES = data("./mutation-bytes.json")
const SYNTACTIC = ["misspell-key", "drop-required", "bad-enum", "wrong-kind", "duplicate-key", "delete-token", "swap-tokens"]
const load = async (root) => ({ root, L: compileDefinition(readDefinition(join(root, "language.lang"))) })
const tweet = await load(tweetFixture()), eth = await load(ethFixture())
const pad = (n) => String(n).padStart(2, "0")

function inputs({ fx: { root, L }, profile, forms, scope, label, edges, files, ext, size = (i) => forms ? 1 : 6 }) {
  const out = [], seen = new Set()
  const add = (id, source, origin) => {
    if (seen.has(source)) return
    seen.add(source)
    const v = kitVerdict(L, source, { profile, scope })
    out.push({ id, origin, source, kit: v.accept ? "accept" : "reject", ...(v.accept ? {} : { kitReasons: v.reasons }) })
  }
  if (scope) {
    // Closed world: the scope is the declarations of one example; mutants of that example move its references.
    const base = { source: readFileSync(join(root, "examples", "shower-thought.tweet"), "utf8") }
    add("example-shower-thought", base.source, "fixture examples/shower-thought.tweet")
    for (const kind of [...SYNTACTIC, "dangling-ref", "wrong-ref-type"]) for (let seed = 1; seed <= 4; seed++) {
      const m = mutateProgram(L, base, { seed, kinds: [kind] })
      if (m.kind === kind && m.source !== base.source) add(`mutant-${kind}-${pad(seed)}`, m.source, "mutateProgram")
    }
  } else {
    for (let seed = 1; seed <= arg("samples", 40); seed++) add(`sample-${pad(seed)}`, sampleProgram(L, { seed, forms, declarations: size(seed) }).source, "sampleProgram")
    for (const kind of SYNTACTIC) for (let seed = 1; seed <= arg("mutants", 8); seed++) {
      const base = sampleProgram(L, { seed: 1000 + seed, forms, declarations: size(seed) }), m = mutateProgram(L, base, { seed, kinds: [kind] })
      if (m.kind === kind && m.source !== base.source) add(`mutant-${kind}-${pad(seed)}`, m.source, "mutateProgram")
    }
  }
  if (files) {
    // Byte-level mutants: one or two characters deleted, inserted or replaced in a small sampled program.
    let s = 7
    const r = () => ((s = (Math.imul(s, 1103515245) + 12345) >>> 0) / 2 ** 32), pick = (xs) => xs[Math.floor(r() * xs.length)]
    for (let i = 1; i <= arg("bytes", 120); i++) {
      let src = sampleProgram(L, { seed: 5000 + i, declarations: 1 + Math.floor(r() * 3) }).source
      for (let k = 0, n = 1 + Math.floor(r() * 2); k < n; k++) {
        const at = Math.floor(r() * (src.length + 1)), op = r(), c = pick(BYTES)
        src = op < 0.4 ? src.slice(0, at) + src.slice(at + 1) : op < 0.8 ? src.slice(0, at) + c + src.slice(at) : src.slice(0, at) + c + src.slice(at + 1)
      }
      add(`bytes-${String(i).padStart(3, "0")}`, src, "byte mutant")
    }
    for (const dir of files) for (const f of readdirSync(join(root, dir)).filter((x) => x.endsWith(ext)).sort()) add(`${dir}-${f.slice(0, -ext.length)}`, readFileSync(join(root, dir, f), "utf8"), `fixture ${dir}/${f}`)
  }
  for (const e of data(`./edges.${edges}.json`).filter((x) => (x.profile ?? "forms") === label)) add(`edge-${e.id}`, e.source, "hand-written edge case")
  return out
}

const scope = {}
for (const d of parse(tweet.L, readFileSync(join(tweet.root, "examples", "shower-thought.tweet"), "utf8")).declarations) (scope[d.type] ??= []).push(d.name)
const profiles = [
  { label: "forms", profile: "forms", fx: tweet, edges: "tweet", files: ["examples", "cases", "corpus"], ext: ".tweet" },
  { label: "form:voice", profile: "form:voice", forms: ["voice"], fx: tweet, edges: "tweet" },
  { label: "forms+scope", profile: "forms", scope, fx: tweet, edges: "tweet" },
  { label: "eth:forms", profile: "forms", fx: eth, edges: "eth", files: ["examples", "cases", "corpus"], ext: ".eth", size: (i) => 1 + (i % 8) },
].map((p) => {
  const { text, manifest } = larkGrammar(p.fx.L, { profile: p.profile, ...(p.scope && { scope: p.scope }) })
  return { label: p.label, language: p.fx.L.name, hash: p.fx.L.hash, profile: p.profile, ...(p.scope && { scope: p.scope }), grammar: text, grammarSha256: sha256(text), manifest, inputs: inputs({ ...p, label: p.label.replace(/^eth:/, "") }) }
})
process.stdout.write(JSON.stringify({ language: tweet.L.name, hash: tweet.L.hash, profiles }) + "\n")
