import { basename, dirname, resolve } from "node:path"
import { decode, encode } from "@jridgewell/sourcemap-codec"
import ts from "typescript"

const INLINE_MAP_MARKER = "//# sourceMappingURL=data:application/json"
const INLINE_MAP_TAIL = /^(\/\/# sourceMappingURL=data:application\/json(?:;charset=utf-8)?;base64,)([\w+/=]+)(\s*)$/

function normalizeSlashes(path) {
  return path.replaceAll("\\", "/")
}

function findLineIndex(lineStarts, offset, hint) {
  const len = lineStarts.length
  if (hint < len && offset >= lineStarts[hint] && (hint + 1 === len || offset < lineStarts[hint + 1])) {
    return hint
  }
  const next = hint + 1
  if (next < len && offset >= lineStarts[next] && (next + 1 === len || offset < lineStarts[next + 1])) {
    return next
  }
  let low = 0, high = len - 1
  while (low < high) {
    const mid = (low + high + 1) >>> 1
    if (lineStarts[mid] <= offset) low = mid
    else high = mid - 1
  }
  return low
}

function resolveEmittedFallback(name, emittedEntries, byName) {
  if (emittedEntries.length) {
    const suffix = normalizeSlashes(name).replace(/^(?:\.\.?\/)+/, "")
    if (suffix) {
      const slashSuffix = "/" + suffix
      let match
      let count = 0
      for (const entry of emittedEntries) {
        if (entry.normalized === suffix || entry.normalized.endsWith(slashSuffix)) {
          match = entry.file
          if (++count > 1) break
        }
      }
      if (count === 1) return match
    }
  }
  return byName.get(basename(name))
}

function remap(map, output, files, emittedSources) {
  if (!Array.isArray(map?.sources)) return undefined
  // TS writes relative source names under a remote or virtual sourceRoot.
  // Its writeFile callback also supplies the actual SourceFiles for this emit.
  const byName = new Map()
  const emittedEntries = []
  for (const source of emittedSources ?? []) {
    const resolved = resolve(source.fileName)
    const file = files.get(resolved)
    if (!file) continue
    emittedEntries.push({ normalized: normalizeSlashes(resolved), file })
    const name = basename(source.fileName)
    byName.set(name, byName.has(name) ? undefined : file)
  }
  const outputDir = dirname(output)
  const sourceRoot = map.sourceRoot || "."
  const entries = map.sources.map((name) =>
    typeof name === "string"
      ? files.get(resolve(outputDir, sourceRoot, name)) ?? resolveEmittedFallback(name, emittedEntries, byName)
      : undefined
  )
  let changed = false
  let needsMappings = false
  for (let i = 0; i < entries.length; i++) {
    const file = entries[i]
    if (!file) continue
    if (file.fileName.endsWith(".vibe") && map.sources[i].endsWith(".vibe.ts")) {
      map.sources[i] = map.sources[i].slice(0, -3)
      changed = true
    }
    const edited = file.hasEdits ?? file.source !== file.original
    if (edited) needsMappings = true
    if (map.sourcesContent && map.sourcesContent[i] !== file.original) {
      map.sourcesContent[i] = file.original
      changed = true
    }
  }
  if (!needsMappings) return changed ? map : undefined
  const hints = new Int32Array(entries.length)
  const lines = decode(map.mappings)
  for (let l = 0; l < lines.length; l++) {
    const line = lines[l]
    for (let s = 0; s < line.length; s++) {
      const segment = line[s]
      if (segment.length < 4) continue
      const sourceIndex = segment[1]
      const file = entries[sourceIndex]
      if (!file || !(file.hasEdits ?? file.source !== file.original)) continue
      const generatedLines = (file.generatedLines ??= ts.computeLineStarts(file.source))
      const authoredLines = (file.authoredLines ??= ts.computeLineStarts(file.original))
      const maxGenLine = generatedLines.length - 1
      const genLine = segment[2] < 0 ? 0 : segment[2] > maxGenLine ? maxGenLine : segment[2]
      const rawOffset = generatedLines[genLine] + segment[3]
      const generated = rawOffset < 0 ? 0 : rawOffset > file.source.length ? file.source.length : rawOffset
      const mapped = file.originalPosition(generated)
      const clamped = mapped < 0 ? 0 : mapped > file.original.length ? file.original.length : mapped
      const authoredLine = findLineIndex(authoredLines, clamped, hints[sourceIndex])
      hints[sourceIndex] = authoredLine
      segment[2] = authoredLine
      segment[3] = clamped - authoredLines[authoredLine]
    }
  }
  map.mappings = encode(lines)
  return map
}

export function remapOutput(output, text, files, emittedSources) {
  if (output.endsWith(".map")) {
    const updated = remap(JSON.parse(text), output, files, emittedSources)
    return updated ? JSON.stringify(updated) : text
  }
  const marker = text.lastIndexOf(INLINE_MAP_MARKER)
  if (marker === -1) return text
  const match = INLINE_MAP_TAIL.exec(text.slice(marker))
  if (!match) return text
  const updated = remap(JSON.parse(Buffer.from(match[2], "base64").toString("utf8")), output, files, emittedSources)
  if (!updated) return text
  return text.slice(0, marker) + match[1] + Buffer.from(JSON.stringify(updated)).toString("base64") + match[3]
}
