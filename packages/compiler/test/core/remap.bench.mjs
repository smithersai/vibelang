// Run with node test/core/remap.bench.mjs. Double edits and mappings together.
import assert from "node:assert/strict"
import { resolve } from "node:path"
import { encode } from "@jridgewell/sourcemap-codec"
import { transformSource } from "../../core/index.mjs"
import { remapOutput } from "../../core/source-maps.mjs"

for (const lines of [500, 1000, 2000, 4000, 8000]) {
  const original = "N k=1\n".repeat(lines)
  const edits = Array.from({ length: lines }, (_, i) => ({ start: i * 6, end: i * 6 + 1, text: "let" }))
  const fileName = resolve("abc.vibe")
  const projection = transformSource(fileName, original, [{ plugin: { transform: () => ({ edits }) } }])
  let lookups = 0
  const file = { fileName, original, ...projection, originalPosition(offset) {
    lookups++
    return projection.originalPosition(offset)
  } }
  const files = new Map([[fileName + ".ts", file]])
  const mappings = encode(Array.from({ length: lines }, (_, i) => [0, 4, 5, 6, 7].map(j => [j, 0, i, j])))
  const text = JSON.stringify({ version: 3, sources: ["abc.vibe.ts"], names: [], mappings })
  const run = () => remapOutput(resolve("abc.vibe.js.map"), text, files)
  run()
  assert.equal(lookups, 5 * lines, "one projection per source map segment")
  file.hasEdits = false
  lookups = 0
  run()
  assert.equal(lookups, 0, "an unedited file needs no projection")
  file.hasEdits = true
  const times = Array.from({ length: 3 }, () => {
    const start = performance.now()
    run()
    return performance.now() - start
  })
  // Odd stride visits non-adjacent lines in every fixture size. Exercise both
  // directions and the copied-span check separately from map encoding.
  const offsets = Array.from({ length: lines }, (_, i) => (i * 137) % lines)
  const project = () => {
    let checksum = 0
    for (const i of offsets) {
      const authored = i * 6 + 2
      const generated = projection.generatedPosition(authored)
      if (projection.isEditableSpan(generated, 1)) checksum += projection.originalPosition(generated)
    }
    return checksum
  }
  const expected = 3 * lines * (lines - 1) + 2 * lines
  assert.equal(project(), expected)
  const probes = Array.from({ length: 5 }, () => {
    const start = performance.now()
    const total = project()
    const elapsed = performance.now() - start
    assert.equal(total, expected)
    return elapsed
  })
  const median = values => values.sort((a, b) => a - b)[Math.floor(values.length / 2)].toFixed(2)
  console.log(lines, "lines, median ms", median(times), "random-access projections ms", median(probes))
}
