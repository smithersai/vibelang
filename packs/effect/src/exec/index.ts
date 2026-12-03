// The effect pack's exec hook (vibelangmapper Executable): the executable rendering of the file's lowering plan,
// TypeScript whose types lang-mapper's transformEmit erases into the JavaScript that runs. It builds the same
// projector as lower (lower.ts project), lowers its plan for the code that runs (lowering.ts), renders it with the
// executable text of each edit behind the prefix that imports or defines the helpers it used (render.ts), and hands
// lang-lower the result as splice edits, as lower does with the checking rendering.
import type { LowerContext, ts } from "vibelang-lang-mapper"
import { PreludeModule, project } from "../lower.ts"
import { isDeclarationName, isMemberName, preludeNames } from "../names.ts"
import { KindAtom, KindVerbatim, splices, withoutKeywords, type Edit, type Segment } from "../plan.ts"
import type { Projector } from "../projector.ts"
import { CodeUnprojectedForm } from "../projector.ts"
import { EFFECT_GLOBALS } from "./effect-globals.ts"
import { ExecLowering } from "./lowering.ts"
import { ExecRendering } from "./render.ts"

/** The exports of effect/Effect the source uses as globals that are no prelude name (VIP-6). */
function effectGlobals(p: Projector): Set<string> {
  const t = p.t, out = new Set<string>()
  const visit = (node: ts.Node): void => {
    if (t.isIdentifier(node) && !p.isSynthesizedNode(node) && !isMemberName(t, node) && !(isDeclarationName(t, node) && !t.isShorthandPropertyAssignment(node.parent))) {
      const name = node.text
      if (EFFECT_GLOBALS.has(name) && !preludeNames.has(name) && !p.names.topLevel.has(name)) out.add(name)
    }
    t.forEachChild(node, visit)
  }
  t.forEachChild(p.file, visit)
  return out
}

interface Rendered { text: string; segments: Segment[]; overlap: number }

/** plan.render with the executable rendering: edits over `original` after the prefix, which renders last. */
function render(edits: readonly Edit[], original: string, r: ExecRendering): Rendered {
  const sorted = edits.map((e, i) => [e, i] as const).sort(([a, i], [b, j]) => {
    if (a.pos !== b.pos) return a.pos - b.pos
    const ai = a.end === a.pos, bi = b.end === b.pos
    return ai !== bi ? (ai ? -1 : 1) : i - j
  }).map(([e]) => e)
  let text = ""
  const segments: Segment[] = []
  const verbatim = (from: number, to: number): void => {
    if (to <= from) return
    const start = text.length
    text += original.slice(from, to)
    const last = segments[segments.length - 1]
    if (last && last.kind === KindVerbatim && last.virtualEnd === start && last.originalEnd === from) { last.virtualEnd = text.length; last.originalEnd = to; return }
    segments.push({ virtualStart: start, virtualEnd: text.length, originalStart: from, originalEnd: to, kind: KindVerbatim })
  }
  let cursor = 0
  for (const e of sorted) {
    if (e.pos < cursor || e.end < e.pos || e.end > original.length) return { text: "", segments: [], overlap: Math.min(Math.max(e.pos, 0), original.length) }
    verbatim(cursor, e.pos)
    const out = r.text(e)
    if (out !== undefined) {
      const start = text.length
      text += out
      const from = e.moved ? e.from : e.pos, to = e.moved ? e.to : e.end
      if (e.atom && out !== "") segments.push({ virtualStart: start, virtualEnd: text.length, originalStart: from, originalEnd: to, kind: KindAtom })
      else if (e.moved && e.kind === "syntax" && out !== "" && out === original.slice(from, to)) {
        segments.push({ virtualStart: start, virtualEnd: text.length, originalStart: from, originalEnd: to, kind: KindVerbatim })
      }
    }
    cursor = e.end
  }
  verbatim(cursor, original.length)
  const head = r.prefix()
  for (const s of segments) { s.virtualStart += head.length; s.virtualEnd += head.length }
  return { text: head + text, segments, overlap: -1 }
}

export function exec(ctx: LowerContext): void {
  const t = ctx.ts
  const jsx = ctx.file.virtualExtension === ".tsx"
  const module = typeof ctx.options.preludeModule === "string" ? ctx.options.preludeModule : PreludeModule
  const prior = ctx.prelude.take(module)
  const p = project(t, ctx.source, ctx.tokens, jsx, prior)
  const r = new ExecRendering(p.names, effectGlobals(p))
  // Helpers an earlier stage wrote are in its text already: the prefix imports them.
  for (const key of prior.keys()) if (key.startsWith("$")) r.used.add(key)
  const lowered = new ExecLowering(p)
  const rendered = render(lowered.edits, p.text, r)
  if (rendered.overlap >= 0) {
    ctx.report({ start: rendered.overlap, length: 0, code: CodeUnprojectedForm,
      message: "The executable rendering produced invalid or overlapping edits here; the file emits no JavaScript." })
    return
  }
  const segments = withoutKeywords(rendered.segments, p.keywords)
  for (const s of splices(rendered.text, segments, ctx.source)) {
    const parts = s.parts.map(part => typeof part === "string" ? part : { from: part.from, to: part.to })
    if (s.atom) ctx.edit.replace(s.start, s.end, parts, {})
    else if (s.start === s.end) ctx.edit.insert(s.start, parts)
    else ctx.edit.replace(s.start, s.end, parts)
  }
  for (const d of [...p.diagnostics, ...p.doDiagnostics, ...p.lateDiagnostics]) ctx.report({ start: d.start, length: d.length, code: d.code, message: d.message })
}
