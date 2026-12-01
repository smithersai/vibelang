// Types of vibelang-lang-grammar (design 10.6), implemented by package grammars.
import type { Language } from "vibelang-lang"
export interface GrammarManifest {
  readonly language: string
  readonly hash: string
  readonly profile: string                       // "forms" | "form:<id>"
  /** Form ids whose required and at-most-once constraints are inside the grammar. */
  readonly exact: readonly string[]
  readonly notEnforced: ReadonlyArray<{ readonly form?: string; readonly kind: "required" | "at-most-once" | "reference" | "rule" | "host" | "foreign" | "hook"; readonly detail: string }>
  readonly bytes: number
}
export interface LarkOptions {
  readonly profile?: "forms" | `form:${string}`
  /** Closed world: type name -> declared names. Reference terminals become these literals. */
  readonly scope?: Readonly<Record<string, readonly string[]>>
  /** Forms with at most this many non-repeat keyed fields get exact groups by subset construction. Default 6. */
  readonly exactLimit?: number
}
export function larkGrammar(language: Language, options?: LarkOptions): { readonly text: string; readonly manifest: GrammarManifest }
/** path (relative to generated/tree-sitter/) -> text: grammar.js, tree-sitter.json, queries/highlights.scm, queries/injections.scm */
export function treeSitterGrammar(language: Language): Readonly<Record<string, string>>
export function textmateGrammar(language: Language): Readonly<Record<string, unknown>>
