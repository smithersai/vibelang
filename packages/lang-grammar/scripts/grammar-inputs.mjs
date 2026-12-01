// Inputs of the grammar differential (design feature 11): for each profile, the Lark grammar, its sha256 and the
// kit's verdict on sampled programs, syntactic mutants, the fixture's own files and hand-written edge cases; a third
// grammar is closed-world, scoped to the declarations of examples/shower-thought.tweet.
// Printed as JSON for scripts/grammar-differential.py, which adds the lark and llguidance verdicts.
//   node packages/lang-grammar/scripts/grammar-inputs.mjs [--samples <n>] [--mutants <n>]
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { compileDefinition, parse, sha256 } from "vibelang-lang"
import { mutateProgram, sampleProgram } from "vibelang-lang-quality/sample"
import { tweetFixture } from "vibelang-lang-cli/testing"
import { kitVerdict, larkGrammar } from "../src/index.mjs"

const arg = (name, fallback) => process.argv.includes(`--${name}`) ? Number(process.argv[process.argv.indexOf(`--${name}`) + 1]) : fallback
// The byte mutants' alphabet is data (test/fixtures/grammar/mutation-bytes.json), like the edge cases below.
const BYTES = JSON.parse(readFileSync(new URL("../test/fixtures/grammar/mutation-bytes.json", import.meta.url), "utf8"))
const SYNTACTIC = ["misspell-key", "drop-required", "bad-enum", "wrong-kind", "duplicate-key", "delete-token", "swap-tokens"]
const root = tweetFixture(), L = compileDefinition((await import(join(root, "language.ts"))).default)
const edges = JSON.parse(readFileSync(new URL("../test/fixtures/grammar/edges.tweet.json", import.meta.url), "utf8"))
const pad = (n) => String(n).padStart(2, "0")

function inputs({ profile, forms, scope, label }) {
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
    for (let seed = 1; seed <= arg("samples", 40); seed++) add(`sample-${pad(seed)}`, sampleProgram(L, { seed, forms, declarations: forms ? 1 : 6 }).source, "sampleProgram")
    for (const kind of SYNTACTIC) for (let seed = 1; seed <= arg("mutants", 8); seed++) {
      const base = sampleProgram(L, { seed: 1000 + seed, forms, declarations: forms ? 1 : 6 }), m = mutateProgram(L, base, { seed, kinds: [kind] })
      if (m.kind === kind && m.source !== base.source) add(`mutant-${kind}-${pad(seed)}`, m.source, "mutateProgram")
    }
  }
  if (label === "forms") {
    // Byte-level mutants: one or two characters deleted, inserted or replaced in a small sampled program. A source
    // that starts with a line break is skipped: the scanner's look-behind does not stop at index 0 there (reported).
    let s = 7
    const r = () => ((s = (Math.imul(s, 1103515245) + 12345) >>> 0) / 2 ** 32), pick = (xs) => xs[Math.floor(r() * xs.length)]
    for (let i = 1; i <= arg("bytes", 120); i++) {
      let src = sampleProgram(L, { seed: 5000 + i, declarations: 1 + Math.floor(r() * 3) }).source
      for (let k = 0, n = 1 + Math.floor(r() * 2); k < n; k++) {
        const at = Math.floor(r() * (src.length + 1)), op = r(), c = pick(BYTES)
        src = op < 0.4 ? src.slice(0, at) + src.slice(at + 1) : op < 0.8 ? src.slice(0, at) + c + src.slice(at) : src.slice(0, at) + c + src.slice(at + 1)
      }
      if (!src.startsWith("\n")) add(`bytes-${String(i).padStart(3, "0")}`, src, "byte mutant")
    }
  }
  if (label === "forms") for (const dir of ["examples", "cases", "corpus"]) for (const f of readdirSync(join(root, dir)).filter((x) => x.endsWith(".tweet")).sort()) add(`${dir}-${f.replace(/\.tweet$/, "")}`, readFileSync(join(root, dir, f), "utf8"), `fixture ${dir}/${f}`)
  for (const e of edges.filter((x) => (x.profile ?? "forms") === label)) add(`edge-${e.id}`, e.source, "hand-written edge case")
  return out
}

const scope = {}
for (const d of parse(L, readFileSync(join(root, "examples", "shower-thought.tweet"), "utf8")).declarations) (scope[d.type] ??= []).push(d.name)
const profiles = [{ label: "forms", profile: "forms" }, { label: "form:voice", profile: "form:voice", forms: ["voice"] }, { label: "forms+scope", profile: "forms", scope }].map((p) => {
  const { text, manifest } = larkGrammar(L, { profile: p.profile, ...(p.scope && { scope: p.scope }) })
  return { label: p.label, profile: p.profile, ...(p.scope && { scope: p.scope }), grammar: text, grammarSha256: sha256(text), manifest, inputs: inputs(p) }
})
process.stdout.write(JSON.stringify({ language: L.name, hash: L.hash, profiles }) + "\n")
