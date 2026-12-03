// Schema expressions as the Go parser builds them; each keeps the Go node's range (pos: full start) for diagnostics.

export interface Ref {
  readonly arity: 0 | 1 | 2
  readonly parts: readonly string[]
  readonly library?: Expr
  readonly legacy: boolean
}
export interface Span { readonly pos: number; readonly end: number }
interface Node extends Span { refs?: Ref[] }
export type Expr = Node & (
  | { readonly k: "member"; readonly name: string; readonly flag?: "unknown" | "never" }
  | { readonly k: "call"; readonly callee: Expr; readonly args: readonly Expr[] }
  | { readonly k: "src"; readonly check: boolean }
  | { readonly k: "obj"; readonly props: readonly Prop[] }
  | { readonly k: "arr"; readonly items: readonly Expr[] }
  | { readonly k: "error" })
export type Key = { readonly kind: "text"; readonly text: string } | ({ readonly start: number; readonly end: number } &
  ({ readonly kind: "src"; readonly field?: number } | { readonly kind: "proto"; readonly quote: boolean } | { readonly kind: "atom"; readonly text: string }))
export interface Prop { readonly key: Key; readonly value: Expr }

export const member = (name: string, at: Span, flag?: "unknown" | "never"): Expr => ({ k: "member", name, pos: at.pos, end: at.end, flag })

export const call = (name: string, at: Span, ...args: Expr[]): Expr & { k: "call" } => ({ k: "call", callee: member(name, at), args,
  pos: args.length ? Math.min(at.pos, args[0].pos) : at.pos, end: args.length ? Math.max(at.end, args[args.length - 1].end) : at.end })

export const isCallOf = (e: Expr, name: string): e is Expr & { k: "call" } => e.k === "call" && e.callee.k === "member" && e.callee.name === name
export const addRef = (e: Expr, ref: Ref): void => { (e.refs ??= []).push(ref) }

export function skipTrivia(text: string, pos: number): number {
  for (let i = pos; i < text.length;) {
    if (/\s|﻿/.test(text[i])) i++
    else if (text.startsWith("//", i)) { const n = text.indexOf("\n", i); i = n < 0 ? text.length : n }
    else if (text.startsWith("/*", i)) { const n = text.indexOf("*/", i + 2); i = n < 0 ? text.length : n + 2 }
    else return i
  }
  return text.length
}

/** vibelangCalleeAnchor: the blanks before the anchor's first token on its line, else all its trivia, else itself. */
export function calleeAnchor(text: string, anchor: Span): Span {
  const start = skipTrivia(text, anchor.pos)
  if (start > anchor.end) return anchor
  let blanks = start
  while (blanks > anchor.pos && (text[blanks - 1] === " " || text[blanks - 1] === "\t")) blanks--
  if (blanks === start) blanks = anchor.pos
  return blanks >= start ? anchor : { pos: blanks, end: start }
}

export const blank = (text: string): string => text.replace(/[^\n\r]/g, " ")
