// The durable pack against the Go mapper's goldens (test/fixtures/durable and the corpus's durable cases). Until the
// effect pack lands, a golden whose `effect function call` body or A!E types the effect pack lowers is an accepted
// difference; the parts the durable pack writes are checked here on their own: every declaration's head (the
// constant, helper call, options and schemas, up to `function call(`), the reached-task thunks, the $handoff
// rewrites and the DUR diagnostics.
import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { codeMap, createProjector, normalizeGolden, parity } from "./parity.mjs"
import { DEFAULT_COMPOSITION, Engine, loadComposition, loadPacks } from "vibelang-lang-dag"
import { virtualToOriginalSpan } from "vibelang-lang-lower"

const here = fileURLToPath(new URL(".", import.meta.url))
const repo = join(here, "../../..")
const fixtures = join(here, "fixtures/durable")
const composition = join(here, "packs/vibe-durable/vibe.lang")

test("durable fixtures match the Go mapper byte for byte, except recorded differences", async () => {
  const accepted = JSON.parse(readFileSync(join(fixtures, "accepted.json"), "utf8"))
  const result = await parity({ composition, goldens: join(fixtures, "goldens"), root: join(fixtures, "app/src"), accepted, show: 0 })
  assert.deepEqual(result.failed, [])
  assert.equal(result.total, 16)
  assert.equal(result.matched, 16 - Object.keys(accepted).length)
})

/** The parts of a projection the durable pack writes, with the effect pack's spellings of `call` set aside. */
function durableParts(text) {
  const heads = [...text.matchAll(/^(?:export )?const \w+ = \$(?:task|workflow)\b.*$/gm)].map(([line]) => {
    const call = line.search(/(?:effect )?function call\(/)
    return call < 0 ? line : line.slice(0, call)
  })
  const thunks = [...text.matchAll(/\(\) => \[[^\]]*\], \(\): ReadonlyArray<unknown> => \[[^\]]*\]\)/g)].map(([m]) => m)
  const handoffs = [...text.matchAll(/\$handoff<\[[^\]]*\]>\([^)]*\)/g)].map(([m]) => m)
  return { heads, thunks, handoffs }
}

const durableDiagnostics = list => list.filter(d => d.code.startsWith("DUR")).map(d => `${d.code}@${d.start}+${d.length} ${d.message}`)

async function checkOwned(projectorPath, cases) {
  const project = await createProjector(projectorPath), codes = codeMap()
  for (const { input, golden } of cases) {
    const want = normalizeGolden(JSON.parse(readFileSync(golden, "utf8")), codes)
    const got = project(input, readFileSync(input, "utf8"))
    assert.deepEqual(durableParts(got.text), durableParts(want.text), input)
    assert.deepEqual(durableDiagnostics(got.diagnostics), durableDiagnostics(want.diagnostics), input)
  }
  return cases.length
}

test("the parts the durable pack writes match the Go mapper in every fixture", async () => {
  const names = readdirSync(join(fixtures, "app/src"))
  const n = await checkOwned(composition, names.map(name => ({ input: join(fixtures, "app/src", name), golden: join(fixtures, "goldens", `${name}.json`) })))
  assert.equal(n, 16)
})

test("the parts the durable pack writes match the Go mapper in every durable corpus case", async () => {
  const accepted = JSON.parse(readFileSync(join(repo, "packs/durable/parity-accepted.json"), "utf8"))
  const n = await checkOwned(DEFAULT_COMPOSITION, Object.keys(accepted).map(rel => ({ input: join(repo, rel), golden: join(repo, "artifacts/plugin-arch/goldens", `${rel}.json`) })))
  assert.equal(n, 26)
})

test("declaration names, options, `effect call`, parameters and bodies map verbatim", async () => {
  const { composition: c } = loadComposition(composition)
  const engine = new Engine(c, await loadPacks(c))
  const source = "export task Fetch {\n  static readonly key = \"app/Fetch\"\n  effect call(repo: string): number!string { return repo.length }\n  static readonly tier = \"sealed\"\n}\n"
  const p = engine.project(join(fixtures, "app/src/exact.vibe"), source)
  const span = (text, nth = 0) => {
    let at = -1
    for (let i = 0; i <= nth; i++) at = p.text.indexOf(text, at + 1)
    return virtualToOriginalSpan(p.segments, at, at + text.length)
  }
  const at = text => [source.indexOf(text), source.indexOf(text) + text.length, 0]
  assert.match(p.text, /export const Fetch = \$task<\(repo: string\) => Effect\.Effect<number, string, never>>\(\)\("Fetch", \{ key: "app\/Fetch", tier: "sealed" \}/)
  assert.deepEqual(span("Fetch"), at("Fetch"))
  assert.deepEqual(span("key"), at("key"))
  assert.deepEqual(span("\"app/Fetch\""), at("\"app/Fetch\""))
  assert.deepEqual(span("tier"), at("tier"), "an option written after `effect call` moves before it, still mapped")
  assert.deepEqual(span("effect"), at("effect"))
  assert.deepEqual(span("call(repo: string)"), at("call(repo: string)"))
  assert.deepEqual(span("{ return repo.length }"), at("{ return repo.length }"))
})

test("durable helpers are hygienic prelude imports; a workflow's $Handoff is a type import", async () => {
  const { composition: c } = loadComposition(composition)
  const engine = new Engine(c, await loadPacks(c))
  const source = "const $task = 1\nworkflow W { effect call(n: number): number!never { return W.to(n) } }\ntask T { effect call(): void!never }\n"
  const p = engine.project(join(fixtures, "app/src/hygiene.vibe"), source)
  assert.match(p.text.split("\n")[0], /type \$Handoff, .*\$task as \$task_1/)
  assert.match(p.text, /const T = \$task_1<\(\) => Effect\.Effect<void, never, never>>\(\)\("T"/)
  assert.match(p.text, /\$handoff<\[number\]>\("W", n\)/)
})
