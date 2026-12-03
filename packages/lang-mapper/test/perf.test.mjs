// Projection cost grows near-linearly with file size: brand declarations, `is` narrowing, two stages
// (brand -> prelude stand-in, which builds the host AST) and spanmap composition, at 1x, 4x and 16x.
import assert from "node:assert/strict"
import { join } from "node:path"
import { test } from "node:test"
import { performance } from "node:perf_hooks"
import { fileURLToPath } from "node:url"
import { loadComposition } from "vibelang-lang-dag"
import { Engine, loadPacks } from "vibelang-lang-dag"

const here = fileURLToPath(new URL(".", import.meta.url))

test("projection time per byte stays flat from 1x to 16x", async () => {
  const { composition } = loadComposition(join(here, "packs/vibe-prelude/vibe.lang"))
  const engine = new Engine(composition, await loadPacks(composition))
  const unit = (i) => `brand P${i} = number where (n) => n > ${i}\nexport function f${i}(xs: number[]) {\n  // brand Fake = string in a comment\n  return xs.filter((n) => n is P${i}).map(n => \`\${n}\`)\n}\n`
  const file = (copies) => Array.from({ length: copies }, (_, i) => unit(i)).join("")
  const fileName = join(here, "fixtures/brand/app/src/perf.vibe")
  const measure = (text) => {
    let min = Infinity
    for (let i = 0; i < 5; i++) { const t = performance.now(); engine.project(fileName, text); min = Math.min(min, performance.now() - t) }
    return min / text.length
  }
  const base = 100
  measure(file(base)) // warm up
  const perByte = [1, 4, 16].map(k => measure(file(base * k)))
  const ratio = perByte[2] / perByte[0]
  console.log(`ns/byte at 1x, 4x, 16x: ${perByte.map(v => (v * 1e6).toFixed(0)).join(", ")} (16x/1x = ${ratio.toFixed(2)})`)
  assert.ok(ratio < 3, `superlinear projection: per-byte cost grew ${ratio.toFixed(2)}x`)
})
