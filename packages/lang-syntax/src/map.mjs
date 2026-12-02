// Positions (1-based line and column, UTF-16 units) and the segment map between a source and its lowering (7.2).
export function positionAt(text, offset) {
  let line = 1, start = 0
  const end = Math.max(0, Math.min(offset, text.length))
  for (let i = text.indexOf("\n"); i >= 0 && i < end; i = text.indexOf("\n", i + 1)) (line++, (start = i + 1))
  return { line, column: end - start + 1 }
}

export function offsetAt(text, position) {
  let offset = 0
  for (let line = 1; line < position.line; line++) {
    const next = text.indexOf("\n", offset)
    if (next < 0) return text.length
    offset = next + 1
  }
  const lineEnd = text.indexOf("\n", offset)
  return Math.min(offset + position.column - 1, lineEnd < 0 ? text.length : lineEnd)
}

const at = (text, p) => typeof p === "number" ? p : offsetAt(text, p)
const result = (text, offset, exact) => ({ ...positionAt(text, offset), offset, exact })

export function toSource(lowered, p) {
  const source = lowered.program.source, off = at(lowered.code, p)
  let end
  for (const [gs, ge, ss, se, kind] of lowered.segments) {
    if (off < gs) break
    if (off < ge) return result(source, kind === 0 ? ss + (off - gs) : Math.min(se, ss + (off - gs)), true)
    if (off === ge && kind === 1) end = se
  }
  if (end !== undefined) return result(source, end, true)
  if (off < lowered.preludeLength) return result(source, 0, false)
  const d = lowered.declarations.find((x) => off >= x.lowered.start && off <= x.lowered.end)
  const decl = d && lowered.program.declarations.find((x) => x.name === d.name && x.line === d.line)
  if (decl) return result(source, decl.nameSpan.start, false)
  const { line, column } = typeof p === "number" ? positionAt(lowered.code, p) : p
  return result(source, offsetAt(source, { line, column: line === 1 ? Math.max(1, column - lowered.preludeLength) : column }), false)
}

export function toLowered(lowered, p) {
  const off = at(lowered.program.source, p), src = lowered.program.source
  // A span emitted twice (a name as the constant and as its quoted `name`) maps to the verbatim copy.
  const hits = lowered.segments.filter(([, , ss, se]) => off >= ss && off < se)
  const hit = hits.findLast(([gs, ge, ss, se]) => lowered.code.slice(gs, ge) === src.slice(ss, se)) ?? hits.at(-1)
  if (hit) return result(lowered.code, hit[4] === 0 ? hit[0] + (off - hit[2]) : Math.min(hit[1], hit[0] + (off - hit[2])), true)
  const d = lowered.program.declarations.find((x) => off >= x.start && off < x.end)
  const index = d && lowered.declarations.find((x) => x.name === d.name && x.line === d.line)
  return result(lowered.code, index ? index.lowered.start : Math.min(off + lowered.preludeLength, lowered.code.length), false)
}
