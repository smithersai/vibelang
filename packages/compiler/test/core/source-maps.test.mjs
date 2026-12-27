import assert from "node:assert/strict"
import { resolve } from "node:path"
import { test } from "node:test"
import { decode, encode } from "@jridgewell/sourcemap-codec"
import ts from "typescript"
import { transformSource } from "../../core/index.mjs"
import { remapOutput } from "../../core/source-maps.mjs"

function makeFile(filePath, original, edits) {
  const fileName = resolve(filePath)
  const projection = transformSource(fileName, original, edits.length ? [{ plugin: { name: "test", transform: () => ({ edits }) } }] : [])
  return { virtual: fileName.endsWith(".vibe") ? fileName + ".ts" : fileName, entry: { fileName, original, ...projection } }
}

test("remapOutput preserves distinct files with identical basenames under a remote sourceRoot", () => {
  const originalA = "A\nexport const alpha = 1\n"
  const originalB = "B\nexport const beta = 2\n"
  const fileA = makeFile("src/a/index.vibe", originalA, [{ start: 0, end: 1, text: "/* a1\na2\na3 */" }])
  const fileB = makeFile("src/b/index.vibe", originalB, [{ start: 0, end: 1, text: "/* b1 */" }])
  const files = new Map([
    [fileA.virtual, fileA.entry],
    [fileB.virtual, fileB.entry]
  ])
  const emittedSources = [{ fileName: fileA.virtual }, { fileName: fileB.virtual }]
  // Line 3 col 13 in fileA generated is "alpha" (authored line 1 col 13).
  // Line 1 col 13 in fileB generated is "beta" (authored line 1 col 13).
  const mappings = encode([
    [[0, 0, 3, 13]],
    [[0, 1, 1, 13]]
  ])
  const input = JSON.stringify({
    version: 3,
    sourceRoot: "https://cdn.example/project/",
    sources: ["src/a/index.vibe.ts", "src/b/index.vibe.ts"],
    sourcesContent: [fileA.entry.source, fileB.entry.source],
    names: [],
    mappings
  })
  const remapped = JSON.parse(remapOutput(resolve("dist/bundle.js.map"), input, files, emittedSources))
  assert.deepEqual(remapped.sources, ["src/a/index.vibe", "src/b/index.vibe"])
  assert.deepEqual(remapped.sourcesContent, [originalA, originalB])
  const lines = decode(remapped.mappings)
  assert.deepEqual(lines[0][0], [0, 0, 1, 13])
  assert.deepEqual(lines[1][0], [0, 1, 1, 13])
})

test("remapOutput skips mapping decode for unedited files and preserves unchanged maps verbatim", () => {
  const tsFile = makeFile("src/plain.ts", "export const x = 1\n", [])
  const vibeFile = makeFile("src/unchanged.vibe", "export const y = 2\n", [])
  const files = new Map([
    [tsFile.virtual, tsFile.entry],
    [vibeFile.virtual, vibeFile.entry]
  ])
  assert.equal(tsFile.entry.hasEdits, false)
  assert.equal(vibeFile.entry.hasEdits, false)

  // Unedited .ts file: returned byte-for-byte unchanged without decoding mappings.
  const rawTsMap = JSON.stringify({ version: 3, sources: ["plain.ts"], sourcesContent: [tsFile.entry.original], names: [], mappings: "AAAA" })
  assert.equal(remapOutput(resolve("src/plain.js.map"), rawTsMap, files), rawTsMap)

  // Unedited .vibe file: renames .vibe.ts -> .vibe without decoding mappings.
  const rawVibeMap = JSON.stringify({ version: 3, sources: ["unchanged.vibe.ts"], sourcesContent: [vibeFile.entry.original], names: [], mappings: "AAAA" })
  const remappedVibe = JSON.parse(remapOutput(resolve("src/unchanged.vibe.js.map"), rawVibeMap, files))
  assert.deepEqual(remappedVibe.sources, ["unchanged.vibe"])
  assert.equal(remappedVibe.mappings, "AAAA")
})

