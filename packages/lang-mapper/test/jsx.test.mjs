// Unit tests for packs/jsx and .vibex / // @vibe .tsx projection, < disambiguation, emit hook,
// compiler option cache keys, and full 11-pack composition.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { DEFAULT_COMPOSITION, Engine, loadComposition, loadPacks } from "vibelang-lang-dag"
import { checkComposition } from "../../lang-compose/src/index.mjs"
import { PACKS, packPath, parseFile } from "../../lang-compose/test/support.mjs"
import { virtualToOriginalSpan } from "vibelang-lang-lower"
import { createProjector } from "./parity.mjs"
import { emit } from "../../../packs/jsx/src/emit.ts"
import { isJsxVirtual, lower } from "../../../packs/jsx/src/lower.ts"

const here = fileURLToPath(new URL(".", import.meta.url))
const repo = join(here, "../../..")

test("jsx routing: .vibex and // @vibe .tsx map to .tsx; plain .tsx is not claimed", async () => {
  const project = await createProjector(DEFAULT_COMPOSITION)

  const vibex = project("/app/App.vibex", "export const App = () => <main>{1 |> % + 1}</main>\n")
  assert.equal(vibex.extension, ".tsx")
  assert.deepEqual(vibex.diagnostics, [])
  assert.match(vibex.text, /<main>\{\(\(\) => \{ const \$topic = 1; return \$topic \+ 1 \}\)\(\)\}<\/main>/)

  const vibeTsx = project("/app/App.tsx", "// @vibe\nexport const App = () => <main>{1 |> % + 1}</main>\n")
  assert.equal(vibeTsx.extension, ".tsx")
  assert.deepEqual(vibeTsx.diagnostics, [])
  assert.match(vibeTsx.text, /<main>\{\(\(\) => \{ const \$topic = 1; return \$topic \+ 1 \}\)\(\)\}<\/main>/)

  const plainTsx = project("/app/Plain.tsx", "export const App = () => <main>hello</main>\n")
  assert.equal(plainTsx, undefined)
})

test("jsx verbatim preservation: JSX text, attributes, entities, comments, and exact span mapping", async () => {
  const { composition } = loadComposition(DEFAULT_COMPOSITION)
  const engine = new Engine(composition, await loadPacks(composition))
  const source = [
    "export const Card = ({ n }: { n: number }) => (",
    "  <section data-kind=\"try\">",
    "    {/* try match effect in comment */}",
    "    <h1>try % match 1 |> 2</h1>",
    "    <p>{n |> % % 2}</p>",
    "  </section>",
    ")",
    "",
  ].join("\n")
  const p = engine.project("/app/Card.vibex", source)
  assert.equal(p.extension, ".tsx")
  assert.deepEqual(p.diagnostics, [])
  assert.ok(p.text.includes("<section data-kind=\"try\">"))
  assert.ok(p.text.includes("<h1>try % match 1 |> 2</h1>"))
  assert.match(p.text, /<p>\{\(\(\) => \{ const \$topic = n; return \$topic % 2 \}\)\(\)\}<\/p>/)
  const h1 = p.text.indexOf("<h1>try % match 1 |> 2</h1>")
  assert.deepEqual(
    virtualToOriginalSpan(p.segments, h1, h1 + 27),
    [source.indexOf("<h1>"), source.indexOf("<h1>") + 27, 0],
  )
})

