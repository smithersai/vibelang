import { basename, dirname, resolve } from "node:path"
import { decode, encode } from "@jridgewell/sourcemap-codec"
import ts from "typescript"

function remap(map, output, files, emittedSources) {
  // TS writes relative source names under a remote or virtual sourceRoot.
  // Its writeFile callback also supplies the actual SourceFiles for this emit.
  const byName = new Map()
  for (const source of emittedSources ?? []) {
    const file = files.get(resolve(source.fileName))
    if (!file) continue
    const name = basename(source.fileName)
    byName.set(name, byName.has(name) ? undefined : file)
  }
  const entries = map.sources.map(name =>
    files.get(resolve(dirname(output), map.sourceRoot || ".", name)) ?? byName.get(basename(name))
  )
  if (!entries.some(Boolean)) return map
  for (const [i, file] of entries.entries()) {
    if (!file) continue
    if (file.fileName.endsWith(".vibe") && map.sources[i].endsWith(".vibe.ts")) {
      map.sources[i] = map.sources[i].slice(0, -3)
    }
    if (map.sourcesContent) map.sourcesContent[i] = file.original
  }
  const lines = decode(map.mappings)
  for (const line of lines) {
    for (const segment of line) {
      if (segment.length < 4) continue
      const file = entries[segment[1]]
      if (!file) continue
      file.generatedLines ??= ts.computeLineStarts(file.source)
      file.authoredLines ??= ts.computeLineStarts(file.original)
      const generated = file.generatedLines[segment[2]] + segment[3]
      const original = ts.computeLineAndCharacterOfPosition(file.authoredLines, file.originalPosition(generated))
      segment[2] = original.line
      segment[3] = original.character
    }
  }
  map.mappings = encode(lines)
  return map
}

export function remapOutput(output, text, files, emittedSources) {
  if (output.endsWith(".map")) return JSON.stringify(remap(JSON.parse(text), output, files, emittedSources))
  return text.replace(/(\/\/# sourceMappingURL=data:application\/json;base64,)([\w+/=]+)(\s*)$/, (_, prefix, data, tail) => {
    const map = JSON.parse(Buffer.from(data, "base64").toString("utf8"))
    return prefix + Buffer.from(JSON.stringify(remap(map, output, files, emittedSources))).toString("base64") + tail
  })
}
