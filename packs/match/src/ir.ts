// The printed form of a lowered match: a tree of synthesized text, source spans (mapped verbatim) and names
// resolved at print time (temporaries, prelude helpers), printed the way vibelangmapper's printer (synth.go)
// prints the Go parser's synthesized match nodes.
import type { Span } from "./parse.ts"

export type X = string | { readonly src: Span } | { readonly helper: string } | { readonly module: string } |
  { readonly capture: string; readonly x: X } | { readonly read: string; readonly x: X } | readonly X[]

/**
 * A subject or part of one, as a pattern reads it. `ident`: an identifier (a temporary, or a capture's read);
 * `id`: an identifier expression (a name, then .name and literal [i]), which a $match const captures.
 */
export interface Read { readonly x: X; readonly ident?: boolean; readonly chain: boolean; readonly id?: boolean; readonly temp?: string; readonly subject?: X; readonly tagOf?: Read }

export type Path = () => Read

export interface Decl { readonly keyword: "const" | "let"; readonly name: X; readonly value?: X; readonly temp: boolean; readonly type?: X; readonly capture?: string }

export interface Step { test?: X; decl?: Decl }

export const helper = (name: string): X => ({ helper: name })
export const call = (callee: X, ...args: X[]): X => [callee, "(", ...args.flatMap((a, i) => i ? [", ", a] : [a]), ")"]
export const paren = (x: X): X => ["(", x, ")"]
export const bin = (left: X, op: string, right: X): X => [left, ` ${op} `, right]
export const join = (tests: readonly X[], op: string): X => tests.slice(1).reduce<X>((acc, t) => bin(acc, op, t), tests[0])
export const prop = (x: X, name: string): X => [x, ".", name]

/** A Read of a synthesized expression. */
export const read = (x: X, chain = false): Read => ({ x, chain })

/** A declaration statement; a capture of an identifier expression prints as `void expr;` (captures.go). */
export const declText = (d: Decl): X => d.capture ? { capture: d.capture, x: d.value! } : [d.keyword, " ", d.name, d.type ? [": ", d.type] : "", d.value !== undefined ? [" = ", d.value] : "", "; "]
