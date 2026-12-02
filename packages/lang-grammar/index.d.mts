// Types of vibelang-lang-grammar (design 10.6), implemented by package grammars.
import type { Language } from "vibelang-lang"
export interface GrammarManifest {
  readonly language: string
  readonly hash: string
  readonly profile: string                       // "forms" | "form:<id>"
  /** Form ids whose required and at-most-once constraints are inside the grammar. */
  readonly exact: readonly string[]
  readonly notEnforced: ReadonlyArray<{ readonly form?: string; readonly kind: "required" | "at-most-once" | "reference" | "rule" | "host" | "foreign" | "hook"; readonly detail: string }>
  /** Added by package grammars: what the kit's parser accepts and the grammar does not (reserved names, code outside the islands). */
  readonly restricted: ReadonlyArray<{ readonly form?: string; readonly kind: "name" | "code"; readonly detail: string }>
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

// Additions of package grammars (wave 1); the signatures above are the foundation's.
/** Words the grammars refuse as a declaration name or reference: form keywords, `export`, `from` and header leads. */
export function reservedWords(language: Language): readonly string[]
/**
 * The kit parser's syntax-only verdict on `source`, restricted to the language one Lark profile describes: the
 * parser's errors minus what the manifest lists as not enforced, host text only blanks and closed comments, no
 * reserved word as a name or reference, references inside `scope` when given, for `form:<id>` exactly one
 * declaration of that form, and code inside the grammar's islands (the manifest's `restricted`). Used by the grammar
 * differential.
 */
export function kitVerdict(language: Language, source: string, options?: Pick<LarkOptions, "profile" | "scope" | "exactLimit">): { readonly accept: boolean; readonly reasons: readonly string[] }
