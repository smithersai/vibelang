// Source maps (design 7.3, 7.4): VLQ codec, the `.<ext> -> .vibe` map, and composition with the compiler's map.
import assert from "node:assert/strict"
import { SourceMap } from "node:module"
import { test } from "node:test"
import fc from "fast-check"
import { composeSourceMaps, decodeMappings, encodeMappings, lower, sourceMap } from "../src/index.mjs"
import { tweet } from "./support.mjs"

test("encodeMappings and decodeMappings round-trip, including negative deltas and empty lines", () => {
  const lines = [[[0, 0, 0, 0], [5, 0, 2, 10]], [], [[3, 0, 1, 0], [400, 0, 0, 3, 0]]]
  assert.deepEqual(decodeMappings(encodeMappings(lines)), lines)
  assert.equal(encodeMappings([[[0, 0, 0, 0]]]), "AAAA")
  fc.assert(fc.property(fc.array(fc.array(fc.tuple(fc.nat(5000), fc.constant(0), fc.nat(5000), fc.nat(5000)), { maxLength: 5 }).map((l) => l.sort((a, b) => a[0] - b[0])), { minLength: 1, maxLength: 6 }), (input) => {
    assert.deepEqual(decodeMappings(encodeMappings(input)), input)
  }), { seed: 7, numRuns: 300 })
})

test("sourceMap: a kind-0 run maps its start and every line start; a kind-1 token its start and end", () => {
  const source = "const a = 1\nvoice Will { about \"x\" }\nconst b = 2\n"
  const l = lower(tweet, source)
  const map = sourceMap(l, { file: "x.tweet.vibe", source: "x.tweet" })
  assert.deepEqual([map.version, map.file, map.sources, map.sourcesContent], [3, "x.tweet.vibe", ["x.tweet"], [source]])
  const node = new SourceMap(map)
  const host = node.findEntry(0, l.preludeLength)
  assert.deepEqual([host.originalLine, host.originalColumn], [0, 0])
  const line3 = node.findEntry(2, 0)
  assert.deepEqual([line3.originalLine, line3.originalColumn], [2, 0])
  const name = node.findEntry(1, l.code.split("\n")[1].indexOf("Will"))
  assert.deepEqual([name.originalLine, name.originalColumn], [1, 6])
})

test("composeSourceMaps: a kind-0 run keeps the column, so line 1 behind the prelude gives the source column", () => {
  const source = "failHere(\"boom\")\n"
  const l = lower(tweet, `${source}voice A { about "x" }\n`)
  const inner = sourceMap(l, { file: "x.tweet.vibe", source: "x.tweet" })
  // The compiler's map: JS line 0 is the .vibe line 0 shifted right by 3 (as an emitted `"use strict";`-free prefix would).
  const outer = { version: 3, sources: ["x.tweet.vibe"], names: [], mappings: encodeMappings([[[0, 0, 0, l.preludeLength], [3 + 9, 0, 0, l.preludeLength + 9]], [[0, 0, 1, 0]]]) }
  const composed = new SourceMap(composeSourceMaps(outer, inner))
  const at = composed.findEntry(0, 3 + 9)
  assert.deepEqual([at.originalSource, at.originalLine, at.originalColumn], ["x.tweet", 0, 9])
  const start = composed.findEntry(0, 0)
  assert.deepEqual([start.originalLine, start.originalColumn], [0, 0])
})

test("composeSourceMaps: a kind-1 token maps to the token, not past it", () => {
  const inner = { version: 3, sources: ["x.tweet"], names: [], mappings: encodeMappings([[[10, 0, 0, 2], [14, 0, 0, 7]]]) }
  const outer = { version: 3, sources: ["x.tweet.vibe"], names: [], mappings: encodeMappings([[[0, 0, 0, 12]]]) }
  const [[seg]] = decodeMappings(composeSourceMaps(outer, inner).mappings)
  assert.deepEqual(seg, [0, 0, 0, 2])
})

test("composeSourceMaps: unmapped positions stay unmapped", () => {
  const inner = { version: 3, sources: ["x.tweet"], names: [], mappings: encodeMappings([[], [[0, 0, 1, 0]]]) }
  const outer = { version: 3, sources: ["x.tweet.vibe"], names: [], mappings: encodeMappings([[[0, 0, 0, 4]], [[2, 0, 1, 2]]]) }
  assert.deepEqual(decodeMappings(composeSourceMaps(outer, inner).mappings), [[[0]], [[2, 0, 1, 2]]])
})
