// The lowering plan (vibelangmapper plan.go): the walk records each edit once, as what it means; the checking
// rendering maps each to text. render() reproduces plan.render byte for byte (stable order, inserts before
// replacements at one position, verbatim runs merged, atoms and moved text mapped), withoutKeywords() unmaps the
// keywords the pass wrote over, and splices() turns the result into lang-lower splice edits.
import type { Names } from "./names.ts"

export type EditKind =
  | "syntax" | "witness" | "run" | "effectBody" | "contract" | "program" | "fail" | "region" | "record" | "dispatch"
  | "dual" | "scoped" | "producer" | "emit" | "each" | "scopeRegion" | "hatch" | "regionVar" | "patternFlow"
  | "settledCall" | "settledMap" | "settledElement" | "serviceBase" | "control"

export type Part = "open" | "middle" | "close" | "whole"

export interface Edit {
  pos: number
  end: number
  kind: EditKind
  part: Part
  text: string
  arg: string
  pair: number
  fields: string[]
  atom: boolean
  moved: boolean
  from: number
  to: number
}

/** A reference to a projection helper in edit text; the rendering resolves it to the helper's local name. */
export const helperRef = (name: string): string => "\x01" + name + "\x02"

const pick = (p: Part, open: string, middle: string, close: string): string => p === "open" ? open : p === "middle" ? middle : close

export interface Segment {
  virtualStart: number
  virtualEnd: number
  originalStart: number
  originalEnd: number
  kind: number
}

export const KindVerbatim = 0
export const KindAtom = 1

/** A keyword the pass writes over before the walk: `with` (as long as the keyword) stands at `at`. */
export interface Keyword {
  at: number
  with: string
}

const blankEdit = (pos: number, end: number): Edit =>
  ({ pos, end, kind: "syntax", part: "whole", text: "", arg: "", pair: 0, fields: [], atom: false, moved: false, from: 0, to: 0 })

export class Plan {
  edits: Edit[] = []
  private open = new Map<EditKind, number[]>()
  private pairs = 0

  private pairFor(kind: EditKind, p: Part): number {
    if (p === "whole" || kind === "syntax" || kind === "witness") return 0
    const stack = this.open.get(kind) ?? []
    this.open.set(kind, stack)
    if (p === "open") { stack.push(++this.pairs); return this.pairs }
    if (!stack.length) return 0
    return p === "middle" ? stack[stack.length - 1] : stack.pop()!
  }

  insert(pos: number, text: string): void { this.edits.push({ ...blankEdit(pos, pos), text }) }
  replace(pos: number, end: number, text: string): void { this.edits.push({ ...blankEdit(pos, end), text }) }
  /** Original text [from, to) placed at pos, out of source order, mapped back to [from, to). */
  move(pos: number, original: string, from: number, to: number): void {
    this.edits.push({ ...blankEdit(pos, pos), text: original.slice(from, to), moved: true, from, to })
  }
  replaceAtom(pos: number, end: number, text: string): void { this.edits.push({ ...blankEdit(pos, end), text, atom: true }) }
  witness(pos: number, text: string, end = pos): void { this.edits.push({ ...blankEdit(pos, end), kind: "witness", text }) }
  mark(kind: EditKind, p: Part, pos: number, end: number, arg: string): void {
    this.edits.push({ ...blankEdit(pos, end), kind, part: p, arg, pair: this.pairFor(kind, p) })
  }
  markText(kind: EditKind, p: Part, pos: number, end: number, text: string): void {
    this.edits.push({ ...blankEdit(pos, end), kind, part: p, text, pair: this.pairFor(kind, p) })
  }
  /** An edit whose text the walk sets later through the returned index. */
  reserve(kind: EditKind, p: Part, pos: number, end: number): number {
    this.edits.push({ ...blankEdit(pos, end), kind, part: p, pair: this.pairFor(kind, p) })
    return this.edits.length - 1
  }
  markFields(kind: EditKind, p: Part, pos: number, end: number, ...fields: string[]): void {
    this.edits.push({ ...blankEdit(pos, end), kind, part: p, fields, pair: this.pairFor(kind, p) })
  }
}

const settledEffect = (e: Edit): string => e.fields.length ? e.fields[0] : helperRef("Effect")

