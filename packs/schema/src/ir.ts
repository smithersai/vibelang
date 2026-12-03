// The schema expressions a declaration lowers to, as the Go parser builds them (typescript/tsc/internal/parser,
// vibelangSchemaOf and friends): synthesized Schema members and calls, source stretches, object and array
// literals. Each node keeps the Go node's range (pos is the full start, leading trivia included), which the
// diagnostics read.

/** A library binding a written type name may select (ast.SchemaGenericReference). */
export interface Ref {
  readonly arity: 0 | 1 | 2
  /** The written type name: start of its first token, end, and its parts (`globalThis.Date` -> two parts). */
  readonly name: { readonly start: number; readonly end: number; readonly parts: readonly string[] }
  readonly library?: Expr
  readonly legacy: boolean
}

interface Ranged { pos: number; end: number; refs?: Ref[] }

/** `Schema.<name>`; flagged placeholders draw SC2109 (unknown) or SC1505 (never). */
export interface Member extends Ranged { readonly k: "member"; readonly name: string; readonly flag?: "unknown" | "never" }
export interface Call extends Ranged { readonly k: "call"; readonly callee: Expr; readonly args: readonly Expr[] }
/** Written source text: a literal, or a name (`check`) whose value must be a schema. */
export interface Src extends Ranged { readonly k: "src"; readonly check: boolean }
export interface Obj extends Ranged { readonly k: "obj"; readonly props: readonly Prop[] }
export interface Arr extends Ranged { readonly k: "arr"; readonly items: readonly Expr[] }
/** `Schema.Defect().pipe(Schema.refine($isError))`, VIP-44's Error. */
export interface DefectError extends Ranged { readonly k: "error" }
export type Expr = Member | Call | Src | Obj | Arr | DefectError

/** A property key: written text, `["__proto__"]` around written `__proto__` (bracket "quote" or "plain"), or text. */
export type Key =
  | { readonly kind: "src"; readonly start: number; readonly end: number }
  | { readonly kind: "proto"; readonly start: number; readonly end: number; readonly quote: boolean }
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "atom"; readonly start: number; readonly end: number; readonly text: string }
export interface Prop { readonly key: Key; readonly value: Expr }

export interface Span { readonly pos: number; readonly end: number }

export const member = (name: string, at: Span, flag?: "unknown" | "never"): Member => ({ k: "member", name, pos: at.pos, end: at.end, flag })

/** vibelangSchemaCall: `Schema.<name>(args)`, spanning its anchor and its arguments. */
export function call(name: string, anchor: Span, ...args: Expr[]): Call {
  const pos = args.length ? Math.min(anchor.pos, args[0].pos) : anchor.pos
  const end = args.length ? Math.max(anchor.end, args[args.length - 1].end) : anchor.end
  return { k: "call", callee: member(name, anchor), args, pos, end }
}

export const isCallOf = (e: Expr, name: string): e is Call => e.k === "call" && e.callee.k === "member" && e.callee.name === name

export function addRef(e: Expr, ref: Ref): void { (e.refs ??= []).push(ref) }
