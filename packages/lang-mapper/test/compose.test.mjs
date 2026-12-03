// Composing VibeLang without the durable pack, the proofs pack or both: the composition compiles, every other
// pack still lowers, and the syntax of a pack left out is passed through unlowered and verbatim-mapped, so
// TypeScript's own syntax error lands on it in the source (every durable and proof form is a TypeScript syntax
// error) instead of a hook failure or a crash. The default composition lowers both.
import assert from "node:assert/strict"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import ts from "typescript"
import { CodeEditCollision, CodeHookFailure, virtualToOriginalSpan } from "vibelang-lang-lower"
import { DEFAULT_COMPOSITION, Engine, loadComposition, loadPacks } from "vibelang-lang-dag"

const here = fileURLToPath(new URL(".", import.meta.url))
const source = [
  "brand UserId = string",
  "task Fetch {",
  "  effect call(id: string): number!string",
  "}",
  "theorem idStable(id: string) {",
  "  assert(id === id)",
  "}",
  "export function f(n: number): number {",
  "  proof { assert(n === n) }",
  "  return n",
  "}",
  "",
].join("\n")
const line = text => source.slice(0, source.indexOf(text)).split("\n").length

async function project(path) {
  const { composition } = loadComposition(path)
  const engine = new Engine(composition, await loadPacks(composition))
  return { composition, p: engine.project(join(here, "fixtures/durable/app/src/compose.vibe"), source) }
}

/** TypeScript's syntax errors in the projection, as source lines. */
function syntaxErrorLines(p) {
  const { diagnostics } = ts.transpileModule(p.text, { reportDiagnostics: true, compilerOptions: { target: ts.ScriptTarget.ESNext } })
  return [...new Set(diagnostics.map(d => {
    const [start] = virtualToOriginalSpan(p.segments, d.start, d.start + (d.length ?? 0))
    return source.slice(0, start).split("\n").length
  }))]
}

const cases = [
  { name: "vibelang", path: DEFAULT_COMPOSITION, durable: true, proofs: true },
  { name: "without durable", path: join(here, "packs/vibe-no-durable/vibelang.lang"), durable: false, proofs: true },
  { name: "without proofs", path: join(here, "packs/vibe-no-proofs/vibelang.lang"), durable: true, proofs: false },
  { name: "without durable and proofs", path: join(here, "packs/vibe-core/vibelang.lang"), durable: false, proofs: false },
]

for (const c of cases) {
  test(`VibeLang ${c.name}: composes, lowers what it composes, and leaves the rest to TypeScript's syntax errors`, async () => {
    const { composition, p } = await project(c.path)
    assert.equal(!!composition.languages.durable, c.durable)
    assert.equal(!!composition.languages.proofs, c.proofs)
    assert.deepEqual(p.diagnostics.filter(d => d.code === CodeHookFailure || d.code === CodeEditCollision), [])
    assert.match(p.text, /const UserId = /, "brand still lowers")
    assert.equal(p.text.includes("const Fetch = $task"), c.durable)
    assert.equal(p.text.includes("theorem idStable"), !c.proofs)
    assert.equal(p.supplemental.length, c.proofs ? 1 : 0)
    const errors = syntaxErrorLines(p)
    assert.equal(errors.includes(line("task Fetch")), !c.durable, `a TypeScript syntax error at task Fetch: ${errors}`)
    assert.equal(errors.includes(line("theorem idStable")), !c.proofs, `a TypeScript syntax error at theorem: ${errors}`)
    assert.equal(errors.includes(line("proof {")), !c.proofs, `a TypeScript syntax error at proof: ${errors}`)
    // Without durable the declaration's head stays verbatim; the effect pack still lowers the effect syntax inside it.
    if (!c.durable) assert.ok(p.text.includes("task Fetch {\n"), "verbatim")
  })
}
