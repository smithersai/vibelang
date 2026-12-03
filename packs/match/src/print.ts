// Printing lowered forms as splice edits. Each form replaces its source range; the source spans it prints in
// order stay untouched between the edits (so a form nested in an arm value lowers by its own edits), and a
// span printed again or out of order is a mapped copy.
import type ts from "typescript"
import type { LowerContext, SourceCopy } from "vibelang-lang-mapper"
import type { X } from "./ir.ts"

const PRELUDE = "vibelang-ts-mapper/prelude"
export const DECLARATIONS = new Set(["data", "schema", "error", "service", "brand", "task", "workflow"])

/** One lowered form: replace [start, end) with x. A witness is an insert at start. */
export interface Out { start: number; end: number; x: X; witness?: boolean }

/** Names some declaration of the file declares, at any depth (vibelangmapper names.go `declared`). */
export function declaredNames(ctx: LowerContext): Set<string> {
  const t = ctx.ts, names = new Set<string>()
  const members = new Set([t.SyntaxKind.PropertyAssignment, t.SyntaxKind.PropertyDeclaration, t.SyntaxKind.PropertySignature,
    t.SyntaxKind.MethodDeclaration, t.SyntaxKind.MethodSignature, t.SyntaxKind.GetAccessor, t.SyntaxKind.SetAccessor,
    t.SyntaxKind.EnumMember, t.SyntaxKind.PropertyAccessExpression, t.SyntaxKind.ShorthandPropertyAssignment, t.SyntaxKind.JsxAttribute])
  const visit = (node: ts.Node): void => {
    const name = (node as ts.Node & { name?: ts.Node }).name
    if (name && t.isIdentifier(name) && !members.has(node.kind)) names.add(name.text)
    t.forEachChild(node, visit)
  }
  visit(ctx.ast)
  // The host AST masks other packs' declaration keywords, so `data Option { … }` reads as an expression there.
  const tokens = ctx.tokens
  tokens.forEach((tok, i) => {
    const next = tokens[i + 1]
    if (next && !next.lineBreak && next.kind === t.SyntaxKind.Identifier && DECLARATIONS.has(tok.text) && tok.kind === t.SyntaxKind.Identifier) names.add(next.text)
  })
  return names
}

type Part = string | SourceCopy | { from: number; to: number; inOrder: true }

export function emit(ctx: LowerContext, outs: Out[], declared: Set<string>, renamed: Map<string, string>): void {
  const captured = new Set<string>()
  const temp = /\$(?:match|matchCache|matchKey|extracted|is|for|do)\d+\b/g
  const flatten = (x: X, parts: Part[]): void => {
    if (typeof x === "string") { if (x) parts.push(renamed.size ? x.replace(temp, t => renamed.get(t) ?? t) : x); return }
    if (Array.isArray(x)) { for (const y of x as readonly X[]) flatten(y, parts); return }
    const o = x as { src?: { start: number; end: number }; helper?: string; module?: string; capture?: string; read?: string; x?: X }
    if (o.capture) { captured.add(o.capture); if (o.x) { parts.push("void "); flatten(o.x, parts); parts.push("; ") } }
    else if (o.read) flatten(captured.has(o.read) ? o.x! : o.read, parts)
    else if (o.src) parts.push({ from: o.src.start, to: o.src.end })
    else if (o.helper) parts.push(ctx.prelude.use(PRELUDE, o.helper))
    else if (o.module) parts.push(declared.has(o.module) ? ctx.prelude.use(PRELUDE, o.module) : o.module)
  }
  outs.sort((a, b) => a.start - b.start || b.end - a.end)
  // Spans each outer form leaves in place: forms nested in them keep their own edits.
  const kept: [number, number][] = []
  const inside = (o: Out): boolean => kept.some(([s, e]) => o.start >= s && o.end <= e)
  const outer: Out[] = []
  let reach = -1
  for (const o of outs) {
    if (o.witness) { ctx.edit.insert(o.start, render(o, [])); continue }
    if (o.start < reach && !inside(o)) continue
    const parts: Part[] = []
    flatten(o.x, parts)
    let cursor = o.start, pending: (string | SourceCopy)[] = []
    const flush = (to: number): void => {
      if (to > cursor || pending.length) ctx.edit.replace(cursor, to, merge(pending))
      pending = []
    }
    for (const p of parts) {
      if (typeof p === "string") { pending.push(p); continue }
      if (p.from >= cursor && p.to <= o.end) {
        flush(p.from)
        cursor = p.to
        kept.push([p.from, p.to])
      } else pending.push(ctx.source.slice(p.from, p.to)) // a span printed again or out of order: an unmapped copy
    }
    flush(o.end)
    if (o.end > reach) reach = o.end
    outer.push(o)
  }
  function render(o: Out, parts: Part[]): string { flatten(o.x, parts); return parts.filter(p => typeof p === "string").join("") }
}

function merge(parts: readonly (string | SourceCopy)[]): string | (string | SourceCopy)[] {
  const out: (string | SourceCopy)[] = []
  for (const p of parts) {
    if (typeof p === "string" && typeof out[out.length - 1] === "string") out[out.length - 1] += p
    else out.push(p)
  }
  return out.length === 1 && typeof out[0] === "string" ? out[0] : out.length ? out : ""
}
