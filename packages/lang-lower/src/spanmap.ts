// Span maps in the stock contentMapper wire form (internal/spanmap): segments map [virtualStart, virtualEnd)
// to [originalStart, originalEnd); gaps are synthesized. composeSegments chains one stage's map onto the
// previous stage's, so a target-DAG pipeline reports every position against the source file.
import type { SpanFeatures } from "./types.ts"

export const KindVerbatim = 0
export const KindAtom = 1
export const KindAlias = 2

export interface Segment {
  virtualStart: number
  virtualEnd: number
  originalStart: number
  originalEnd: number
  kind: number
  features: number
}

// spanmap.Feature bits, in declaration order.
const F = { hover: 1, signatureHelp: 2, completion: 4, definition: 8, typeDefinition: 16, implementation: 32,
  references: 64, documentHighlights: 128, rename: 256, callHierarchy: 512, codeActions: 1024, formatting: 2048,
  inlayHints: 4096, semanticTokens: 8192, foldingRanges: 16384, selectionRanges: 32768, linkedEditing: 65536,
  autoInsert: 131072, documentSymbols: 262144, codeLens: 524288 }
export const FeatureAll = (F.codeLens << 1) - 1
const NAVIGATION = F.definition | F.typeDefinition | F.implementation | F.references | F.documentHighlights |
  F.rename | F.callHierarchy | F.linkedEditing | F.documentSymbols
const COMPLETION = F.completion | F.signatureHelp | F.autoInsert
const SEMANTIC = F.hover | F.inlayHints | F.semanticTokens | F.codeLens | F.codeActions
const STRUCTURE = F.formatting | F.foldingRanges | F.selectionRanges

/** Maps SpanFeatures onto the stock feature mask. Structural features stay while any group is on. */
export function featureMask(features: SpanFeatures | undefined): number {
  if (!features) return FeatureAll
  const navigation = features.navigation !== false, completion = features.completion !== false
  const semantic = features.semantic !== false
  return (navigation ? NAVIGATION : 0) | (completion ? COMPLETION : 0) | (semantic ? SEMANTIC : 0) |
    (navigation || completion || semantic ? STRUCTURE : 0)
}

/** Appends seg, merging it into the previous verbatim segment when contiguous in both texts. */
export function appendSegment(segments: Segment[], seg: Segment): void {
  const last = segments.at(-1)
  if (last && seg.kind === KindVerbatim && last.kind === KindVerbatim && last.features === seg.features &&
    last.virtualEnd === seg.virtualStart && last.originalEnd === seg.originalStart) {
    last.virtualEnd = seg.virtualEnd
    last.originalEnd = seg.originalEnd
    return
  }
  segments.push(seg)
}

/** Index of the segment holding pos, or of the one before the gap holding it (-1 when none), and whether inside. */
function segmentIndexAt(segments: readonly Segment[], pos: number): [number, boolean] {
  let lo = 0, hi = segments.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (segments[mid].virtualStart < pos) lo = mid + 1
    else hi = mid
  }
  if (lo < segments.length && segments[lo].virtualStart === pos) return [lo, true]
  const prev = lo - 1
  if (prev >= 0 && (pos < segments[prev].virtualEnd || prev === segments.length - 1 && pos === segments[prev].virtualEnd)) {
    return [prev, true]
  }
  return [prev, false]
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(v, hi))
const insertionPoint = (segments: readonly Segment[], prev: number): number => prev < 0 ? 0 : segments[prev].originalEnd

/** Fidelity: 0 exact, 1 atom, 2 approximate, 3 none (synthesized). */
export function virtualToOriginalPosition(segments: readonly Segment[], pos: number): [number, number] {
  const [idx, inside] = segmentIndexAt(segments, pos)
  if (!inside) return [insertionPoint(segments, idx), 3]
  const seg = segments[idx]
  if (seg.kind === KindVerbatim) return [clamp(seg.originalStart + pos - seg.virtualStart, seg.originalStart, seg.originalEnd), 0]
  return [seg.originalStart, 1]
}

