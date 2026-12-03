// Pack hook API (plugin-architecture-plan.md): hooks export `lower`, `exec`, `check` and/or `emit`; offsets are UTF-16.
import type ts from "typescript"

/** Per-span editor feature flags (Volar CodeInformation). Every flag defaults to true. */
export interface SpanFeatures {
  readonly verify?: boolean
  readonly navigation?: boolean
  readonly completion?: boolean
  readonly semantic?: boolean
}

/** Source text copied into an edit: `[from, to)` of the stage input, mapped verbatim. */
export interface SourceCopy {
  readonly from: number
  readonly to: number
  readonly features?: SpanFeatures
}

/** Synthesized text that no other pack edits or reports inside. */
export interface FrozenText { readonly frozen: string }

/** Plain synthesized text, or a sequence of synthesized strings, source copies and frozen text. */
export type EditText = string | readonly (string | SourceCopy | FrozenText)[]

export type KeywordSlot = "declaration" | "modifier" | "prefix"

export interface KeywordDefinition {
  readonly word: string
  readonly slot: KeywordSlot
}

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

/** Pack diagnostic: `code` is the number after the pack's prefix; `owner` names another pack whose prefix applies. */
export interface PackDiagnostic {
  readonly start: number
  readonly length: number
  readonly code: number
  readonly message: string
  readonly rule?: string
  readonly owner?: string
  readonly category?: Category
  readonly fixes?: readonly DiagnosticFix[]
}

/** One token of the stage input, from TypeScript's scanner. */
export interface Token {
  readonly kind: ts.SyntaxKind
  readonly start: number
  readonly end: number
  readonly text: string
  readonly lineBreak: boolean
  readonly match: number
  readonly controlHeader: boolean
}

export interface FileInfo {
  readonly fileName: string
  readonly moduleKey: string
  readonly virtualExtension: string
  readonly virtual?: string
  readonly supplemental?: boolean
}

export interface LowerContext {
  readonly ts: typeof ts
  readonly source: string
  readonly file: FileInfo
  readonly language: string
  readonly options: Readonly<Record<string, unknown>>
  /** TypeScript AST of `source` with this stage's pack keywords blanked to spaces. Lazy. */
  readonly ast: ts.SourceFile
  /** Scanner tokens of `source`. Lazy and shared by the packs of a stage. */
  readonly tokens: readonly Token[]
  /** Offsets of the keyword occurrences recognized for this pack, by keyword. */
  readonly keywords: ReadonlyMap<string, readonly number[]>
  readonly edit: {
    replace(start: number, end: number, text: EditText, features?: SpanFeatures): void
    insert(at: number, text: EditText, features?: SpanFeatures): void
    freeze(start: number, end: number): void
  }
  report(diagnostic: PackDiagnostic): void
  supplemental(name: string, text: EditText): void
  readonly scope: { fresh(name: string): string }
  readonly prelude: {
    use(module: string, name: string, options?: string | { readonly type?: boolean; readonly as?: string }): string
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
  /** symbolAtOffset: the symbol's declarations (aliases resolved); callSignatureAtOffset: the resolved signature's. */
  readonly declarations?: readonly QueryDeclaration[]
}

/** A declaration behind a queryType answer, in its own file (a mapped file's virtual text). */
export interface QueryDeclaration {
  readonly fileName: string
  /** Offsets of the declaration's first token and end, in the host's encoding of that file. */
  readonly start: number
  readonly end: number
  /** The syntax kind's name: "FunctionDeclaration", "MethodSignature", "ClassDeclaration", … */
  readonly kind: string
  readonly text: string
  /** Name of the nearest enclosing interface, class, module or type alias, if any. */
  readonly containerName?: string
  /** Each JSDoc comment before the declaration, or before the variable statement that declares it. */
  readonly jsDoc?: readonly string[]
  readonly declarationFile?: boolean
  /** A default library file (lib.*.d.ts). */
  readonly defaultLibrary?: boolean
  /** A file the host found by searching node_modules. */
  readonly externalLibrary?: boolean
}

export interface CheckFileDiagnostic {
  readonly messageText: string
  readonly start: number
  readonly length: number
  readonly code: number
  /** The default category; "off" reports nothing unless the project's `rules` option turns the code on. */
  readonly category?: Severity
  readonly fixes?: readonly DiagnosticFix[]
  readonly rule?: string
}

export interface CheckFileResult {
  readonly diagnostics?: readonly CheckFileDiagnostic[]
  readonly replaceDiagnostics?: readonly { readonly index: number; readonly replacement: CheckFileDiagnostic | null }[]
}

export interface CheckContext {
  readonly fileName: string
  readonly language: string
  readonly originalText: string
  readonly projectFileNames: readonly string[]
  readonly diagnostics: readonly CheckDiagnostic[]
  readonly options: Readonly<Record<string, unknown>>
  queryType(request: QueryTypeRequest): Promise<QueryTypeResult>
  /** The `typescript` module `virtual.ast` was parsed with. */
  readonly ts: typeof ts
  /** The file's main virtual: the lowered TypeScript the host type-checked (offsets are virtual offsets). */
  readonly virtual: VirtualView
}

/** The lowered text of a file, its AST (lazy) and the span map back to the source. */
export interface VirtualView {
  readonly text: string
  readonly ast: ts.SourceFile
  /** The source span of virtual `[start, end)` and its fidelity: 0 verbatim, 1 an atom, 2 approximate, 3 synthesized. */
  toOriginal(start: number, end: number): { readonly start: number; readonly end: number; readonly fidelity: number }
}

export interface EmitContext {
  readonly fileName: string
  readonly outputFileName: string
  readonly kind: "js" | "dts"
  readonly language: string
  readonly text: string
  /** The lowered TypeScript the output was emitted from (types written there appear verbatim in a .d.ts). */
  readonly virtualText: string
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
  readonly exec?: (ctx: LowerContext) => void
  readonly check?: (ctx: CheckContext) => CheckFileResult | undefined | Promise<CheckFileResult | undefined>
  readonly emit?: (ctx: EmitContext) => EmitResult | undefined | Promise<EmitResult | undefined>
}

export type { ts }
export type SyntaxKinds = typeof ts.SyntaxKind
export type SyntaxKind = ts.SyntaxKind
