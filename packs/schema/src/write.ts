// Writing schema expressions (vibelangmapper.schemaWrite and replacePieces, schema.go): the text in order, with
// each written name, field key and literal as a source stretch that stays in place, so the span map keeps a
// segment for it. Failed schema decisions are diagnosed at their source (SC2109, SC1505).
import type { PackDiagnostic } from "vibelang-lang-mapper"
import type { Expr, Key, Ref } from "./ir.ts"
import type { Binding } from "./scope.ts"
import { skipTrivia } from "./text.ts"

export const CodeSchemaForm = 2109
export const CodeSchemaNonField = 1505

/** A piece of a projected declaration: generated text, or the source text in [start, end). */
export type Piece = { readonly text: string } | { readonly start: number; readonly end: number; readonly text: string; readonly atom?: boolean }

export interface WriteContext {
  readonly text: string
  /** The local name of effect's Schema module. */
  readonly schema: string
  /** The local name of the prelude's $isError helper (used once asked). */
  isError(): string
  /** The binding of name around the declaration. */
  lookup(name: string): Binding
  readonly diagnostics: PackDiagnostic[]
}

export class Pieces {
  readonly list: Piece[] = []
  write(text: string): void { this.list.push({ text }) }
  source(text: string, start: number, end: number): void { this.list.push({ start, end, text: text.slice(start, end) }) }
  toString(): string { return this.list.map(p => p.text).join("") }
}

const diag = (cx: WriteContext, start: number, end: number, code: number, message: string): void => {
  cx.diagnostics.push({ start, length: end - start, code, message })
}

/** libraryReference: the reference spells a library type no lexical declaration shadows. */
function libraryReference(cx: WriteContext, ref: Ref): boolean {
  const parts = ref.name.parts
  if (parts.length > 2 || parts.length === 2 && parts[0] !== "globalThis") return false
  const name = parts[parts.length - 1]
  if (!(ref.arity === 0 || ref.arity === 1 && name === "ReadonlySet" || ref.arity === 2 && name === "ReadonlyMap")) return false
  return !cx.lookup(parts.length === 2 ? "globalThis" : name).found
}

function checkName(cx: WriteContext, start: number, end: number): void {
  const name = cx.text.slice(start, end)
  if (!cx.lookup(name).known) {
    diag(cx, start, end, CodeSchemaForm, `Cannot establish that ${name} is a schema (SC2109); provide a schema annotation or an explicit Schema value.`)
  }
}

export function writeKey(cx: WriteContext, out: Pieces, key: Key): void {
  if (key.kind === "text") out.write(key.text)
  else if (key.kind === "atom") out.list.push({ start: key.start, end: key.end, text: key.text, atom: true })
  else if (key.kind === "src") out.source(cx.text, key.start, key.end)
  else { out.write(key.quote ? "[\"" : "["); out.source(cx.text, key.start, key.end); out.write(key.quote ? "\"]" : "]") }
}

/** The span of a node as the Go diagnostics report it: from its first token to its end. */
const spanOf = (cx: WriteContext, e: Expr): [number, number] => {
  const start = skipTrivia(cx.text, e.pos)
  return [start, Math.max(start, e.end)]
}

export function write(cx: WriteContext, out: Pieces, e: Expr): void {
  for (const ref of e.refs ?? []) {
    if (ref.library && libraryReference(cx, ref)) { write(cx, out, ref.library); return }
    if (ref.arity === 0) break
    if (!ref.legacy) {
      const [start, end] = spanOf(cx, e)
      diag(cx, start, end, CodeSchemaForm, "This generic schema needs project type bindings; compile it with vibelang.")
      out.write(cx.schema + ".Unknown")
      return
    }
  }
  switch (e.k) {
    case "member": {
      if (e.flag) {
        const [start, end] = spanOf(cx, e)
        if (e.flag === "never") diag(cx, start, end, CodeSchemaNonField, "A schema body contains only typed fields; move this member outside the schema.")
        else diag(cx, start, end, CodeSchemaForm, "This field type has no schema form (SC2109); use an explicit Schema value.")
      }
      out.write(cx.schema + "." + e.name)
      return
    }
    case "error":
      out.write(`${cx.schema}.Defect().pipe(${cx.schema}.refine(${cx.isError()}))`)
      return
    case "call":
      write(cx, out, e.callee)
      out.write("(")
      e.args.forEach((a, i) => { if (i) out.write(", "); write(cx, out, a) })
      out.write(")")
      return
    case "obj":
      if (!e.props.length) { out.write("{}"); return }
      out.write("{ ")
      e.props.forEach((p, i) => { if (i) out.write(", "); writeKey(cx, out, p.key); out.write(": "); write(cx, out, p.value) })
      out.write(" }")
      return
    case "arr":
      out.write("[")
      e.items.forEach((a, i) => { if (i) out.write(", "); write(cx, out, a) })
      out.write("]")
      return
    case "src":
      if (e.check) checkName(cx, e.pos, e.end)
      out.source(cx.text, e.pos, e.end)
  }
}

/**
 * replacePieces: replaces [start, end) with pieces. A source stretch that follows the one before it stays where it
 * is and only the text between two of them is replaced; one out of source order is written as text.
 */
export function replacePieces(replace: (start: number, end: number, text: string, atom?: boolean) => void, start: number, end: number, pieces: readonly Piece[]): void {
  let cursor = start, written = ""
  const flush = (to: number): void => {
    if (written || to > cursor) replace(cursor, to, written)
    written = ""
  }
  for (const p of pieces) {
    if (!("start" in p) || p.end <= p.start || p.start < cursor || p.end > end) { written += p.text; continue }
    flush(p.start)
    if (p.atom) replace(p.start, p.end, p.text, true)
    cursor = p.end
  }
  flush(end)
}
