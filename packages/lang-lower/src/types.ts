// The pack hook API (plugin-architecture-plan.md, "Runtime contract"). A pack's hook module exports any of
// `lower`, `check` and `emit`; lang-mapper calls them with the contexts below. Offsets are UTF-16 code-unit
// offsets into JavaScript strings; the server converts them at the protocol edge when the host picked UTF-8.
import type ts from "typescript"

/** Per-span editor feature flags (Volar CodeInformation). Every flag defaults to true. */
export interface SpanFeatures {
  /** Show TypeScript diagnostics on this span; false emits an ignore diagnosticDirective over it. */
  readonly verify?: boolean
  /** Go-to-definition, references, rename. False on duplicate synthetic copies. */
  readonly navigation?: boolean
  /** Completions and signature help. False inside synthetic boilerplate. */
  readonly completion?: boolean
  /** Hover, inlay hints, semantic tokens. */
  readonly semantic?: boolean
}

/** Source text copied into an edit: `[from, to)` of the stage input, mapped verbatim. */
export interface SourceCopy {
  readonly from: number
  readonly to: number
  readonly features?: SpanFeatures
}

/** Synthesized text that no other pack, of this stage or a later one, edits or reports inside (see `edit.freeze`). */
export interface FrozenText {
  readonly frozen: string
}

/** Replacement text: plain synthesized text, or a sequence of synthesized strings, source copies and frozen text. */
export type EditText = string | readonly (string | SourceCopy | FrozenText)[]

/** Where a recognized keyword may stand (spec 3, invariant 1 "typed syntactic slot"). */
export type KeywordSlot = "declaration" | "modifier" | "prefix"

export interface KeywordDefinition {
  readonly word: string
  readonly slot: KeywordSlot
}

/** What the lowering engine reads of a composed language. */
export interface PackLanguage {
  readonly name: string
  readonly codes?: string
  readonly keywords?: readonly KeywordDefinition[]
  readonly options?: Readonly<Record<string, unknown>>
}

export type Category = "error" | "warning" | "suggestion"
export type Severity = Category | "off"

export interface TextEdit {
  readonly fileName?: string
  readonly start: number
  readonly length: number
  readonly newText: string
}

export interface DiagnosticFix {
  readonly description: string
  readonly edits: readonly TextEdit[]
}

/** A pack diagnostic. `code` is the number after the pack's diagnostic prefix; `rule` names a `.lang` rule. */
export interface PackDiagnostic {
  readonly start: number
  readonly length: number
  readonly code: number
  readonly message: string
  readonly rule?: string
  /**
   * The composed pack whose code this is, when the reporting pack does not own it: the code takes that pack's prefix
   * (the effect pack's mapper-wide EK9001, unprojected form, reported by a pack that leaves a form unlowered).
   */
  readonly owner?: string
  readonly category?: Category
  readonly fixes?: readonly DiagnosticFix[]
}

/** One token of the stage input, from TypeScript's scanner (strings, comments, templates and regexes safe). */
export interface Token {
  readonly kind: ts.SyntaxKind
  readonly start: number
  readonly end: number
  readonly text: string
  /** A line break precedes the token. */
  readonly lineBreak: boolean
  /** Index of the matching delimiter for ( ) [ ] { } and template head/tail, else -1. */
  readonly match: number
  /** A paren of an if/while/for/with/switch/catch header. */
  readonly controlHeader: boolean
}

export interface FileInfo {
  /** Absolute file name, forward slashes. */
  readonly fileName: string
  /** `package-name/path/without/extension`, from the nearest package.json (VibeLang service and brand keys). */
  readonly moduleKey: string
  /** Extension of the virtual file this stage lowers into: ".ts" or ".tsx". */
  readonly virtualExtension: string
  /** Name of that virtual file (`main.ts`, `proofs.ts`), and whether its binding marks it `supplemental`. */
  readonly virtual?: string
  readonly supplemental?: boolean
}

