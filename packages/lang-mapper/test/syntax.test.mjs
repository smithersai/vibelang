// Unit tests for packs/syntax: Hack pipe (`|>`, `%`, SX2301), inline `module` declarations (SX4001-SX4009,
// canonical injective encoding, supplemental virtual files), emit hook, and SX4402 check hook preservation.
import assert from "node:assert/strict"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { DEFAULT_COMPOSITION, Engine, loadComposition, loadPacks } from "vibelang-lang-dag"
import { virtualToOriginalSpan } from "vibelang-lang-lower"
import { createProjector } from "./parity.mjs"
import { emit, encodeModuleName, moduleFileSuffix, moduleSpecifier } from "../../../packs/syntax/src/emit.ts"
import { check } from "../../../packs/syntax/src/check.ts"

const here = fileURLToPath(new URL(".", import.meta.url))
const repo = join(here, "../../..")

async function makeProject() {
  return createProjector(DEFAULT_COMPOSITION)
}

test("syntax pipe: plain, chained, nested, modulo disambiguation, and D272 curried stage", async () => {
  const project = await makeProject()
  const src = [
    "export const a = 1 |> % + 1",
    "export const b = 10 |> % % 3 |> % * 2",
    "export const c = 2 |> (3 |> % + 1) + %",
    "export const d = arr |> map(fn)(%)",
    "",
  ].join("\n")
  const out = project("/app/pipe.vibe", src)
  assert.deepEqual(out.diagnostics, [])
  assert.match(out.text, /const a = \(\(\) => \{ const \$topic = 1; return \$topic \+ 1 \}\)\(\)/)
  assert.match(out.text, /const \$topic_1 = \(\(\) => \{ const \$topic_2 = 10; return \$topic_2 % 3 \}\)\(\); return \$topic_1 \* 2/)
  assert.match(out.text, /const d = \(arr\)\.pipe\(map\(fn\)\)/)
})