test("remapOutput handles inline source maps with charset=utf-8 and ignores plain JS", () => {
  const original = "KW x = 1\n"
  const file = makeFile("src/inline.vibe", original, [{ start: 0, end: 2, text: "export\nconst" }])
  const files = new Map([[file.virtual, file.entry]])
  const mapObj = {
    version: 3,
    sources: ["inline.vibe.ts"],
    sourcesContent: [file.entry.source],
    names: [],
    mappings: encode([[[0, 0, 1, 6]]])
  }
  const encoded = Buffer.from(JSON.stringify(mapObj)).toString("base64")
  const js = `export const x = 1;\n//# sourceMappingURL=data:application/json;charset=utf-8;base64,${encoded}\n`
  const out = remapOutput(resolve("src/inline.vibe.js"), js, files)
  const b64 = out.match(/base64,([\w+/=]+)/)[1]
  const parsed = JSON.parse(Buffer.from(b64, "base64").toString("utf8"))
  assert.deepEqual(parsed.sources, ["inline.vibe"])
  assert.deepEqual(parsed.sourcesContent, [original])
  assert.deepEqual(decode(parsed.mappings)[0][0], [0, 0, 0, 3])

  const plainJs = "export const noMap = 42;\n"
  assert.equal(remapOutput(resolve("src/plain.js"), plainJs, files), plainJs)
})

test("remapOutput clamps out-of-range generated lines without producing NaN", () => {
  const original = "KW a = 1\n"
  const file = makeFile("src/clamp.vibe", original, [{ start: 0, end: 2, text: "const" }])
  const files = new Map([[file.virtual, file.entry]])
  const input = JSON.stringify({
    version: 3,
    sources: ["clamp.vibe.ts"],
    names: [],
    mappings: encode([[[0, 0, 99, 50]]])
  })
  const remapped = JSON.parse(remapOutput(resolve("src/clamp.vibe.js.map"), input, files))
  const [segment] = decode(remapped.mappings)[0]
  assert.ok(Number.isInteger(segment[2]) && segment[2] >= 0)
  assert.ok(Number.isInteger(segment[3]) && segment[3] >= 0)
})

test("remapOutput matches ts.computeLineAndCharacterOfPosition across multi-stage non-monotonic segments", () => {
  const original = "line0\nAAA line1\nBBB line2\nCCC line3\nline4\n"
  const fileName = resolve("src/multi.vibe")
  const projection = transformSource(fileName, original, [
    {
      plugin: {
        name: "stage1",
        transform({ source }) {
          const i = source.indexOf("AAA")
          const j = source.indexOf("CCC")
          return {
            edits: [
              { start: i, end: i + 3, text: "alpha1\nalpha2\nalpha3" },
              { start: j, end: j + 3, text: "g" }
            ]
          }
        }
      }
    },
    {
      plugin: {
        name: "stage2",
        transform({ source }) {
          const k = source.indexOf("BBB")
          return { edits: [{ start: k, end: k + 3, text: "" }] }
        }
      }
    }
  ])
  const files = new Map([[fileName + ".ts", { fileName, original, ...projection }]])
  const genLines = ts.computeLineStarts(projection.source)
  const authLines = ts.computeLineStarts(original)
  // Emit segments out of source-line order (with strictly increasing generated columns)
  // to exercise both hint cache hits and binary search fallback.
  const probes = []
  for (let l = genLines.length - 1; l >= 0; l--) {
    const lineEnd = l + 1 < genLines.length ? genLines[l + 1] - genLines[l] : projection.source.length - genLines[l]
    for (const col of [0, Math.min(2, lineEnd), Math.max(0, lineEnd - 1)]) {
      probes.push([probes.length * 2, 0, l, col])
    }
  }
  const input = JSON.stringify({
    version: 3,
    sources: ["multi.vibe.ts"],
    names: [],
    mappings: encode([probes])
  })
  const remapped = JSON.parse(remapOutput(resolve("src/multi.vibe.js.map"), input, files))
  const actual = decode(remapped.mappings)[0]
  for (let idx = 0; idx < probes.length; idx++) {
    const [, , gl, gc] = probes[idx]
    const expected = ts.computeLineAndCharacterOfPosition(authLines, projection.originalPosition(genLines[gl] + gc))
    assert.deepEqual([actual[idx][2], actual[idx][3]], [expected.line, expected.character])
  }
})