test("jsx < disambiguation and VIP-39 clash rules", async () => {
  const project = await createProjector(DEFAULT_COMPOSITION)

  // VIP-39 #12: newline terminates `error Timeout` before `<App />`.
  const errJsx = project("/app/e.vibex", "error Timeout\nconst el = <App />\n")
  assert.deepEqual(errJsx.diagnostics, [])
  assert.match(errJsx.text, /class Timeout extends TaggedError\("Timeout"\)<\{\}> \{\}\nconst el = <App \/>/)

  // VIP-39 #17: `as number!! < 3` is comparison `<`, not generic `<...>` error type.
  const cmpBang = project("/app/b.vibex", "const ok = (v as number!!) < 3\nconst ok2 = v as number!! < 3\n")
  assert.deepEqual(cmpBang.diagnostics, [])
  assert.match(cmpBang.text, /Effect\.Effect<number, never, never> < 3/)

  // VIP-39 #15: `!!=` splits `!!` and `=`.
  const eqBang = project("/app/eq.vibex", "const p: User!!=src\n")
  assert.deepEqual(eqBang.diagnostics, [])
  assert.match(eqBang.text, /const p: Effect\.Effect<User, never, never>=src/)

  // JSX attributes named after VibeLang keywords (`fork`, `provide`) are untouched.
  const attrs = project("/app/attrs.vibex", "export const v = <Show fork provide=\"y\" />\n")
  assert.deepEqual(attrs.diagnostics, [])
  assert.ok(attrs.text.includes("<Show fork provide=\"y\" />"))
  assert.doesNotMatch(attrs.text, /\bfork\b.*from "vibelang-ts-mapper\/prelude"/)

  // VIP-39 #32 & #35: unbraced `task=effect {}` and `{service S {}}` are left unlowered for TS syntax errors.
  const badAttr = project("/app/bad1.vibex", "const x = <Box task=effect { return 1 } />\n")
  assert.ok(badAttr.text.includes("task=effect { return 1 }"))
  const badSvc = project("/app/bad2.vibex", "const x = <p>{service S {}}</p>\n")
  assert.ok(badSvc.text.includes("{service S {}}"))
})

test("jsx + inline module emits supplemental .tsx", async () => {
  const project = await createProjector(DEFAULT_COMPOSITION)
  const src = [
    "module ui {",
    "  export const Badge = () => <span>ok</span>",
    "}",
    "import { Badge } from ui",
    "export const Page = () => <Badge />",
    "",
  ].join("\n")
  const out = project("/app/page.vibex", src)
  assert.deepEqual(out.diagnostics, [])
  assert.equal(out.extension, ".tsx")
  assert.match(out.text, /import \{ Badge \} from "\.\/page\.vibex\.ui\.js"/)
  assert.equal(out.supplemental.length, 1)
  assert.equal(out.supplemental[0].extension, ".tsx")
  assert.match(out.supplemental[0].text, /export const Badge = \(\) => <span>ok<\/span>/)
})

test("jsx emit hook rewrites .vibex specifiers in .d.ts only (leaving .d.vibex.ts and .js untouched)", () => {
  assert.equal(typeof lower, "function")
  assert.equal(isJsxVirtual({ file: { virtualExtension: ".tsx" } }), true)
  assert.equal(isJsxVirtual({ file: { virtualExtension: ".ts" } }), false)

  const dts = emit({
    kind: "dts",
    fileName: "/app/index.vibe",
    outputFileName: "/app/dist/index.d.ts",
    text: `export { App } from "./App.vibex";\nimport type { Props } from './Card.vibex';\n`,
  })
  assert.equal(dts?.text, `export { App } from "./App.tsx";\nimport type { Props } from './Card.tsx';\n`)

  const sidecar = emit({
    kind: "dts",
    fileName: "/app/App.vibex",
    outputFileName: "/app/dist/App.d.vibex.ts",
    text: `export { App } from "./App.vibex";\n`,
  })
  assert.equal(sidecar, undefined)

  const js = emit({
    kind: "js",
    fileName: "/app/index.vibe",
    outputFileName: "/app/dist/index.js",
    text: `export { App } from "./App.vibex";\n`,
  })
  assert.equal(js, undefined)
})

test("jsx composes cleanly with all 11 packs and declares all JSX cache compilerOptions", () => {
  const parsed = PACKS.map(p => parseFile(packPath(p)))
  for (const r of parsed) assert.deepEqual(r.diagnostics, [])
  const result = checkComposition(parsed.map(r => r.document))
  assert.deepEqual(result.diagnostics, [])

  const pkg = JSON.parse(readFileSync(join(here, "../package.json"), "utf8"))
  for (const opt of ["jsx", "jsxFactory", "jsxFragmentFactory", "jsxImportSource", "reactNamespace"]) {
    assert.ok(pkg.typescript.contentMapper.compilerOptions.includes(opt), `missing compilerOption ${opt}`)
  }
})
