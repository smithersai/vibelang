// Types of vibelang-lang-compose: compileComposition (lang-dsl-spec 3) and the `.lang` formatter. The IR types are
// vibelang-lang-dsl's, re-exported here. Later versions may add optional members; they never change or remove these.
import type { FileBinding, LangDefinition, LangDiagnostic, LangDocument, Severity } from "vibelang-lang-dsl"
export type * from "vibelang-lang-dsl"

/** Canonical `.lang` text. `parseLang(formatLang(d)).document` deep-equals `d` (vibelang-lang-dsl's parseLang). */
export function formatLang(document: { readonly languages?: readonly object[]; readonly files?: readonly FileBinding[] }): string

export const HOST: "typescript"

/** One claimed syntax slot, after the bridge's renames and scopes. */
export interface SlotEntry {
  readonly slot: "declaration" | "statement" | "expression" | "member" | "type" | "operator" | "color" | "bind" | "unit" | "literal" | string
  /** The keyword, operator, unit name or literal regular expression, as used in source (after `rename`). */
  readonly token: string
  readonly language: string
  /** The form id, statement keyword, unit, literal id or monad name that claims it. */
  readonly owner: string
  /** `<language>.<form>`: the slot is only open inside that form (statement rules with `in`, or a bridge `scope`). */
  readonly context?: string
  /** The token before a bridge `rename`. */
  readonly renamedFrom?: string
}

export interface MonadLattice {
  /** Keyed `<language>.<monad>`. `parents` are the monads it `extends`. */
  readonly monads: Readonly<Record<string, { readonly language: string; readonly name: string; readonly bind: string; readonly parents: readonly string[] }>>
  readonly extends: ReadonlyArray<{ readonly monad: string; readonly base: string }>
  readonly lifts: ReadonlyArray<{ readonly from: string; readonly to: string; readonly via: string }>
  readonly disallow: ReadonlyArray<{ readonly a: string; readonly b: string }>
}

/** The checked composition lang-mapper runs. Plain JSON. */
export interface Composition {
  readonly kit: 1
  /** The composing language (options.root, else the first definition given). */
  readonly root: string
  /** Every language, each before the language it targets (ties: root first, then input order); "typescript" last. */
  readonly order: readonly string[]
  /** Keyed by name, in `order` (without "typescript"). The definitions as given, unchanged. */
  readonly languages: Readonly<Record<string, LangDefinition>>
  /** Every language's bridge entries merged, each with the `language` that declared it. */
  readonly bridge: {
    readonly rename: ReadonlyArray<{ readonly from: string; readonly to: string; readonly language: string }>
    readonly scope: ReadonlyArray<{ readonly name: string; readonly inside: string; readonly language: string }>
    readonly extends: ReadonlyArray<{ readonly monad: string; readonly base: string; readonly language: string }>
    readonly lift: ReadonlyArray<{ readonly from: string; readonly to: string; readonly via: string; readonly language: string }>
    readonly disallow: ReadonlyArray<{ readonly a: string; readonly b: string; readonly language: string }>
  }
  /** Every file binding of the inputs, in order. */
  readonly files: readonly FileBinding[]
  readonly monadLattice: MonadLattice
  /** Diagnostic prefix -> language. */
  readonly diagnosticPrefixes: Readonly<Record<string, string>>
  /** Language -> helper namespace (prelude namespace, default `__<name>`), unique per composition. */
  readonly namespaces: Readonly<Record<string, string>>
  readonly slots: readonly SlotEntry[]
  /** The merged ontology graph: object types with their fields and who extended them, rules and actions. */
  readonly ontology: {
    readonly objects: Readonly<Record<string, { readonly language: string; readonly extendedBy: readonly string[]; readonly fields: Readonly<Record<string, { readonly language: string; readonly type: string }>> }>>
    readonly rules: Readonly<Record<string, { readonly language: string; readonly on: string; readonly code: string; readonly severity: Severity }>>
    readonly actions: Readonly<Record<string, { readonly language: string; readonly on: string }>>
  }
}

export type CompositionInput = LangDefinition | LangDocument
/** Never throws. `composition` is present only when there are no diagnostics. */
export function checkComposition(inputs: CompositionInput | readonly CompositionInput[], options?: { readonly root?: string; readonly files?: readonly FileBinding[] }): { readonly composition?: Composition; readonly diagnostics: readonly LangDiagnostic[] }
/** Throws CompositionError. */
export function compileComposition(inputs: CompositionInput | readonly CompositionInput[], options?: { readonly root?: string; readonly files?: readonly FileBinding[] }): Composition
export class CompositionError extends Error { readonly diagnostics: readonly LangDiagnostic[] }