test("an ambiguous basename never borrows another file's mappings or source text", () => {
  const a = makeFile("src/a/index.vibe", "a", [{ start: 0, end: 1, text: "AAA" }])
  const b = makeFile("src/b/index.vibe", "b", [{ start: 0, end: 1, text: "BBB" }])
  const unique = makeFile("src/unique.vibe", "KW x\n", [{ start: 0, end: 2, text: "const" }])
  const plain = makeFile("src/plain.ts", "z", [])
  // Without the hasEdits hint the source text determines whether to remap.
  delete unique.entry.hasEdits
  const tracked = [a, b, unique, plain]
  const files = new Map(tracked.map(file => [file.virtual, file.entry]))
  const emitted = [...tracked.map(file => ({fileName: file.virtual})), {fileName: resolve("src/other.ts")}]
  const input = {
    version: 3, sourceRoot: "https://cdn.example/",
    sources: ["index.vibe.ts", "moved/unique.vibe.ts", "plain.ts", null, "other.ts"],
    sourcesContent: ["unresolved", "const x\n", "z", null, "other"],
    names: ["x"],
    mappings: encode([[[0], [1, 0, 0, 2], [2, 1, 0, 6, 0], [4, 2, 0, 1], [5, 3, 0, 1], [6, 4, 0, 1]]])
  }
  const mapped = JSON.parse(remapOutput(resolve("dist/bundle.js.map"), JSON.stringify(input), files, emitted))
  assert.deepEqual(mapped.sources, ["index.vibe.ts", "moved/unique.vibe", "plain.ts", null, "other.ts"])
  assert.deepEqual(mapped.sourcesContent, ["unresolved", "KW x\n", "z", null, "other"])
  assert.deepEqual(decode(mapped.mappings), [[[0], [1, 0, 0, 2], [2, 1, 0, 3, 0], [4, 2, 0, 1], [5, 3, 0, 1], [6, 4, 0, 1]]])
})

test("out-of-range mappings clamp to authored boundaries on both sides", () => {
  const file = makeFile("src/clamp.vibe", "KW x\r\n😀", [{start: 0, end: 2, text: "const"}])
  const map = {
    version: 3, sources: ["clamp.vibe.ts"], names: [],
    mappings: encode([[[0, 0, -1, -4], [1, 0, 9, 40]]])
  }
  const files = new Map([[file.virtual, file.entry]])
  const mapped = JSON.parse(remapOutput(resolve("src/clamp.js.map"), JSON.stringify(map), files))
  assert.deepEqual(decode(mapped.mappings), [[[0, 0, 0, 0], [1, 0, 1, 2]]])
})

test("inapplicable inline and external source maps retain their exact bytes", () => {
  const files = new Map()
  const marker = "//# sourceMappingURL=data:application/json;base64,"
  const text = JSON.stringify({version: 3, sources: ["other.js"], names: [], mappings: "AAAA"}, null, 2)
  const valid = marker + Buffer.from(text).toString("base64")
  for (const tail of [marker + "!?", valid + "\nconst after = 1", valid + "\r\n"]) {
    const js = "let x = 0\n" + tail
    assert.equal(remapOutput(resolve("app.js"), js, files), js)
  }
  const sectioned = '{ "version": 3, "sections": [] }'
  assert.equal(remapOutput(resolve("app.js.map"), sectioned, files), sectioned)
})
