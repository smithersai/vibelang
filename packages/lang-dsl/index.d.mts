// Types of vibelang-lang-dsl: the `.lang` front-end (lang-dsl-spec 2-4). The Composition type and formatLang are
// vibelang-lang-compose's.
// The IR is the kit's LanguageDefinition (vibelang-lang) plus the additions declared here. Later versions may add
// optional members; they never change or remove these.

/** A literal of the definition format. */
export type Literal = string | number | boolean | readonly Literal[]

/** One part of a syntax pattern: a literal word or operator, a capture (with a kit field type or none), an optional group or alternatives. */
export type SyntaxPart =
  | { readonly lit: string }
  | { readonly name: string; readonly type?: string | readonly string[] }
  | { readonly optional: readonly SyntaxPart[] }
  /** `( a | b c )`: one of the alternatives. */
  | { readonly oneOf: readonly (readonly SyntaxPart[])[] }

/** `form <id> { syntax ...; lower via "..." }`: a form lowered by a pack hook, not by the kit's record lowering. */
export interface SyntaxFormDefinition {
  /** Default: the first literal of `syntax`, else the form id. */
  readonly keywords?: readonly string[]
  /** Syntactic slot the keyword occupies. Default "declaration" for a word, "operator" otherwise. */
  readonly slot?: "declaration" | "statement" | "expression" | "member" | "type" | "operator" | string
  readonly syntax: readonly SyntaxPart[]
  /** Module path of the lowering hook, relative to the `.lang` file. */
  readonly lower?: string
  readonly doc?: string
}

/** `monad <name> { ... }`: the monad's name is its color keyword (`effect`). */
export interface MonadDefinition {
  /** The bind keyword (`try`). */
  readonly bind: string
  readonly doc?: string
  /** `combinators all -> Effect.all, race -> Effect.race`: bind-qualified combinators (`try.all`) and what they call. */
  readonly combinators?: Readonly<Record<string, string>>
  /** `throw -> Effect.fail`. */
  readonly throw?: string
  /** The monad's type, as written (`Effect<A, E = never, R = never>`). */
  readonly type?: string
  /** The return-type shorthand, as written (`A ! E ! R`). */
  readonly return?: string
  /** `lower run $gen, bind yield*`. */
  readonly lower?: { readonly run?: string; readonly bind?: string }
  /** The color must be written (`effect function`), never inferred. */
  readonly explicitColor?: boolean
  /** Host colors the monad may not combine with (`async`). */
  readonly disallow?: readonly string[]
  readonly diagnostics?: Readonly<Record<string, { readonly code: string; readonly message: string }>>
}

/** `<language>.<name>` references in a bridge. */
export interface BridgeDefinition {
  readonly rename?: ReadonlyArray<{ readonly from: string; readonly to: string }>
  readonly scope?: ReadonlyArray<{ readonly name: string; readonly inside: string }>
  readonly extends?: ReadonlyArray<{ readonly monad: string; readonly base: string }>
  readonly lift?: ReadonlyArray<{ readonly from: string; readonly to: string; readonly via: string }>
  readonly disallow?: ReadonlyArray<{ readonly a: string; readonly b: string }>
}

/** Pack hook modules (plugin-architecture plan, runtime contract). `module` is the kit's own hooks module. */
export interface HooksDefinition {
  readonly module?: string
  readonly lower?: string
  /** The executable rendering's lowering (lang-mapper's transformEmit), in place of `lower`. */
  readonly exec?: string
  readonly check?: string
  readonly emit?: string
}

/** ESLint-style auto-fix of a rule: replace the value at `replace` (a path) with `with`. */
export interface RuleFix { readonly replace: string; readonly with: string; readonly description?: string }
export type Severity = "error" | "warning" | "suggestion" | "off"

/**
 * The definition a `.lang` `language` block compiles to: vibelang-lang's LanguageDefinition (kit 1) plus the members
 * below. `extension` comes from the first plain `file "*.x" { virtual main.ts = <language>(self) }` binding, so a
 * language with no such binding (a pack) has none. Rules (ontology.rules and actions' allowedWhen) may carry
 * `severity?: Severity` and `fix?: RuleFix`; `ontology.extensions` holds `extend object` blocks; loaders may carry `module`.
 */
