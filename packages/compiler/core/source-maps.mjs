import { dirname, relative, resolve } from "node:path"
import { decode, encode } from "@jridgewell/sourcemap-codec"
import ts from "typescript"

function remap(map, output, files) {
  const base = resolve(dirname(output), map.sourceRoot || ".")
  const entries = map.sources.map(name => files.get(resolve(base, name)))
  if (!entries.some(Boolean)) return map
  for (const [i, file] of entries.entries()) {
    if (!file) continue
    map.sources[i] = relative(base, file.fileName).replaceAll("\\", "/")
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

export function remapOutput(output, text, files) {
  if (output.endsWith(".map")) return JSON.stringify(remap(JSON.parse(text), output, files))
  return text.replace(/(\/\/# sourceMappingURL=data:application\/json;base64,)([\w+/=]+)(\s*)$/, (_, prefix, data, tail) => {
    const map = JSON.parse(Buffer.from(data, "base64").toString("utf8"))
    return prefix + Buffer.from(JSON.stringify(remap(map, output, files))).toString("base64") + tail
  })
}
