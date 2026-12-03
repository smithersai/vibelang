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

/** Replacement text: plain synthesized text, or a sequence of synthesized strings and source copies. */
export type EditText = string | readonly (string | SourceCopy)[]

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
  readonly check?: (ctx: CheckContext) => CheckFileResult | undefined | Promise<CheckFileResult | undefined>
  readonly emit?: (ctx: EmitContext) => EmitResult | undefined | Promise<EmitResult | undefined>
}

/** The host parser's `typescript` namespace, for packs that type the nodes of `ctx.ast` or their own parses. */
export type { ts }

/** The host's SyntaxKind enum and values, for packs that compare token and node kinds. */
export type SyntaxKinds = typeof ts.SyntaxKind
export type SyntaxKind = ts.SyntaxKind
