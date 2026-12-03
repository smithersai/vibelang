// Writing schema expressions (vibelangmapper.schemaWrite): written names stay in place; failures are SC2109/SC1505.
import type { FrozenText, PackDiagnostic } from "vibelang-lang-mapper"
import { skipTrivia, type Expr, type Key, type Ref } from "./ir.ts"
import type { Binding } from "./scope.ts"

export type Piece = { readonly text: string; readonly start?: number; readonly end?: number; readonly atom?: boolean; readonly frozen?: boolean }

export interface WriteContext {
  readonly text: string
  readonly schema: string
  isError(): string
  lookup(name: string): Binding
  readonly diagnostics: PackDiagnostic[]
  /** A computed key over [start, end) of the field at `field`: the text it is copied as, or undefined when native. */
  computedKey?(start: number, end: number, field: number): string | undefined
}

export class Pieces {
  readonly list: Piece[] = []
  write(text: string): void { this.list.push({ text }) }
  source(text: string, start: number, end: number, atom?: string): void { this.list.push({ start, end, text: atom ?? text.slice(start, end), atom: atom !== undefined }) }
  /** A frozen source stretch (a computed key the fork copies unlowered) that stays in place, whose text is `text`. */
  frozen(start: number, end: number, text: string): void { this.list.push({ start, end, text, frozen: true }) }
  toString(): string { return this.list.map(p => p.text).join("") }
  /** The pieces as synthesized edit text: frozen stretches stay frozen (no later lowering edits them). */
  parts(): (string | FrozenText)[] {
    const out: (string | FrozenText)[] = []
    for (const p of this.list) {
      const last = out.at(-1)
      if (p.frozen) out.push({ frozen: p.text })
      else if (typeof last === "string") out[out.length - 1] = last + p.text
      else out.push(p.text)
    }
    return out
  }
}

function diag(cx: WriteContext, e: { pos: number; end: number }, code: number, message: string): void {
  const start = Math.min(skipTrivia(cx.text, e.pos), e.end)
  cx.diagnostics.push({ start, length: e.end - start, code, message })
}

function library(cx: WriteContext, ref: Ref): boolean {
  const parts = ref.parts, name = parts[parts.length - 1]
  if (parts.length > 2 || parts.length === 2 && parts[0] !== "globalThis") return false
  return (ref.arity === 0 || ref.arity === 1 && name === "ReadonlySet" || ref.arity === 2 && name === "ReadonlyMap") && !cx.lookup(parts[0]).found
}

export function writeKey(cx: WriteContext, out: Pieces, key: Key): void {
  if (key.kind === "text") return out.write(key.text)
  const computed = key.kind === "src" && key.field !== undefined ? cx.computedKey?.(key.start, key.end, key.field) : undefined
  if (computed !== undefined) return out.frozen(key.start, key.end, computed)
  const quote = key.kind === "proto" ? key.quote ? "\"" : "" : undefined
  if (quote !== undefined) out.write("[" + quote)
  out.source(cx.text, key.start, key.end, key.kind === "atom" ? key.text : undefined)
  if (quote !== undefined) out.write(quote + "]")
}

export function write(cx: WriteContext, out: Pieces, e: Expr): void {
  for (const ref of e.refs ?? []) {
    if (ref.library && library(cx, ref)) return write(cx, out, ref.library)
    if (ref.arity === 0) break
    if (!ref.legacy) {
      diag(cx, e, 2109, "This generic schema needs project type bindings; compile it with vibelang.")
      return out.write(cx.schema + ".Unknown")
    }
  }
  const list = (items: readonly Expr[], open: string, close: string): void => {
    out.write(open)
    items.forEach((a, i) => { if (i) out.write(", "); write(cx, out, a) })
    out.write(close)
  }
  switch (e.k) {
    case "member":
      if (e.flag === "never") diag(cx, e, 1505, "A schema body contains only typed fields; move this member outside the schema.")
      if (e.flag === "unknown") diag(cx, e, 2109, "This field type has no schema form (SC2109); use an explicit Schema value.")
      return out.write(cx.schema + "." + e.name)
    case "error": return out.write(`${cx.schema}.Defect().pipe(${cx.schema}.refine(${cx.isError()}))`)
    case "call": write(cx, out, e.callee); return list(e.args, "(", ")")
    case "arr": return list(e.items, "[", "]")
    case "obj":
      if (!e.props.length) return out.write("{}")
      out.write("{ ")
      e.props.forEach((p, i) => { if (i) out.write(", "); writeKey(cx, out, p.key); out.write(": "); write(cx, out, p.value) })
      return out.write(" }")
    case "src": {
      const name = cx.text.slice(e.pos, e.end)
      if (e.check && !cx.lookup(name).known) diag(cx, e, 2109, `Cannot establish that ${name} is a schema (SC2109); provide a schema annotation or an explicit Schema value.`)
      out.source(cx.text, e.pos, e.end)
    }
  }
}

/** replacePieces: a source stretch after the one before it stays in place; only the text between them is replaced. */
export function replacePieces(replace: (start: number, end: number, text: string, atom?: boolean) => void, start: number, end: number, pieces: readonly Piece[]): void {
  let cursor = start, written = ""
  const flush = (to: number): void => { if (written || to > cursor) replace(cursor, to, written); written = "" }
  for (const p of pieces) {
    if (p.start === undefined || p.end === undefined || p.end <= p.start || p.start < cursor || p.end > end) { written += p.text; continue }
    flush(p.start)
    if (p.atom) replace(p.start, p.end, p.text, true)
    cursor = p.end
  }
  flush(end)
}
