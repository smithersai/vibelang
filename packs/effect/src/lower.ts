// The effect pack's lower hook: the Go mapper's projection (vibelangmapper Project) of the effect forms. It reads
// the source (source.ts, bang.ts), walks the parsed file recording a plan (projector.ts and the form modules),
// renders the plan behind the prelude import line, and hands lang-lower the result as splice edits.
import type ts from "typescript"
import type { LowerContext } from "vibelang-lang-mapper"
import { readBangTypes } from "./bang.ts"
import { catchForm, checkCatchPlacement } from "./catch.ts"
import { errorForm } from "./errors.ts"
import { fiberForms, isPreludeForkCall } from "./fibers.ts"
import { functionForms } from "./functions.ts"
import { effectForms } from "./control.ts"
import { render, splices, withoutKeywords } from "./plan.ts"
import { CodeUnprojectedForm, Projector } from "./projector.ts"
import { parseFile, readSource, type SourceToken } from "./source.ts"
import { throwForm, tryForms } from "./try.ts"
import { typeForms } from "./types.ts"

export const PreludeModule = "vibelang-ts-mapper/prelude"

/** Builds the projector of a source text: the reading, the parse and the registered forms. */
export function project(t: typeof ts, source: string, tokens: readonly SourceToken[], jsx: boolean): Projector {
  const reading = readSource(t, source, tokens, jsx)
  const bangs = readBangTypes(t, reading.parse, tokens, jsx)
  const file = parseFile(t, bangs.text, jsx)
  const p = new Projector(t, file, reading, bangs.types)
  p.forms.push(tryForms, errorForm, (q, node) => typeForms(q, node), catchForm, fiberForms, functionForms)
  p.effectForms.push(effectForms, throwForm)
  p.isPreludeForkCall = node => isPreludeForkCall(p, node)
  checkCatchPlacement(p)
  for (const statement of file.statements) {
    p.statement = statement
    p.visit(statement, {})
  }
  return p
}

export function lower(ctx: LowerContext): void {
  const t = ctx.ts
  const jsx = ctx.file.virtualExtension === ".tsx"
  const p = project(t, ctx.source, ctx.tokens, jsx)
  const module = typeof ctx.options.preludeModule === "string" ? ctx.options.preludeModule : PreludeModule
  let rendered = render(p.plan.edits, p.text, p.names, () => p.names.importLine(module))
  let keywords = p.keywords
  if (rendered.overlap >= 0) {
    const overlap = rendered.overlap
    rendered = render([], ctx.source, p.names, () => "")
    keywords = []
    p.diagnostics.push({ start: overlap, length: 0, code: CodeUnprojectedForm,
      message: "The TypeScript 7 mapper produced invalid or overlapping edits here; the file is passed through unchanged." })
  }
  const segments = withoutKeywords(rendered.segments, keywords)
  for (const s of splices(rendered.text, segments, ctx.source)) {
    const parts = s.parts.map(part => typeof part === "string" ? part : { from: part.from, to: part.to })
    if (s.atom) ctx.edit.replace(s.start, s.end, parts, {})
    else if (s.start === s.end) ctx.edit.insert(s.start, parts)
    else ctx.edit.replace(s.start, s.end, parts)
  }
  for (const d of p.diagnostics) ctx.report({ start: d.start, length: d.length, code: d.code, message: d.message })
}
