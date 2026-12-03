// The differential property of design 9.5: for sampled programs, wherever the static verdict of a rule on a
// declaration is True or False, the run-time verdict (vibelang-lang-ontology/runtime, the same interpreter) on the
// value of the compiled, imported declaration is the same. Programs are lowered by the kit, compiled by the published
// compiler (vibelang 0.0.15) and imported under vibelang/register. Covers the tweet fixture and shopops.
// With LANG_KIT_ONTOLOGY_DIFF_OUT set, the rows are written there for the proof.
import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import fc from "fast-check"
import { parse } from "vibelang-lang"
import { loadLanguage, materialize } from "vibelang-lang-cli"
import { tweetFixture } from "vibelang-lang-cli/testing"
import { checkOntology } from "../src/ontology.mjs"
import { fixture, ontologyProject, projectConfig, runVibe } from "./fixtures/support.mjs"

const SEED = 20261201
const word = (prefix, i) => `${prefix}${i}`

const DIMENSIONS = ["specificity", "hook", "insight", "voice", "clarity", "slop", "overall"]
const STAGES = ["draft", "lint", "judge", "humanize", "gate"]
const AT = ["2026-12-02 09:00 America/Los_Angeles", "2027-01-15 18:30 UTC", "tuesday", "2026-12-02 9am PT"]
const tweetProgram = fc.record({
  gates: fc.array(fc.record({ dimension: fc.constantFrom(...DIMENSIONS), op: fc.constantFrom(">=", "<="), value: fc.integer({ min: 0, max: 5 }) }), { maxLength: 3 }),
  ownRubric: fc.boolean(),
  keyword: fc.constantFrom("tweet", "thread"),
  long: fc.boolean(),
  max: fc.option(fc.constantFrom(140, 280, 281, 5000, 25000), { nil: undefined }),
  stages: fc.option(fc.subarray(STAGES, { minLength: 1 }), { nil: undefined }),
  at: fc.constantFrom(...AT),
})
const tweetSource = (p, i) => [
  `thought ${word("T", i)} "a thought ${i}"`,
  ...(p.ownRubric ? [`rubric ${word("R", i)} {`, ...p.gates.map((g) => `  ${g.dimension} ${g.op} ${g.value}`), "}"] : []),
  `${p.keyword} ${word("P", i)} from ${word("T", i)} {`,
  ...(p.long ? ["  format long"] : []),
  ...(p.max !== undefined ? [`  max ${p.max}`] : []),
  ...(p.ownRubric ? [`  rubric ${word("R", i)}`] : []),
  ...(p.stages ? [`  stages ${p.stages.join(", ")}`] : []),
  "}",
  `schedule ${word("S", i)} {`,
  `  post ${word("P", i)}`,
  `  at ${JSON.stringify(p.at)}`,
  "}",
  "",
].join("\n")

const STATUS = ["pending", "paid", "shipped", "refunded"]
const shopProgram = fc.record({
  status: fc.option(fc.constantFrom(...STATUS), { nil: undefined }),
  total: fc.constantFrom(-5, 0, 40, 99.5),
  amount: fc.constantFrom(0, 20, 40, 55, 120),
})
const shopSource = (p, i) => [
  `customer ${word("C", i)} { email "c${i}@example.com" }`,
  `order ${word("O", i)} { for ${word("C", i)}; total ${p.total}${p.status ? `; status ${p.status}` : ""} }`,
  `refund ${word("F", i)} { of ${word("O", i)}; amount ${p.amount}; reason "r${i}" }`,
  "",
].join("\n")

/** Static verdicts per (rule, declaration) from checkOntology: False = a diagnostic of that rule in the declaration, Unknown = undecided, True = neither. */
function staticVerdicts(language, programs) {
  const r = checkOntology(language, programs)
  const rows = []
  for (const program of programs) for (const d of program.declarations) for (const rule of language.rules.filter((x) => x.on === d.type)) {
    const id = rule.kind === "action" ? `${rule.action}/${rule.code}` : rule.id
    const lastLine = program.source.slice(0, d.end).split("\n").length
    const failed = r.diagnostics.some((x) => x.rule === id && x.file === program.file && x.line >= d.line && x.line <= lastLine)
    const unknown = r.undecided.some((x) => x.rule === id && x.file === program.file && x.declaration === d.name)
    rows.push({ file: program.file, instance: d.name, type: d.type, rule: id, code: rule.code, static: failed ? "False" : unknown ? "Unknown" : "True" })
  }
  return rows
}

