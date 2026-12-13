// Version-3 source maps: the `.<ext> -> .<ext>.vibe` map (7.3) and composition with the compiler's map (7.4, D27).
import { positionAt, toSource } from "vibelang-lang-syntax"

export function remapDiagnostic(lowered, diagnostic, reported) {
  const { line, column, file, code, category, text } = diagnostic
  const { program } = lowered
  const at = toSource(lowered, { line, column })
  // A precise mapping can repeat a token. A synthesized span can repeat a
  // declaration error already explained by the kit.
  const decl = !at.exact && program.declarations.find((x) => at.offset >= x.start && at.offset < x.end)
  const last = decl && positionAt(program.source, decl.end).line
  const duplicate = reported.some((d) => d.file === program.file && (
    (d.origin === "kit" || (at.exact && d.code === code)) && d.line === at.line && d.column === at.column ||
    decl && d.origin === "kit" && d.category === "error" && d.line >= decl.line && d.line <= last
  ))
  if (duplicate) return undefined
  return {
    file: program.file, line: at.line, column: at.column, category, code, text, origin: "vibe",
    ...(at.exact ? {} : { exact: false }), lowered: { file, line, column }
  }
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"

export function decodeMappings(mappings) {
  const state = [0, 0, 0, 0, 0]
  return mappings.split(";").map((line) => {
    state[0] = 0
    return line.split(",").filter(Boolean).map((text) => {
      const fields = []
      let value = 0, shift = 0
      for (const c of text) {
        const digit = B64.indexOf(c)
        value += (digit & 31) << shift
        if (digit & 32) shift += 5
        else (fields.push(value & 1 ? -(value >>> 1) : value >>> 1), (value = 0), (shift = 0))
      }
      return fields.map((f, i) => (state[i] += f))
    })
  })
}

const vlq = (n) => {
  let v = n < 0 ? (-n << 1) | 1 : n << 1, out = ""
  do {
    const digit = v & 31
    v >>>= 5
    out += B64[v ? digit | 32 : digit]
  } while (v)
  return out
}

export function encodeMappings(lines) {
  const state = [0, 0, 0, 0, 0]
  return lines.map((line) => {
    state[0] = 0
    return line.map((seg) => seg.map((v, i) => vlq(v - state[i], (state[i] = v))).join("")).join(",")
  }).join(";")
}

const starts = (text) => {
  const out = [0]
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) out.push(i + 1)
  return out
}
const lineOf = (ls, off) => {
  let lo = 0, hi = ls.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (ls[mid] <= off) lo = mid
    else hi = mid - 1
  }
  return [lo, off - ls[lo]]
}

export function sourceMap(lowered, options) {
  const code = lowered.code, src = lowered.program.source, points = new Map(), ends = new Map()
  for (const [gs, ge, ss, se, kind] of lowered.segments) {
    points.set(gs, ss)
    if (kind === 1) ends.set(ge, se)
    else for (let i = code.indexOf("\n", gs); i >= 0 && i + 1 < ge; i = code.indexOf("\n", i + 1)) points.set(i + 1, ss + (i + 1 - gs))
  }
  for (const [g, s] of ends) if (!points.has(g)) points.set(g, s)
  const gl = starts(code), sl = starts(src), lines = gl.map(() => [])
  for (const g of [...points.keys()].sort((a, b) => a - b)) {
    const [line, col] = lineOf(gl, g), [sLine, sCol] = lineOf(sl, points.get(g))
    lines[line].push([col, 0, sLine, sCol])
  }
  return { version: 3, file: options.file, sources: [options.source], sourcesContent: [src], names: [], mappings: encodeMappings(lines) }
}

export function composeSourceMaps(outer, inner) {
  const map = decodeMappings(inner.mappings)
  const find = (line, col) => {
    const segs = map[line] ?? []
    let k = -1
    while (k + 1 < segs.length && segs[k + 1][0] <= col) k++
    const s = segs[k], next = segs[k + 1]
    if (!s || s.length < 4) return undefined
    const run = !next || (next.length >= 4 && next[2] === s[2] && next[3] - s[3] === next[0] - s[0])
    return [s[1], s[2], s[3] + (run ? col - s[0] : 0)]
  }
  const lines = decodeMappings(outer.mappings).map((line) => line.map((seg) => {
    const hit = seg.length >= 4 ? find(seg[2], seg[3]) : undefined
    return hit ? [seg[0], ...hit] : [seg[0]]
  }))
  return { version: 3, ...(outer.file ? { file: outer.file } : {}), sources: inner.sources, ...(inner.sourcesContent ? { sourcesContent: inner.sourcesContent } : {}), names: [], mappings: encodeMappings(lines) }
}