export interface LowerContext {
  /** The `typescript` module the host parser uses, so `ast` kinds and `tokens` kinds compare against its SyntaxKind. */
  readonly ts: typeof ts
  /** The stage input: the source file for the first stage, the previous stage's output after that. */
  readonly source: string
  readonly file: FileInfo
  /** The language (pack) this hook belongs to. */
  readonly language: string
  /** Pack options from the composition. */
  readonly options: Readonly<Record<string, unknown>>
  /** TypeScript AST of `source` with every pack keyword of this stage blanked to spaces (same offsets). Lazy. */
  readonly ast: ts.SourceFile
  /** Scanner tokens of `source`. Lazy and shared by the packs of a stage. */
  readonly tokens: readonly Token[]
  /** Offsets of the keyword occurrences the host recognized for this pack, by keyword. */
  readonly keywords: ReadonlyMap<string, readonly number[]>
  /**
   * Splice edits over `source`. Synthesized text of a replacement with `features` maps as an atom onto the
   * replaced range, unless every feature but `verify` is off; otherwise synthesized text maps nothing. `verify: false`
   * suppresses TypeScript diagnostics over the edit's output. Overlapping edits of two packs drop the later pack
   * (EK9901), except an edit inside another pack's replacement that copies none of its source: that text is gone,
   * so the inner edit is moot and only it is dropped.
   */
  readonly edit: {
    replace(start: number, end: number, text: EditText, features?: SpanFeatures): void
    insert(at: number, text: EditText, features?: SpanFeatures): void
    /**
     * Keeps [start, end) as this pack leaves it: edits and diagnostics of other packs strictly inside it, in this
     * stage and the later ones, are dropped (a form vibelangmapper copies without lowering what it holds, such as a
     * computed schema key). `FrozenText` does the same for synthesized text.
     */
    freeze(start: number, end: number): void
  }
  report(diagnostic: PackDiagnostic): void
  /** Adds a supplemental virtual file (type-checked, erased from emit). Its text maps nothing unless `copies` say so. */
  supplemental(name: string, text: EditText): void
  readonly scope: {
    /** A hygienic name: `name`, else `name_1`, `name_2`, ... spelled by no word of the input and no earlier fresh name. */
    fresh(name: string): string
  }
  readonly prelude: {
    /**
     * Imports `name` from `module` at the top of the stage output; returns the local name to write. Options: `type`
     * for a type-only import (its key in `take` is `type <name>`), and `as` (or a string in place of the options)
     * for the local name to use (a prelude name the file does not declare keeps its own spelling); otherwise a fresh
     * name when the file spells `name`.
     */
    use(module: string, name: string, options?: string | { readonly type?: boolean; readonly as?: string }): string
    /**
     * Removes and returns the names used from `module` so far, earlier stages' included (export -> local; type-only
     * imports are keyed `type <name>`), for a pack that writes that module's import itself. A stage that targets
     * another stage hands its prelude on instead of rendering it, so the target's pack writes one import for the
     * names of every stage.
     */
    take(module: string): ReadonlyMap<string, string>
  }
}

export interface CheckDiagnostic {
  readonly index: number
  readonly code: number
  readonly source?: string
  readonly start: number
  readonly length: number
  readonly virtualStart?: number
  readonly virtualLength?: number
  readonly messageText: string
  readonly category: string
}

export type QueryTypeKind = "typeAtOffset" | "symbolAtOffset" | "callSignatureAtOffset" | "isAssignableTo"

export interface QueryTypeRequest {
  readonly kind: QueryTypeKind
  readonly offset: number
  /** Offsets are original-source offsets (default true); false means virtual-file offsets. */
  readonly originalOffset?: boolean
  readonly targetOffset?: number
  readonly targetTypeName?: string
}

export interface QueryTypeResult {
  readonly found: boolean
  readonly typeString?: string
  readonly symbolName?: string
  readonly returnTypeString?: string
  readonly assignable?: boolean
}

export interface CheckFileDiagnostic {
  readonly messageText: string
  readonly start: number
  readonly length: number
  readonly code: number
  readonly category?: Category
  readonly fixes?: readonly DiagnosticFix[]
  /** The `.lang` rule this diagnostic enforces; its configured severity applies. */
  readonly rule?: string
}

export interface CheckFileResult {
  readonly diagnostics?: readonly CheckFileDiagnostic[]
  /** Replace (or, with `replacement: null`, suppress) the host diagnostic at `index`. */
  readonly replaceDiagnostics?: readonly { readonly index: number; readonly replacement: CheckFileDiagnostic | null }[]
}

export interface CheckContext {
  readonly fileName: string
  readonly language: string
  readonly originalText: string
  readonly projectFileNames: readonly string[]
  /** Raw diagnostics of the file, in original coordinates. */
  readonly diagnostics: readonly CheckDiagnostic[]
  readonly options: Readonly<Record<string, unknown>>
  queryType(request: QueryTypeRequest): Promise<QueryTypeResult>
}

export interface EmitContext {
  readonly fileName: string
  readonly outputFileName: string
  readonly kind: "js" | "dts"
  readonly language: string
  readonly text: string
  readonly sourceMap?: string
  readonly options: Readonly<Record<string, unknown>>
}

export interface EmitResult {
  readonly text: string
  readonly sourceMap?: string
}

/** The shape of a pack hook module. */
export interface PackHooks {
  readonly lower?: (ctx: LowerContext) => void
  /**
   * The executable rendering's lowering, run in place of `lower` when lang-mapper renders the file's JavaScript for
   * transformEmit (the projection `lower` writes is for type checking). A pack without it lowers both renderings
   * with `lower`.
   */
  readonly exec?: (ctx: LowerContext) => void
  readonly check?: (ctx: CheckContext) => CheckFileResult | undefined | Promise<CheckFileResult | undefined>
  readonly emit?: (ctx: EmitContext) => EmitResult | undefined | Promise<EmitResult | undefined>
}

/** The host parser's `typescript` namespace, for packs that type the nodes of `ctx.ast` or their own parses. */
export type { ts }

/** The host's SyntaxKind enum and values, for packs that compare token and node kinds. */
export type SyntaxKinds = typeof ts.SyntaxKind
export type SyntaxKind = ts.SyntaxKind
