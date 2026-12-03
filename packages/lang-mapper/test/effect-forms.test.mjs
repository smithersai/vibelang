// The effect pack's forms table (packs/effect/data/forms.json, packs/effect/src/forms): the committed data matches
// its sources, it holds the Go table's every entry, it loads lazily and once, and EK9203 (D282, D296) follows the
// Go mapper's plain-contract check.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const here = fileURLToPath(new URL(".", import.meta.url))
const repo = join(here, "../../..")
const generator = join(repo, "packs/effect/tools/forms-data.mjs")

test("forms.json is what forms-data.mjs generates from the Go mapper's sources", () => {
  assert.match(execFileSync(process.execPath, [generator, "--check"], { encoding: "utf8" }), /up to date/)
})

test("the table answers every key, alias and value of forms_table.jsonl as forms.go reads them", async () => {
  const { formsTable } = await import("../../../packs/effect/src/forms/table.ts")
  const table = formsTable()
  const lines = readFileSync(join(repo, "typescript/tsc/internal/vibelangmapper/forms_table.jsonl"), "utf8").split("\n").filter(Boolean).slice(1)
  let keys = 0
  for (const line of lines) {
    const entry = JSON.parse(line)
    if (entry.key) {
      keys++
      const found = table.lookup(entry.key)
      assert.equal(found?.key, entry.key)
      assert.equal(found.sigs.length, entry.sigs.length, entry.key)
      const n = s => `${s.min}${s.max !== s.min ? "-" + s.max : ""}${s.rest ? "+" : ""}`
      assert.deepEqual(found.sigs.map(n), entry.sigs.map(s => s.n), entry.key)
    } else if (entry.value) assert.equal(table.valueModule(entry.value), entry.module, entry.value)
  }
  assert.equal(keys, 10077)
  assert.equal(table.canonical("effect#Effect.forEach"), "effect/Effect#forEach")
  assert.equal(table.builtin("JSON.parse"), "SyntaxError")
  assert.equal(table.builtin("Math.max"), "")
  assert.ok(table.methodReceivers("map").some(m => m.receiver === "lib/Array"))
})

test("the table loads on the first plain contract that needs it, once", () => {
  const script = `
    import { join } from "node:path"
    import { DEFAULT_COMPOSITION, Engine, loadComposition, loadPacks } from "vibelang-lang-dag"
    import { formsTableLoads } from ${JSON.stringify(join(repo, "packs/effect/src/forms/table.ts"))}
    const { composition } = loadComposition(DEFAULT_COMPOSITION)
    const engine = new Engine(composition, await loadPacks(composition))
    const file = ${JSON.stringify(join(here, "fixtures/effect/app/src/case.vibe"))}
    const codes = text => engine.project(file, text).diagnostics.map(d => d.code)
    const out = [formsTableLoads()]
    codes("export effect function f() { try Console.log(1) }\\n")
    out.push(formsTableLoads())
    out.push(codes("export const g = (): number => {\\n  Effect.succeed(1)\\n  return 1\\n}\\n"), formsTableLoads())
    codes("export const h = (): number => {\\n  Effect.succeed(2)\\n  return 2\\n}\\n")
    out.push(formsTableLoads())
    console.log(JSON.stringify(out))`
  const out = execFileSync(process.execPath, ["--input-type=module", "-e", script], { cwd: here, encoding: "utf8" })
  assert.deepEqual(JSON.parse(out), [0, 0, [9203], 1, 1])
})

test("EK9203 follows the forms table, held programs, services and JavaScript generators", async () => {
  const { DEFAULT_COMPOSITION, Engine, loadComposition, loadPacks } = await import("vibelang-lang-dag")
  const { composition } = loadComposition(DEFAULT_COMPOSITION)
  const engine = new Engine(composition, await loadPacks(composition))
  const file = join(here, "fixtures/effect/app/src/case.vibe")
  const plain = text => engine.project(file, text).diagnostics.filter(d => d.code === 9203).map(d => text.slice(d.start, d.start + d.length))
  // A table function that returns an Effect runs one; a pure one, or a JSON.parse whose failure is shipped, does not.
  assert.deepEqual(plain("export const f = (): number => {\n  Effect.succeed(1)\n  Effect.runSync(Effect.void)\n  return 1\n}\n"), ["Effect.succeed(1)"])
  assert.deepEqual(plain("export function f(s: string): number { return JSON.parse(s) + Math.max(1, 2) }\n"), [])
  // A declared Effect const and an Effect-typed field hold their program (D269, D265): building it runs nothing.
  assert.deepEqual(plain("interface F { follow: never!! }\nexport const f = (): F => {\n  const p: never!! = Effect.never\n  return { follow: Effect.never }\n}\n"), [])
  // The first escaping throw ends the check, as the mapper's walk does; a caught one stays inside.
  assert.deepEqual(plain("export function f(x: number): number {\n  try { throw new Error(\"a\") } catch {}\n  if (x) throw new Error(\"b\")\n  throw new Error(\"c\")\n}\n"), ["throw new Error(\"b\")"])
  // A member of a service this file declares reads the service.
  assert.deepEqual(plain("service Db { get(): number }\nexport function f(): number {\n  Db.get()\n  return 1\n}\n"), ["Db.get()"])
  // A generator with a JavaScript iterator annotation cannot throw (D296); an async one rejects.
  assert.deepEqual(plain("export function* f(): Generator<number> { throw new Error(\"x\") }\nexport async function* g(): AsyncGenerator<number> { throw new Error(\"y\") }\n"),
    ["throw new Error(\"x\")", "throw new Error(\"y\")"])
})
