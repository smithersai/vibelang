// Run with node test/core/remap.bench.mjs. Double edits and mappings together.
import { resolve } from "node:path"
import { encode } from "@jridgewell/sourcemap-codec"
import { transformSource } from "../../core/index.mjs"
import { remapOutput } from "../../core/source-maps.mjs"

for (const lines of [500, 1000, 2000, 4000, 8000]) {
  const original = "N k=1\n".repeat(lines)
  const edits = Array.from({ length: lines }, (_, i) => ({ start: i * 6, end: i * 6 + 1, text: "let" }))
  const fileName = resolve("abc.vibe")
  const projection = transformSource(fileName, original, [{ plugin: { transform: () => ({ edits }) } }])
  const files = new Map([[fileName + ".ts", { fileName, original, ...projection }]])
  const mappings = encode(Array.from({ length: lines }, (_, i) => [0, 4, 5, 6, 7].map(j => [j, 0, i, j])))
  const text = JSON.stringify({ version: 3, sources: ["abc.vibe.ts"], names: [], mappings })
  const run = () => remapOutput(resolve("abc.vibe.js.map"), text, files)
  run()
  const times = Array.from({ length: 3 }, () => {
    const start = performance.now()
    run()
    return performance.now() - start
  })
  console.log(lines, "lines, median ms", times.sort((a, b) => a - b)[1].toFixed(2))
}
