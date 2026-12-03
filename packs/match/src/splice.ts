// The lowered forms as splice edits (spec 5B): each form replaces its own range and leaves the source spans it
// prints in order untouched; declarations a form adds elsewhere (a binding is's lets) are insertions.
import type ts from "typescript"
import type { LowerContext, SourceCopy } from "vibelang-lang-mapper"
import type { X } from "./compile.ts"
import type { Span } from "./parse.ts"

export const PRELUDE = "vibelang-ts-mapper/prelude"
export const DECLARATIONS = new Set(["data", "schema", "error", "service", "brand", "task", "workflow"])

/** A lowered form: replace [start, end) with x; an insertion writes x at start, before a replacement there. */
export interface Out { start: number; end: number; x: X; insert?: boolean }

/** Names some declaration of the file declares, at any depth (vibelangmapper names.go `declared`). */
function declared(ctx: LowerContext): Set<string> {
  const t = ctx.ts, names = new Set<string>(), S = t.SyntaxKind
  const members = new Set([S.PropertyAssignment, S.PropertyDeclaration, S.PropertySignature, S.MethodDeclaration, S.MethodSignature,
    S.GetAccessor, S.SetAccessor, S.EnumMember, S.PropertyAccessExpression, S.ShorthandPropertyAssignment, S.JsxAttribute])
  const visit = (node: ts.Node): void => {
    const name = (node as ts.Node & { name?: ts.Node }).name
    if (name && t.isIdentifier(name) && !members.has(node.kind)) names.add(name.text)
    t.forEachChild(node, visit)
  }
  visit(ctx.ast)
  // The host AST masks other packs' declaration keywords: `data Option { … }` reads as an expression there.
  ctx.tokens.forEach((tok, i) => { if (DECLARATIONS.has(tok.text) && ctx.tokens[i + 1]?.kind === S.Identifier && !ctx.tokens[i + 1].lineBreak) names.add(ctx.tokens[i + 1].text) })
  return names
}

/**
 * Writes outs as edits: each replaces its range, leaving the source spans it prints in order untouched between its
 * edits (so a form nested in an arm value lowers by its own); a span printed again or out of order is a copy.
 * A temporary the file spells takes the next free number (freshenVibeLangTemps), counting on from `counter`.
 */
export function emit(ctx: LowerContext, outs: Out[], temps: readonly string[], counter: number): void {
  const tokens = ctx.tokens, text = ctx.source, K = ctx.ts.SyntaxKind
  const spelled = new Set(tokens.filter(t => t.kind === K.Identifier).map(t => t.text)), names = new Set(temps), renamed = new Map<string, string>()
  for (const name of temps) {
    if (renamed.has(name) || !spelled.has(name)) continue
    let fresh: string
    do fresh = name.replace(/\d+$/, "") + ++counter; while (spelled.has(fresh) || names.has(fresh))
    names.add(fresh)
    renamed.set(name, fresh)
  }
  const declaredNames = declared(ctx), captured = new Set<string>(), kept: [number, number][] = []
  type Part = string | SourceCopy
  const flatten = (x: X, parts: Part[]): void => {
    if (typeof x === "string") { if (x) parts.push(renamed.size ? x.replace(/\$(match|matchCache|matchKey|extracted|is|do|for)\d+(Source\d*)?\b/g, t => renamed.get(t) ?? t) : x); return }
    if (Array.isArray(x)) { for (const y of x as X[]) flatten(y, parts); return }
    const o = x as { src?: Span; helper?: string; module?: string; capture?: string; read?: string; x?: X }
    if (o.capture) { captured.add(o.capture); if (o.x) flatten(["void ", o.x, "; "], parts) }
    else if (o.read) flatten(captured.has(o.read) ? o.x! : o.read, parts)
    else if (o.src) parts.push({ from: o.src.start, to: o.src.end })
    else if (o.helper) parts.push(ctx.prelude.use(PRELUDE, o.helper))
    else if (o.module) parts.push(declaredNames.has(o.module) ? ctx.prelude.use(PRELUDE, o.module) : o.module)
  }
  let reach = -1
  for (const o of outs.sort((a, b) => a.start - b.start || Number(!!b.insert) - Number(!!a.insert) || b.end - a.end)) {
    const parts: Part[] = []
    flatten(o.x, parts)
    if (o.start < reach && !kept.some(([s, e]) => o.start >= s && o.end <= e)) continue
    if (o.insert) { ctx.edit.insert(o.start, parts.map(p => typeof p === "string" ? p : text.slice(p.from, p.to)).join("")); continue }
    let cursor = o.start, pending: Part[] = []
    const flush = (to: number): void => {
      if (to > cursor || pending.length) ctx.edit.replace(cursor, to, pending.reduce<Part[]>((a, p) => typeof p === "string" && typeof a.at(-1) === "string" ? [...a.slice(0, -1), a.at(-1) + p] : [...a, p], []))
      pending = []
    }
    for (const p of parts) {
      if (typeof p === "string") pending.push(p)
      else if (p.from >= cursor && p.to <= o.end) { flush(p.from); cursor = p.to; kept.push([p.from, p.to]) }
      else pending.push(text.slice(p.from, p.to))
    }
    flush(o.end)
    reach = Math.max(reach, o.end)
  }
}