export function virtualToOriginalSpan(segments: readonly Segment[], start: number, end: number): [number, number, number] {
  end = Math.max(end, start)
  if (start === end) {
    const [pos, fidelity] = virtualToOriginalPosition(segments, start)
    return [pos, pos, fidelity]
  }
  const [startIdx, startIn] = segmentIndexAt(segments, start)
  const [endIdx, endIn] = segmentIndexAt(segments, end - 1)
  if (startIdx === endIdx && startIn === endIn) {
    if (!startIn) {
      const pos = insertionPoint(segments, startIdx)
      return [pos, pos, 3]
    }
    const seg = segments[startIdx]
    if (seg.kind !== KindVerbatim) return [seg.originalStart, seg.originalEnd, 1]
    const from = clamp(seg.originalStart + start - seg.virtualStart, seg.originalStart, seg.originalEnd)
    return [from, clamp(seg.originalStart + end - seg.virtualStart, from, seg.originalEnd), 0]
  }
  const low = !startIn ? insertionPoint(segments, startIdx) : segments[startIdx].kind === KindVerbatim
    ? clamp(segments[startIdx].originalStart + start - segments[startIdx].virtualStart, segments[startIdx].originalStart, segments[startIdx].originalEnd)
    : segments[startIdx].originalStart
  const high = !endIn ? insertionPoint(segments, endIdx) : segments[endIdx].kind === KindVerbatim
    ? clamp(segments[endIdx].originalStart + end - segments[endIdx].virtualStart, segments[endIdx].originalStart, segments[endIdx].originalEnd)
    : segments[endIdx].originalEnd
  return [low, Math.max(high, low), 2]
}

/**
 * Composes outer (virtual -> mid) with inner (mid -> original): the port of vibelangmapper.composeSegments,
 * so chained stages produce the segments the Go mapper produces. With no inner map, mid is the original.
 */
export function composeSegments(outer: readonly Segment[], inner: readonly Segment[] | undefined): Segment[] {
  if (!inner) return outer.map(s => ({ ...s }))
  const out: Segment[] = []
  for (const o of outer) {
    if (o.kind === KindVerbatim) {
      let lo = 0, hi = inner.length
      while (lo < hi) {
        const mid = (lo + hi) >> 1
        if (inner[mid].virtualEnd > o.originalStart) hi = mid
        else lo = mid + 1
      }
      for (let i = lo; i < inner.length && inner[i].virtualStart < o.originalEnd; i++) {
        const seg = inner[i]
        const from = Math.max(o.originalStart, seg.virtualStart), to = Math.min(o.originalEnd, seg.virtualEnd)
        if (from >= to) continue
        const verbatim = seg.kind === KindVerbatim
        appendSegment(out, {
          virtualStart: o.virtualStart + from - o.originalStart, virtualEnd: o.virtualStart + to - o.originalStart,
          originalStart: verbatim ? seg.originalStart + from - seg.virtualStart : seg.originalStart,
          originalEnd: verbatim ? seg.originalStart + to - seg.virtualStart : seg.originalEnd,
          kind: seg.kind, features: o.features & seg.features,
        })
      }
      continue
    }
    const [from, to, fidelity] = virtualToOriginalSpan(inner, o.originalStart, o.originalEnd)
    if (fidelity === 3 || to < from) continue
    appendSegment(out, { ...o, originalStart: from, originalEnd: to })
  }
  return out
}

/** The tuple-array wire form: [vStart, vLen, oStart, oLen, kind(, features)]. */
export function encodeSegments(segments: readonly Segment[], convert?: (virtual: number, original: number) => [number, number]): number[][] {
  return segments.map(s => {
    let [vs, os] = [s.virtualStart, s.originalStart], [ve, oe] = [s.virtualEnd, s.originalEnd]
    if (convert) { [vs, os] = convert(vs, os); [ve, oe] = convert(ve, oe) }
    const tuple = [vs, ve - vs, os, oe - os, s.kind]
    if (s.features !== FeatureAll) tuple.push(s.features)
    return tuple
  })
}
