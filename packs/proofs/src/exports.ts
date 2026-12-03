// What the supplemental proof file blanks before lowering (proofSupplementalBlanks): top-level export and default
// modifiers and re-export statements, so the file is a module that exports nothing. An anonymous default export
// that holds proof syntax is kept as `void (…)` so its proofs still check.
import type { LowerContext, ts } from "vibelang-lang-mapper"
import type { Scan } from "./scan.ts"

/** Spaces for text, line breaks kept, one per UTF-8 byte as vibelangmapper blanks it. */
export const blankText = (text: string): string => text.replace(/[^\r\n]/gu, c => {
  const point = c.codePointAt(0) ?? 0
  return " ".repeat(point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4)
})

/** True when the next token after end would continue a statement written before it (continuesStatement). */
function continues(ctx: LowerContext, end: number): boolean {
  const next = skipTrivia(ctx.source, end)
  return next < ctx.source.length && "([`+-/".includes(ctx.source[next])
}

export function erasedText(ctx: LowerContext, start: number, end: number): string {
  const text = blankText(ctx.source.slice(start, end))
  return continues(ctx, end) ? ";" + text.slice(1) : text
}

/** The offset of the first non-whitespace, non-comment character at or after pos. */
export function skipTrivia(text: string, pos: number): number {
  for (;;) {
    while (pos < text.length && /\s/.test(text[pos])) pos++
    if (text.startsWith("//", pos)) { while (pos < text.length && text[pos] !== "\n") pos++; continue }
    if (text.startsWith("/*", pos)) { const end = text.indexOf("*/", pos + 2); pos = end < 0 ? text.length : end + 2; continue }
    return pos
  }
}

export interface Blank { readonly start: number; readonly end: number; readonly text: string }

export function supplementalBlanks(ctx: LowerContext, s: Scan): Blank[] {
  const t = ctx.ts, K = t.SyntaxKind, blanks: Blank[] = []
  const span = (node: ts.Node): [number, number] => [s.start(node), s.at(node.end)]
  const holdsProof = (node: ts.Node): boolean => { const [a, b] = span(node); return s.forms.some(f => a <= f.start && f.end <= b) }
  const erase = (node: ts.Node): void => { const [a, b] = span(node); if (a < b) blanks.push({ start: a, end: b, text: erasedText(ctx, a, b) }) }
  const wrap = (from: number, to: number, close: number): void => {
    blanks.push({ start: from, end: to, text: "void (" }, { start: close, end: close, text: ")" })
  }
  for (const statement of s.file.statements) {
    if (t.isExportDeclaration(statement)) { erase(statement); continue }
    if (t.isExportAssignment(statement)) {
      if (!holdsProof(statement)) erase(statement)
      else wrap(s.start(statement), s.start(statement.expression), s.at(statement.expression.end))
      continue
    }
    const modifiers = t.canHaveModifiers(statement) ? t.getModifiers(statement) ?? [] : []
    const exported = modifiers.find(m => m.kind === K.ExportKeyword), byDefault = modifiers.find(m => m.kind === K.DefaultKeyword)
    if (!exported) continue
    const named = (statement as ts.Node & { name?: ts.Node }).name
    if (byDefault && !named) {
      if (!holdsProof(statement)) erase(statement)
      else wrap(s.start(statement), s.at(byDefault.end), s.at(statement.end))
      continue
    }
    for (const m of [exported, byDefault]) if (m) blanks.push({ start: s.start(m), end: s.at(m.end), text: " ".repeat(s.at(m.end) - s.start(m)) })
  }
  return blanks
}
