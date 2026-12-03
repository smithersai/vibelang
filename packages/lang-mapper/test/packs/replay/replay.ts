// A stand-in lowering for check-parity.mjs: it replays the Go mapper's golden projection of a file (written beside
// it as `<file>.golden.json`, UTF-16 offsets) as splice edits, so the analyzer packs' check hooks run under tsgo
// before the packs' own lowerings are ported. Text between two verbatim segments becomes one replacement of the
// source between them; it maps as an atom when the golden mapped any of it.
import { existsSync, readFileSync } from "node:fs"
import type { LowerContext } from "vibelang-lang-mapper"

interface GoldenSegment { readonly virtualStart: number; readonly virtualEnd: number; readonly originalStart: number; readonly originalEnd: number; readonly kind: number }
interface Golden { readonly text: string; readonly segments: readonly GoldenSegment[] }

export function lower(ctx: LowerContext): void {
  const path = ctx.file.fileName + ".golden.json"
  if (!existsSync(path)) return
  const golden = JSON.parse(readFileSync(path, "utf8")) as Golden
  const verbatim = golden.segments.filter(s => s.kind === 0).sort((a, b) => a.virtualStart - b.virtualStart)
  const monotonic = verbatim.every((s, i) => i === 0 || s.originalStart >= verbatim[i - 1].originalEnd)
  if (!monotonic) {
    const parts: (string | { from: number; to: number })[] = []
    let at = 0
    for (const s of verbatim) {
      if (s.virtualStart > at) parts.push(golden.text.slice(at, s.virtualStart))
      parts.push({ from: s.originalStart, to: s.originalEnd })
      at = s.virtualEnd
    }
    parts.push(golden.text.slice(at))
    ctx.edit.replace(0, ctx.source.length, parts)
    return
  }
  let virtualAt = 0, originalAt = 0
  const gap = (virtualEnd: number, originalEnd: number): void => {
    const text = golden.text.slice(virtualAt, virtualEnd)
    const atom = golden.segments.some(s => s.kind !== 0 && s.virtualStart < virtualEnd && s.virtualEnd > virtualAt)
    if (text || originalEnd > originalAt) ctx.edit.replace(originalAt, originalEnd, text, atom && originalEnd > originalAt ? {} : undefined)
  }
  for (const s of verbatim) {
    gap(s.virtualStart, s.originalStart)
    virtualAt = s.virtualEnd
    originalAt = s.originalEnd
  }
  gap(golden.text.length, ctx.source.length)
}