test("syntax pipe: effect context lowers via $run/$gen, handles try/catch/producers, and guards ASI", async () => {
  const project = await makeProject()
  const src = [
    "import { Effect } from \"effect\"",
    "export effect function run(n: number) {",
    "  const a = n |> try Effect.succeed(% + 1)",
    "  n |> try Effect.succeed(%)",
    "  const b = Effect.fail(\"e\") |> % catch (e) => e.length |> % + 1",
    "  return a + b",
    "}",
    "export effect function* stream() {",
    "  const v = 1 |> try Effect.succeed(% + 1)",
    "  yield v",
    "}",
    "",
  ].join("\n")
  const out = project("/app/effect-pipe.vibe", src)
  assert.deepEqual(out.diagnostics, [])
  assert.match(out.text, /const a = \(yield\* \$run\(\$gen\(function\* \(\) \{ const \$topic = n; return/)
  assert.match(out.text, /\n  ;\(yield\* \$run\(\$gen\(function\* \(\) \{ const \$topic_1 = n;/)
  assert.match(out.text, /\$catch/)
  // Producer pipe must NOT wrap synthesized `yield* $run(...)` in `$delegate`.
  assert.doesNotMatch(out.text, /\$delegate\(\$run/)
})

test("syntax pipe: SX2301 diagnostics for missing topic, stray topic, and unparenthesized bodies", async () => {
  const project = await makeProject()

  const missing = project("/app/missing.vibe", "export const x = 1 |> 2\n")
  assert.deepEqual(missing.diagnostics.map(d => d.code), ["SX2301"])
  assert.match(missing.diagnostics[0].message, /must use its topic/)

  const stray = project("/app/stray.vibe", "export const x = % + 1\n")
  assert.deepEqual(stray.diagnostics.map(d => d.code), ["SX2301"])
  assert.match(stray.diagnostics[0].message, /only appear inside a pipe body/)

  const arrow = project("/app/arrow.vibe", "export const x = 1 |> () => %\nexport const y = 1 |> () => 2 |> % + 1\n")
  assert.deepEqual(arrow.diagnostics.map(d => d.code), ["SX2301", "SX2301"])
  assert.match(arrow.diagnostics[0].message, /arrow cannot stand unparenthesized/)

  const cond = project("/app/cond.vibe", "export const x = 1 |> % + 1 ? 2 : 3\nexport const y = 1 |> % ? 2 : 3\n")
  assert.deepEqual(cond.diagnostics.map(d => d.code), ["SX2301", "SX2301"])
  assert.match(cond.diagnostics[0].message, /conditional cannot stand unparenthesized/)

  const assign = project("/app/assign.vibe", "let a = 0\nexport const x = 1 |> a = %\n")
  assert.deepEqual(assign.diagnostics.map(d => d.code), ["SX2301"])
  assert.match(assign.diagnostics[0].message, /assignment cannot stand unparenthesized/)
})

test("syntax module: canonical injective filename encoding matches VIP-40", () => {
  assert.equal(encodeModuleName("helpers"), "helpers")
  assert.equal(encodeModuleName("Text"), "-54-ext")
  assert.equal(encodeModuleName("a_b"), "a_b")
  assert.equal(encodeModuleName("$x"), "-24-x")
  assert.equal(encodeModuleName("Über"), "-dc-ber")
  assert.equal(moduleFileSuffix("helpers", false), ".helpers.ts")
  assert.equal(moduleFileSuffix("Text", true), ".-54-ext.tsx")
  assert.equal(moduleSpecifier("main.vibe", "helpers"), "./main.vibe.helpers.js")
  assert.equal(moduleSpecifier("main.vibex", "helpers"), "./main.vibex.helpers.js")
})

test("syntax module: top-level inline module lowers, rewrites specifiers, and emits supplemental .ts", async () => {
  const project = await makeProject()
  const src = [
    "module helpers {",
    "  export const double = (n: number) => n * 2",
    "}",
    "module plain {",
    "  const internal = 42",
    "}",
    "import { double } from helpers",
    "export const out = double(21)",
    "",
  ].join("\n")
  const out = project("/app/main.vibe", src)
  assert.deepEqual(out.diagnostics, [])
  // Main virtual erases inline module declarations and rewrites identifier specifier.
  assert.doesNotMatch(out.text, /\bmodule helpers\b/)
  assert.match(out.text, /import \{ double \} from "\.\/main\.vibe\.helpers\.js"/)
  // Line count preserved in main virtual (accounting for prelude line).
  assert.equal(out.text.split("\n").length, src.split("\n").length + 1)
  // Two supplemental virtual .ts files emitted; `plain` gets `export {}` external-module marker.
  assert.equal(out.supplemental.length, 2)
  assert.equal(out.supplemental[0].extension, ".ts")
  assert.match(out.supplemental[0].text, /export const double = \(n: number\) => n \* 2/)
  assert.doesNotMatch(out.supplemental[0].text, /\nexport \{\}$/)
  assert.match(out.supplemental[1].text, /const internal = 42/)
  assert.match(out.supplemental[1].text, /\nexport \{\}$/)
})

test("syntax module: SX4001-SX4009 diagnostics and non-declaration identifier positions", async () => {
  const project = await makeProject()

  assert.deepEqual(project("/a.vibe", "function f() { module inner { export const x = 1 } }\n").diagnostics.map(d => d.code), ["SX4001"])
  assert.deepEqual(project("/a.vibe", "export module m { export const x = 1 }\n").diagnostics.map(d => d.code), ["SX4002"])
  assert.deepEqual(project("/a.vibe", "export default module { export const x = 1 }\n").diagnostics.map(d => d.code), ["SX4002"])
  assert.deepEqual(project("/a.vibe", "module { export const x = 1 }\n").diagnostics.map(d => d.code), ["SX4003"])
  assert.deepEqual(project("/a.vibe", "const x = module { export const n = 1 }\n").diagnostics.map(d => d.code), ["SX4003"])
  assert.deepEqual(project("/a.vibe", "module m { export const x = 1 }\nexport const v = m\n").diagnostics.map(d => d.code), ["SX4004"])
  assert.deepEqual(project("/a.vibe", "module m { export const x = 1 }\nmodule m { export const y = 2 }\n").diagnostics.map(d => d.code), ["SX4005"])
  assert.deepEqual(project("/a.vibe", "module m { export const x = 1 }\nconst m = 1\n").diagnostics.map(d => d.code), ["SX4005"])
  assert.deepEqual(project("/a.vibe", "import { x } from missing\n").diagnostics.map(d => d.code), ["SX4006"])
  assert.deepEqual(project("/a.vibe", "module m { export const x = 1 }\nimport { x } from m with { type: \"json\" }\n").diagnostics.map(d => d.code), ["SX4006"])
  assert.deepEqual(project("/a.vibe", "module a { export const x = 1 }\nmodule b { import { x } from a; export const y = x }\n").diagnostics.map(d => d.code), ["SX4007"])
  assert.deepEqual(project("/a.vibe", "module m { export = 1 }\n").diagnostics.map(d => d.code), ["SX4008"])
  assert.deepEqual(project("/a.vibe", "module m { export const u = import.meta.url }\n").diagnostics.map(d => d.code), ["SX4009"])

  // `module` stays an identifier in non-declaration positions and legacy namespace forms pass through.
  const ok = project("/ok.vibe", [
    "function f(module: unknown) {",
    "  const a = module as { x: number }",
    "  const b = module satisfies unknown",
    "  return [a, b]",
    "}",
    "module A.B {}",
    "declare module C {}",
    "",
  ].join("\n"))
  assert.deepEqual(ok.diagnostics.filter(d => d.code.startsWith("SX")), [])
  assert.match(ok.text, /module A\.B \{\}/)
  assert.match(ok.text, /declare module C \{\}/)

  // Inline modules are ignored in `// @vibe` `.ts` files.
  const tsDirective = project("/ok.ts", "// @vibe\nexport const x = 1 |> % + 1\n")
  assert.deepEqual(tsDirective.diagnostics, [])
  assert.match(tsDirective.text, /const \$topic = 1; return \$topic \+ 1/)
})

test("syntax emit and check hooks: .jsx specifier rewrite and SX4402 preservation", () => {
  const jsxEmit = emit({
    kind: "js",
    fileName: "/app/main.vibex",
    outputFileName: "/app/dist/main.jsx",
    text: `import { View } from "./main.vibex.view.js";\nexport const App = () => <View />;\n`,
  })
  assert.equal(jsxEmit?.text, `import { View } from "./main.vibex.view.jsx";\nexport const App = () => <View />;\n`)

  const jsEmit = emit({
    kind: "js",
    fileName: "/app/main.vibex",
    outputFileName: "/app/dist/main.js",
    text: `import { View } from "./main.vibex.view.js";\n`,
  })
  assert.equal(jsEmit, undefined)

  // Existing packs/syntax/src/check.ts (SX4402) remains intact.
  assert.equal(typeof check, "function")
})

test("syntax pipe preserves span mapping back to original source", async () => {
  const { composition } = loadComposition(DEFAULT_COMPOSITION)
  const engine = new Engine(composition, await loadPacks(composition))
  const source = "export const total = value |> compute(%)\n"
  const p = engine.project(join(repo, "app/span.vibe"), source)
  const idx = p.text.indexOf("compute(")
  assert.ok(idx >= 0)
  assert.deepEqual(
    virtualToOriginalSpan(p.segments, idx, idx + "compute".length),
    [source.indexOf("compute"), source.indexOf("compute") + "compute".length, 0],
  )
})