export interface LangDefinition {
  readonly kit: 1
  readonly name: string
  readonly extension?: string
  /** What the language lowers into. Absent means "typescript". */
  readonly target?: string
  readonly compose?: readonly string[]
  readonly bridge?: BridgeDefinition
  readonly monads?: Readonly<Record<string, MonadDefinition>>
  readonly syntaxForms?: Readonly<Record<string, SyntaxFormDefinition>>
  /** A string is the kit's hooks module (as before); the object form adds the pack hooks. */
  readonly hooks?: string | HooksDefinition
  /** Always present; `{}` for a language with no record forms. */
  readonly forms: Readonly<Record<string, unknown>>
  readonly [member: string]: unknown
}

export type VirtualSource =
  | { readonly self: true }
  | { readonly blocks: string }
  | { readonly extract: string; readonly from: VirtualSource }

export interface VirtualFile {
  /** `main.ts`, `proofs.ts`, `contract.sol`. */
  readonly name: string
  /** The language that projects `source` into this file; absent for an extracted embedded file. */
  readonly language?: string
  readonly source: VirtualSource
  /** Type-checked by TypeScript, erased from emit. */
  readonly supplemental?: true
}

/** `file "<glob>" [when directive "@x"] { virtual ... }` (Volar style). */
export interface FileBinding {
  readonly glob: string
  readonly directive?: string
  readonly virtuals: readonly VirtualFile[]
}

/** What a `.lang` file holds. */
export interface LangDocument {
  readonly languages: readonly LangDefinition[]
  readonly files: readonly FileBinding[]
}

/** Kit-shaped diagnostic. `.lang` syntax is LK06xx, composition LK07xx. Lines and columns are 1-based. */
export interface LangDiagnostic {
  readonly file?: string
  readonly line: number
  readonly column: number
  readonly endLine?: number
  readonly endColumn?: number
  /** UTF-16 offsets, end exclusive (syntax diagnostics only). */
  readonly start?: number
  readonly end?: number
  readonly category: "error"
  readonly code: string
  readonly text: string
  readonly origin: "kit"
  /** Composition diagnostics (vibelang-lang-compose): the language the problem is in. */
  readonly language?: string
}

/** Never throws. */
export function parseLang(text: string, options?: { readonly file?: string }): {
  readonly document: LangDocument
  readonly diagnostics: readonly LangDiagnostic[]
  /** Where an IR path of the document's languages (["forms", "tweet"]) is written; the deepest written prefix. */
  readonly locate: (path: readonly (string | number)[]) => { readonly line: number; readonly column: number; readonly start: number; readonly end: number }
}
/** Throws LangError when there is any diagnostic. */
export function compileLang(text: string, options?: { readonly file?: string }): LangDocument
export function definitionOf(document: LangDocument, name?: string): LangDefinition | undefined
/** Where an IR path of a definition made by parseLang is written, or undefined for any other object. */
export function locate(definition: object, path: readonly (string | number)[]): { readonly file?: string; readonly line: number; readonly column: number } | undefined
export class LangError extends Error { readonly diagnostics: readonly LangDiagnostic[] }
/** The non-enumerable key under which a parsed definition carries its `locate` function: Symbol.for("vibelang.lang.locate"). */
export const LOCATE: unique symbol

// vibelang-lang-dsl/node
export function readLang(path: string | URL, options?: { readonly file?: string }): LangDocument
/** `D` lets a caller name the kit's type: `readDefinition<LanguageDefinition>(url)` (vibelang-lang). */
export function readDefinition<D extends object = LangDefinition>(path: string | URL, name?: string): D
/** A definition file's value: `.lang` (first language), `.json`, or an ES module's default export (a legacy language.ts). */
export function importDefinition(path: string | URL, options?: { readonly file?: string }): Promise<unknown>