/** The checking rendering of one edit (plan.go checking.text), helper references unresolved. */
export function checkingText(e: Edit): string {
  switch (e.kind) {
    case "patternFlow": return e.fields[0]
    case "settledCall": return pick(e.part, settledEffect(e) + ".all(", "", ", { concurrency: \"unbounded\" })")
    case "settledMap":
      return e.arg === "spread" ? pick(e.part, "([...(", "", ")].map(" + settledEffect(e) + ".exit))")
        : pick(e.part, "(", "", ").map(" + settledEffect(e) + ".exit)")
    case "settledElement": return pick(e.part, settledEffect(e) + ".exit(", "", ")")
    case "syntax": case "witness": case "region": case "dispatch": case "hatch": case "scopeRegion": return e.text
    case "regionVar": return e.fields[0]
    case "record":
      if (e.arg === "return value") return pick(e.part, "return " + helperRef("$box") + "(", "", ")")
      if (e.arg === "return") return ""
      return e.text
    case "run":
      if (e.arg === "return") return pick(e.part, "(yield* " + helperRef("$returnRun") + "(", "", "))")
      if (e.arg.startsWith("channels ")) return pick(e.part, "(yield* " + helperRef("$runAt") + "(", "", ", " + e.arg.slice("channels ".length) + "))")
      return pick(e.part, "(yield* " + helperRef("$run") + "(", "", "))")
    case "effectBody": {
      const gen = e.arg.includes("self") ? helperRef("$gen") + "({ self: this }, function* () " : helperRef("$gen") + "(function* () "
      if (e.arg.startsWith("expr")) return pick(e.part, gen + "{ return ", "", " })")
      if (e.arg.startsWith("block")) return pick(e.part, "() => " + gen, "", ")")
      return pick(e.part, " return " + gen + "{", "", "})")
    }
    case "contract": {
      let gen = e.arg === "self" ? helperRef("$gen") + "({ self: this }, function* () " : helperRef("$gen") + "(function* () "
      let arrow = ""
      if (e.arg.endsWith(LINT_ARROW)) {
        arrow = " =>"
        if (e.arg.slice(0, -LINT_ARROW.length) === "self") gen = helperRef("$gen") + "({ self: this }, function* () "
      }
      return pick(e.part, arrow + " { return " + helperRef("$contract") + "<", ">()(" + gen, "))}")
    }
    case "program": {
      const gen = e.arg.includes("self") ? helperRef("$gen") + "({ self: this }, function* () " : helperRef("$gen") + "(function* () "
      return e.arg.startsWith("expr") ? pick(e.part, gen + "{ return ", "", " })") : pick(e.part, gen, "", ")")
    }
    case "dual": return pick(e.part, helperRef("$dual") + "(", "", ")")
    case "scoped": return ""
    case "producer": {
      const open = e.arg === "self" ? " return " + helperRef("$produce") + "({ self: this }, function* () {"
        : " return " + helperRef("$produce") + "(function* () {"
      return pick(e.part, open, "", "})")
    }
    case "emit":
      if (e.arg === "delegate") return pick(e.part, helperRef("$delegate") + "(", "", ")")
      if (e.arg === "undefined") return " " + helperRef("$emit") + "(undefined)"
      return pick(e.part, helperRef("$emit") + "(", "", ")")
    case "each": {
      const helper = e.arg === "stream" ? "$eachStream" : "$each"
      return pick(e.part, "(yield* " + helperRef(helper) + "(", "", "))")
    }
    case "serviceBase": {
      const [base, key, name] = e.fields
      if (e.part === "open") return base === "reference" ? helperRef("$reference") + "<" : helperRef("$service") + "<" + name + ", "
      if (e.part === "close") return ">(" + JSON.stringify(key) + ")"
      return helperRef("$" + base) + "<" + name + ">(" + JSON.stringify(key) + ")"
    }
    case "control": return ""
    case "fail":
      return e.arg === "void" ? pick(e.part, "return (yield* " + helperRef("$fail") + "(", "", ")) as void")
        : pick(e.part, "return yield* " + helperRef("$fail") + "(", "", ")")
  }
}

/** The suffix of a contract arg whose edit runs over an arrow's => (lint projections). */
export const LINT_ARROW = " arrow"

/** Replaces each helper reference with the helper's local name. */
export function resolveHelpers(text: string, names: Names): string {
  for (;;) {
    const start = text.indexOf("\x01")
    if (start < 0) return text
    const end = text.indexOf("\x02", start)
    if (end < 0) return text
    text = text.slice(0, start) + names.helper(text.slice(start + 1, end)) + text.slice(end + 1)
  }
}

export interface RenderResult {
  text: string
  segments: Segment[]
  /** -1 when every edit applied, else the position of the first invalid or overlapping edit. */
  overlap: number
}

function appendVerbatim(segments: Segment[], out: { text: string }, original: string, from: number, to: number): void {
  if (to <= from) return
  const virtualStart = out.text.length
  out.text += original.slice(from, to)
  const last = segments[segments.length - 1]
  if (last && last.kind === KindVerbatim && last.virtualEnd === virtualStart && last.originalEnd === from) {
    last.virtualEnd = out.text.length
    last.originalEnd = to
    return
  }
  segments.push({ virtualStart, virtualEnd: out.text.length, originalStart: from, originalEnd: to, kind: KindVerbatim })
}