async function differential(name, root, sources) {
  const s = ontologyProject({ from: root })
  try {
    const loaded = await loadLanguage({ cwd: s.root })
    const files = Object.entries(sources).map(([file, text]) => (writeFileSync(join(s.root, file), text), file))
    const programs = files.map((file) => parse(loaded.language, sources[file], { file }))
    const rows = staticVerdicts(loaded.language, programs)
    const m = await materialize(loaded, files)
    assert.deepEqual(m.diagnostics.filter((d) => d.category === "error"), [], `${name}: the sampled programs lower cleanly`)
    // The driver imports every compiled program and decides each rule on each exported value at run time.
    const driver = [
      'import { compileDefinition } from "vibelang-lang"',
      'import { readDefinition } from "vibelang-lang-dsl/node"',
      'import { evaluateRules } from "vibelang-lang-ontology/runtime"',
      'const language = compileDefinition(readDefinition(new URL("./language.lang", import.meta.url)))',
      "const out = []",
      ...files.map((f, i) => `import * as m${i} from "./${f}.vibe"`),
      ...files.map((f, i) => `for (const [name, value] of Object.entries(m${i})) { const d = language.forms.find((x) => x.type === (${JSON.stringify(Object.fromEntries(programs[i].declarations.map((d) => [d.name, d.type])))})[name]); if (d) out.push({ file: ${JSON.stringify(f)}, instance: name, rules: evaluateRules(language, d.type, value) }) }`),
      "console.log(JSON.stringify(out))",
      "",
    ].join("\n")
    writeFileSync(join(s.root, "differential-driver.mjs"), driver)
    const project = projectConfig(s.root, "tsconfig.differential.json", [...files.map((f) => `${f}.vibe`), "src"])
    const r = runVibe(s.root, project, "differential-driver.mjs")
    assert.equal(r.code, 0, r.stderr)
    const runtime = JSON.parse(r.stdout)
    return rows.map((row) => {
      const hit = runtime.find((x) => x.file === row.file && x.instance === row.instance)?.rules.find((x) => x.rule === row.rule)
      return { language: name, ...row, runtime: hit === undefined ? "missing" : hit.holds ? "True" : "False" }
    })
  } finally {
    s.cleanup()
  }
}

test("static True/False equals the run-time guard on the compiled declaration (tweet and shopops)", { timeout: 600_000 }, async () => {
  const tweetSamples = fc.sample(tweetProgram, { seed: SEED, numRuns: 48 })
  const shopSamples = fc.sample(shopProgram, { seed: SEED, numRuns: 48 })
  const tweetSources = Object.fromEntries(Array.from({ length: 4 }, (_, f) => [`sampled-${f}.tweet`, tweetSamples.slice(f * 12, f * 12 + 12).map((p, i) => tweetSource(p, f * 12 + i)).join("\n")]))
  const shopSources = Object.fromEntries(Array.from({ length: 4 }, (_, f) => [`sampled-${f}.ops`, shopSamples.slice(f * 12, f * 12 + 12).map((p, i) => shopSource(p, f * 12 + i)).join("\n")]))
  const rows = [...await differential("tweet", tweetFixture(), tweetSources), ...await differential("shopops", fixture("shopops"), shopSources)]
  const decided = rows.filter((r) => r.static !== "Unknown")
  const disagreements = decided.filter((r) => r.static !== r.runtime)
  const summary = {
    seed: SEED, programs: { tweet: tweetSamples.length, shopops: shopSamples.length }, rows: rows.length,
    decided: decided.length, unknown: rows.length - decided.length,
    byVerdict: Object.fromEntries(["True", "False", "Unknown"].map((v) => [v, rows.filter((r) => r.static === v).length])),
    unknownRuntime: Object.fromEntries(["True", "False"].map((v) => [v, rows.filter((r) => r.static === "Unknown" && r.runtime === v).length])),
    disagreements, rowsDetail: rows,
  }
  if (process.env.LANG_KIT_ONTOLOGY_DIFF_OUT) writeFileSync(process.env.LANG_KIT_ONTOLOGY_DIFF_OUT, JSON.stringify(summary, null, 2))
  assert.ok(rows.every((r) => r.runtime !== "missing"), "every declaration was imported and decided at run time")
  assert.ok(summary.byVerdict.True > 20 && summary.byVerdict.False > 20, `both verdicts are exercised: ${JSON.stringify(summary.byVerdict)}`)
  for (const rule of ["FitsFormat", "publish/TW2201", "publish/TW2202", "publish/TW2203", "PositiveTotal", "refund/SO2101", "refund/SO2102"]) assert.ok(decided.some((r) => r.rule === rule), `${rule} is decided at least once`)
  assert.deepEqual(disagreements, [])
})