/** plan.render with the checking rendering: edits over `original` (the keyword-blanked text) after `prefix`. */
export function render(edits: readonly Edit[], original: string, names: Names, prefix: () => string): RenderResult {
  const sorted = edits.map((e, i) => [e, i] as const).sort(([a, i], [b, j]) => {
    if (a.pos !== b.pos) return a.pos - b.pos
    const ai = a.end === a.pos, bi = b.end === b.pos
    if (ai !== bi) return ai ? -1 : 1
    return i - j
  }).map(([e]) => e)
  const out = { text: "" }
  const segments: Segment[] = []
  let cursor = 0
  for (const e of sorted) {
    if (e.pos < cursor || e.end < e.pos || e.end > original.length) {
      return { text: "", segments: [], overlap: Math.min(Math.max(e.pos, 0), original.length) }
    }
    appendVerbatim(segments, out, original, cursor, e.pos)
    const text = resolveHelpers(checkingText(e), names)
    const start = out.text.length
    out.text += text
    const from = e.moved ? e.from : e.pos, to = e.moved ? e.to : e.end
    if (e.atom && text !== "") {
      segments.push({ virtualStart: start, virtualEnd: out.text.length, originalStart: from, originalEnd: to, kind: KindAtom })
    } else if (e.moved && e.kind === "syntax" && text !== "" && to <= original.length && text === original.slice(from, to)) {
      segments.push({ virtualStart: start, virtualEnd: out.text.length, originalStart: from, originalEnd: to, kind: KindVerbatim })
    }
    cursor = e.end
  }
  appendVerbatim(segments, out, original, cursor, original.length)
  const head = prefix()
  for (const s of segments) { s.virtualStart += head.length; s.virtualEnd += head.length }
  return { text: head + out.text, segments, overlap: -1 }
}

/** Splits verbatim segments around the keywords the pass wrote over, so their replacements map to nothing. */
export function withoutKeywords(segments: readonly Segment[], keywords: readonly Keyword[]): Segment[] {
  if (!keywords.length) return [...segments]
  const reach: number[] = []
  keywords.forEach((k, i) => { reach.push(Math.max(k.at + k.with.length, i > 0 ? reach[i - 1] : 0)) })
  const out: Segment[] = []
  for (const original of segments) {
    if (original.kind !== KindVerbatim) { out.push(original); continue }
    const segment = { ...original }
    let first = 0
    while (first < reach.length && reach[first] < segment.originalStart + 1) first++
    for (const k of keywords.slice(first)) {
      if (k.at >= segment.originalEnd) break
      const start = Math.max(k.at, segment.originalStart), end = Math.min(k.at + k.with.length, segment.originalEnd)
      if (start >= end) continue
      if (start > segment.originalStart) {
        out.push({ ...segment, originalEnd: start, virtualEnd: segment.virtualStart + (start - segment.originalStart) })
      }
      segment.virtualStart += end - segment.originalStart
      segment.originalStart = end
    }
    if (segment.originalEnd > segment.originalStart) out.push(segment)
  }
  return out
}

/** A splice of the original text: replace [start, end) with parts (strings, or source copies [from, to)). */
export interface Splice {
  start: number
  end: number
  parts: (string | { from: number; to: number })[]
  atom: boolean
}

/**
 * Turns a rendered text and its segments (against `original`) into splices whose lang-lower rendering gives the
 * same text and segments: in-order verbatim segments become untouched text, atoms become featured replacements,
 * and every other stretch of the text becomes synthesized replacement text (out-of-order verbatim text as copies).
 */
export function splices(text: string, segments: readonly Segment[], original: string): Splice[] {
  const out: Splice[] = []
  let cursor = 0 // original position up to which the text is accounted for
  let virtual = 0 // virtual position up to which the text is accounted for
  let pending: (string | { from: number; to: number })[] = []
  const flush = (end: number): void => {
    if (pending.length || end > cursor) out.push({ start: cursor, end, parts: pending, atom: false })
    pending = []
    cursor = end
  }
  for (const s of segments) {
    if (s.virtualStart > virtual) pending.push(text.slice(virtual, s.virtualStart))
    virtual = s.virtualEnd
    if (s.kind === KindAtom && s.originalStart >= cursor) {
      flush(s.originalStart)
      out.push({ start: s.originalStart, end: s.originalEnd, parts: [text.slice(s.virtualStart, s.virtualEnd)], atom: true })
      cursor = s.originalEnd
    } else if (s.kind === KindVerbatim && s.originalStart >= cursor && original.slice(s.originalStart, s.originalEnd) === text.slice(s.virtualStart, s.virtualEnd)) {
      flush(s.originalStart)
      cursor = s.originalEnd
    } else if (s.kind === KindVerbatim) {
      pending.push({ from: s.originalStart, to: s.originalEnd })
    } else {
      pending.push(text.slice(s.virtualStart, s.virtualEnd))
    }
  }
  if (text.length > virtual) pending.push(text.slice(virtual))
  flush(original.length)
  return out.filter(s => s.parts.length || s.end > s.start)
}
