// Types of vibelang-lang, the browser-safe core of the language kit (design 5.1, 8.1, 9.1, 10.1).
// Later packages may add exports; they never change these signatures.
import type { DialectName } from "./src/scan.mjs"
export type { DialectName } from "./src/scan.mjs"

export type Literal = string | number | boolean | readonly Literal[]

export interface LanguageDefinition {
  readonly kit: 1
  /** Package-style name: /^[a-z][a-z0-9-]*$/ */
  readonly name: string
  /** File extension with the dot: ".tweet" */
  readonly extension: string
  readonly doc?: string
  /** Prefix of author-written rule codes, /^[A-Z]{2,4}$/, not LK, TS or EK. Required when any rule exists. */
  readonly codes?: string
  /** `module` is what lowered code imports from. `dev` is the in-repo entry, relative to the package root. */
  readonly runtime: { readonly module: string; readonly dev?: string }
  /** Export every declaration even without `export`. Default true. */
  readonly exportAll?: boolean
  /** Name of the injected field holding the declaration name. Default "name". `false` injects nothing. */
  readonly nameField?: string | false
  readonly enums?: Readonly<Record<string, readonly string[]>>
  /** Keyed by form id. May be empty (ontology-only language). Definition order is documentation order. */
  readonly forms?: Readonly<Record<string, FormDefinition>>
  readonly ontology?: OntologyDefinition
  readonly run?: RunDefinition
  readonly skill?: SkillDefinition
  /** The import prelude of every lowered file (7.1). Without it the namespace is derived from the name and nothing is imported by name. */
  readonly prelude?: PreludeDefinition
  /** Expression and statement rewriters applied to host text and code islands (5.6). Needs vibelang-lang-code. */
  readonly rewrite?: RewriteDefinition
  /**
   * Path of the hooks module, relative to the definition file. Needed only when a form, literal rule or loader names a hook.
   * The object form (`.lang`: `hooks lower via "..."`) adds a pack's lower/exec/check/emit hook modules; `module` is then the kit's.
   */
  readonly hooks?: string | { readonly module?: string; readonly lower?: string; readonly exec?: string; readonly check?: string; readonly emit?: string }
  /** `.lang` composition members (vibelang-lang-dsl): what the language lowers into (default "typescript"), the languages it composes, its bridge. */
  readonly target?: string
  readonly compose?: readonly string[]
  readonly bridge?: {
    readonly rename?: ReadonlyArray<{ readonly from: string; readonly to: string }>
    readonly scope?: ReadonlyArray<{ readonly name: string; readonly inside: string }>
    readonly extends?: ReadonlyArray<{ readonly monad: string; readonly base: string }>
    readonly lift?: ReadonlyArray<{ readonly from: string; readonly to: string; readonly via: string }>
    readonly disallow?: ReadonlyArray<{ readonly a: string; readonly b: string }>
  }
  /** Monads, keyed by color (vibelang-lang-dsl's MonadDefinition). The kit's own lowering ignores them. */
  readonly monads?: Readonly<Record<string, { readonly bind: string; readonly [member: string]: unknown }>>
  /** Forms lowered by a pack hook (vibelang-lang-dsl's SyntaxFormDefinition). The kit's own lowering ignores them. */
  readonly syntaxForms?: Readonly<Record<string, { readonly syntax: readonly unknown[]; readonly keywords?: readonly string[]; readonly slot?: string; readonly lower?: string; readonly doc?: string }>>
  /**
   * Named loaders: effectful steps of lowering (an external compiler, a file read) run on `code:foreign` fields and
   * `from "file"` headers (5.6). `hook` names the default implementation in the hooks module; callers may inject
   * another one under the same name (tests script it). `version` is part of the cache key.
   */
  readonly loaders?: Readonly<Record<string, { readonly hook: string; readonly version: string; readonly options?: Readonly<Record<string, Literal>>; readonly module?: string }>>
  /** Semver range of `vibelang` the language was built for. Default: the exact installed version. */
  readonly compiler?: string
  /** The language's own bin and domain commands, so docs, SKILL and health know them without running the bin. */
  readonly cli?: CliDefinition
}

export interface PreludeDefinition {
  /** Identifier of the namespace import. Default: `__` + the language name with every non-identifier character removed (`__eth`, `__tweetfixture`). */
  readonly namespace?: string
  /** Runtime exports imported by name into every file, unless the file declares or imports that name itself. */
  readonly values?: readonly string[]
  readonly types?: readonly string[]
}

export interface RewriteDefinition {
  /** Token-level rewrites in code: host text, islands and the `${ }` holes of template literals; never inside strings, comments or regex literals. */
  readonly literals?: readonly LiteralRule[]
  /** Statement rewrites: a statement that starts a line inside a `code:block` body is replaced on that line. */
  readonly statements?: readonly StatementRule[]
}
export type LiteralRule =
  /** `<number> <unit>`: `decimals` units scale by a power of ten and accept that many fraction digits (`1.5 ether`); `times` units multiply and accept whole numbers only. */
  | { readonly kind: "unit"; readonly type: "bigint" | "number"; readonly units: Readonly<Record<string, { readonly decimals: number } | { readonly times: string }>> }
  /** A token matching `match` (a regular expression source, anchored by the kit, not followed by a word character). `as` is a template over `$text`, `$lower`, `$upper` (each also `.str`); `hook` may reject the token or replace the text. */
  | { readonly kind: "match"; readonly id: string; readonly match: string; readonly as: string; readonly hook?: string }
export interface StatementRule {
  /** First word of the statement (`require`). */
  readonly keyword: string
  /** Form ids whose `code:block` bodies it applies in. Default: every form with a `code:block` field. */
  readonly forms?: readonly string[]
  readonly pattern: readonly PatternPart[]
  /** Template for the replacement (5.6). The statement's indentation and a trailing `//` comment are kept. */
  readonly as: string
}

export interface CliDefinition {
  /** Bin name printed in usage and docs. Default: the language name. */
  readonly bin?: string
  /**
   * Domain commands the language's bin adds to the kit's (draft, publish-due, ...), keyed by the first word.
   * `subcommands` lists allowed second words (`schedule add`); `flags` lists long flag names without `--`.
   * A command the bin registers through MainOptions.commands but that is missing here is a usage error at start-up.
   */
  readonly commands?: Readonly<Record<string, { readonly summary: string; readonly usage?: string; readonly subcommands?: readonly string[]; readonly flags?: readonly string[] }>>
}

export interface FormDefinition {
  /** Surface keywords. Default [form id]. Two keywords may share one form (tweet, thread). */
  readonly keywords?: readonly string[]
  /** Runtime type name the constant is annotated with. Also the ontology object type. Unique across forms. */
  readonly type: string
  readonly doc?: string
  /**
   * true (default): the runtime module exports `type`; the kit imports it and checks conformance.
   * false: the kit emits the schema itself (used by ontology-only languages).
   */
  readonly extern?: boolean
  readonly header?: HeaderDefinition
  /** A statement with no key fills this field. */
  readonly positional?: string
  /** "required" (default): a `{ }` body is needed. "optional": the body may be omitted when the header already supplies every required field. */
  readonly body?: "required" | "optional"
  /** Keyed by OUTPUT field name. Definition order is emission order. */
  readonly fields: Readonly<Record<string, FieldDefinition>>
  /** Default "record". Every other mode needs vibelang-lang-code (5.6). */
  readonly emit?: EmitDefinition
}

export interface HeaderDefinition {
  /** `keyword Name from Ref`: fills this reference field. */
  readonly from?: string
  /** `keyword Name "string"`: fills this field. On a reference field it declares an anonymous instance of the referenced form (see 5.2). */
  readonly inline?: string
  /** Further ordered header parts after from/inline (5.6). Each is optional in the source unless its field is required. */
  readonly parts?: readonly HeaderPart[]
}
/** `lead` is a literal word before the value (`on CoinToken`). Without `lead` the value itself is matched (`solidity`, or a `( ... )` list for a `code:params` field). */
export interface HeaderPart { readonly lead?: string; readonly field: string }

export type FieldType =
  | "string" | "int" | "number" | "boolean"
  | "word"                      // a bare identifier captured as a string
  | "code:expression" | "code:type" | "code:block" | "code:params" | "code:foreign"   // islands (5.6)
  | string                      // an enum name, or a form `type` name (a reference, emitted as a bare identifier)

export interface FieldDefinition {
  /** Surface key. May contain spaces ("sounds like"). An array gives aliases; the first is canonical. `false`: no keyed statement (header-only or pattern-only). Default: the output name. */
  readonly key?: string | readonly string[] | false
  /** Exactly one of `type` or `pattern` is given. */
  readonly type?: FieldType
  /** Comma-separated values in one statement: `never "a", "b"`. */
  readonly list?: boolean
  /** The statement may appear again and accumulates. Without it a second occurrence is LK0104. */
  readonly repeat?: boolean
  readonly required?: boolean
  /** No default and not required: the field is omitted from the output when absent. */
  readonly default?: DefaultDefinition
  /** A statement matched part by part and emitted as a record of its named parts. With `repeat` the field is an array of such records. */
  readonly pattern?: readonly PatternPart[]
  /** Replaces the derived LK0102 message for this field. */
  readonly error?: string
  readonly doc?: string
  /** Code-bearing forms, see 5.6. */
  readonly as?: string
  readonly collect?: "array" | "object"
  readonly inBody?: boolean
  readonly loader?: string
  /**
   * Scanner dialect of a `code:foreign` body (6.1): a name, or a choice by the value of another field of the header.
   * Default "vibe". eth-lang: `{ by: "language", of: { solidity: "c", vyper: "python" } }`.
   */
  readonly dialect?: DialectName | { readonly by: string; readonly of: Readonly<Record<string, DialectName>> }
  /** What the field means to lazy ontology emission (5.6, 9.7). */
  readonly role?: "key" | "backing" | "title" | "prop" | "link" | "on" | "params" | "body"
}

export type DefaultDefinition =
  | Literal
  | { readonly const: string }                                  // a runtime constant; imported as a value
  | { readonly keyword: Readonly<Record<string, Literal>> }     // chosen by the keyword used
  | { readonly when: Readonly<Record<string, Literal>>; readonly then: Literal; readonly else: Literal }  // one other field equals a literal

export type PatternPart =
  | { readonly name: string; readonly type: FieldType | readonly string[] }   // a captured value; an array is "one of these operators or words"
  | { readonly lit: string }                                                  // a literal operator or word, not captured
  | { readonly optional: readonly PatternPart[] }                             // an optional trailing group

export type EmitDefinition =
  | "record"
  /** `call(meta[, prefix { body })`. `meta` is a template for the first argument; default `{ name: $name.str, ...fields }`. */
  | { readonly call: string; readonly meta?: string; readonly body?: string; readonly prefix?: string }
  /** Lazy ontology emission (5.6, 9.7): the declaration is an object type or an action type. `lead` is a template for parameters the runtime passes before the written ones. */
  | { readonly ontology: "object" | "action"; readonly backing?: string; readonly lead?: string }
  | { readonly hook: string }

export interface RunDefinition {
  /** Function exported by the runtime module: `call(exports, options)` returns an Effect. */
  readonly call: string
  /** Function exported by the runtime module returning the Layer the program runs under: `provide(provideOptions)`. */
  readonly provide?: string
  /** CLI flags of `run` passed as `options`: flag name -> type. */
  readonly options?: Readonly<Record<string, "string" | "boolean" | "number">>
  /** CLI flags passed to `provide`: output key -> { flag, type, negate? }. */
  readonly provideOptions?: Readonly<Record<string, { readonly flag: string; readonly type: "string" | "boolean" | "number"; readonly negate?: boolean }>>
  /**
   * Services exported by the runtime module whose calls are recorded and replayed in tests (feature 16): a service
   * name, or a name with the runtime export that holds its `Test.ServiceSchema` (13.2). A service whose methods
   * take or return anything but plain JSON and BigInt needs the schema.
   */
  readonly effects?: ReadonlyArray<string | { readonly service: string; readonly schema: string }>
}

export interface SkillDefinition {
  /** Token budget (js-tiktoken o200k_base). Default 3000. Over budget is an error, never a trim. */
  readonly budget?: number
  /** Extra don'ts, added after the ones derived from rules. */
  readonly donts?: readonly string[]
  /** Pinned examples: form id -> "path/to/file.ext#DeclarationName". Unpinned forms use the harvest rule (14, feature 4). */
  readonly examples?: Readonly<Record<string, string>>
}

export interface OntologyDefinition {
  /** Overrides for form types (key, title) and form-less object types (with `fields`). */
  readonly objects?: Readonly<Record<string, ObjectDefinition>>
  /** Invariants checked on every declaration of `on`. Keyed by rule id. */
  readonly rules?: Readonly<Record<string, RuleDefinition & { readonly on: string }>>
  readonly actions?: Readonly<Record<string, ActionDefinition>>
  /**
   * Lazy strategy only (9.7): member names a source-declared object may not use for a `prop` or `link`, because the
   * runtime's object reference already has them (eth-lang: key, type, load, toJSON, address, read, write, simulate,
   * events, with). Using one is LK0102 at the member name.
   */
  readonly reserved?: readonly string[]
  /** Lazy strategy only: renames of the runtime constructors the emission calls (default names in 5.6). */
  /** `extend object` blocks of a `.lang` pack: fields added to an object type another language of the composition declares. */
  readonly extensions?: Readonly<Record<string, ObjectDefinition>>
  readonly constructors?: Readonly<Partial<Record<"objectType" | "prop" | "link" | "actionType" | "ObjectRef" | "ObjectType" | "PropBody" | "LinkBody" | "Fx" | "RequireFailed", string>>>
}

export interface ObjectDefinition {
  /** Identity field. Default: the language's nameField. */
  readonly key?: string
  /** Field shown as the label in diagrams and context slices. */
  readonly title?: string
  readonly doc?: string
  /** Only for types with no form. Same FieldDefinition shape; surface options are ignored. */
  readonly fields?: Readonly<Record<string, FieldDefinition>>
}

export interface RuleDefinition {
  /** Author-written, stable: `${codes}${4 digits}`. Unique in the definition. */
  readonly code: string
  /** Optional precondition. The rule is checked only where this is True. */
  readonly when?: Predicate
  readonly require: Predicate
  /** Path whose token anchors the diagnostic. Default: the path of the first failing leaf. */
  readonly at?: string
  readonly message: string
  /** Shown by `explain`. */
  readonly because?: string
  /** ESLint-style severity (.lang `severity`); default "error". */
  readonly severity?: "error" | "warning" | "suggestion" | "off"
  /** ESLint-style auto-fix (.lang `fix replace <path> with "<text>"`). */
  readonly fix?: { readonly replace: string; readonly with: string; readonly description?: string }
}

/** Exactly `Capability.Tier` of vibelang-runtime 0.0.15. */
export type Tier = "sealed" | "compensable" | "irreversible"

export interface ActionDefinition {
  /** Object type the action applies to. Every declaration of this type is a static use site. */
  readonly on: string
  readonly doc?: string
  readonly allowedWhen?: readonly RuleDefinition[]
  /** VIP-58 metadata for the platform effects the action may perform. */
  readonly tier?: Tier
  readonly capabilities?: readonly string[]
  readonly effects?: { readonly reads?: readonly string[]; readonly writes?: readonly string[] }
}

export type Operand = Literal | { readonly path: string }

export type Predicate =
  | { readonly path: string; readonly equals: Operand }
  | { readonly path: string; readonly notEquals: Operand }
  | { readonly path: string; readonly in: readonly Literal[] }
  | { readonly path: string; readonly gt: Operand }
  | { readonly path: string; readonly gte: Operand }
  | { readonly path: string; readonly lt: Operand }
  | { readonly path: string; readonly lte: Operand }
  | { readonly path: string; readonly exists: boolean }        // the field is present (true) or absent (false)
  | { readonly path: string; readonly includes: Literal }       // a list contains the literal
  | { readonly path: string; readonly matches: string }         // regular expression source, tested on a string
  | { readonly path: string; readonly some: Predicate }         // a list has an element satisfying it; inner paths are relative to the element
  | { readonly path: string; readonly every: Predicate }
  | { readonly path: string; readonly count: { readonly equals?: number; readonly gte?: number; readonly lte?: number } }
  | { readonly all: readonly Predicate[] }
  | { readonly any: readonly Predicate[] }
  | { readonly not: Predicate }

/** Superset of `Diagnostic` from `vibelang/project` ({file?, line?, column?, category, code, text}). */
export interface Diagnostic {
  readonly file?: string
  /** 1-based. */
  readonly line: number
  /** 1-based, UTF-16 units. */
  readonly column: number
  readonly endLine?: number
  readonly endColumn?: number
  readonly category: "error" | "warning"
  /** LK####, an author rule code (TW2201), a compiler code (TS####, EK####), or a loader's own code. */
  readonly code: string
  /** First line is the message; further lines are advice. */
  readonly text: string
  /** "loader": reported by a loader (solc, vyper, an ABI reader) and moved to the language file (5.6). */
  readonly origin: "kit" | "vibe" | "loader"
  /** For origin "loader": the loader name ("solidity"). */
  readonly loader?: string
  /** false when the position is a fallback (synthesised text). Absent means exact. */
  readonly exact?: boolean
  /** For origin "vibe": where the compiler reported it in the lowered file. */
  readonly lowered?: { readonly file: string; readonly line: number; readonly column: number }
  /** Rule id for rule violations ("FitsFormat", "publish/TW2201"). */
  readonly rule?: string
  readonly related?: ReadonlyArray<{ readonly file?: string; readonly line: number; readonly column: number; readonly text: string }>
}

// ── definition ────────────────────────────────────────────────────────────
export function defineLanguage<const D extends LanguageDefinition>(definition: D): D

export interface Field {
  readonly name: string                       // output name
  readonly keys: readonly string[]            // canonical first; [] when key is false
  readonly kind: "string" | "int" | "number" | "boolean" | "word" | "enum" | "ref" | "pattern" | "code"
  readonly type?: string                      // enum name, target type, or code kind
  readonly list: boolean
  readonly repeat: boolean
  readonly required: boolean
  readonly definition: FieldDefinition
}
export interface Form {
  readonly id: string
  readonly keywords: readonly string[]
  readonly type: string
  readonly extern: boolean
  /** "record" for record emission; otherwise the plug-in emits it (5.6). */
  readonly emit: "record" | "call" | "block" | "object" | "action" | "hook"
  readonly fields: readonly Field[]           // definition order
  readonly definition: FormDefinition
}
export interface ObjectType { readonly type: string; readonly form?: string; readonly key: string; readonly title?: string; readonly doc?: string; readonly fields: readonly Field[]; readonly declared?: boolean }
export interface Link { readonly from: string; readonly field: string; readonly to: string; readonly many: boolean; readonly required: boolean }
export interface Rule extends RuleDefinition { readonly id: string; readonly kind: "invariant" | "action"; readonly action?: string; readonly on: string }
export interface Action extends ActionDefinition { readonly name: string; readonly rules: readonly Rule[] }

/** Validated, normalised definition. Plain JSON-serialisable data. */
export interface Language {
  readonly kit: 1
  readonly name: string
  readonly extension: string
  readonly codes: string
  /** sha256 hex of the canonical JSON (sorted keys) of `definition`. */
  readonly hash: string
  readonly definition: LanguageDefinition
  readonly forms: readonly Form[]
  /** keyword -> form id */
  readonly keywords: Readonly<Record<string, string>>
  readonly enums: Readonly<Record<string, readonly string[]>>
  readonly objects: readonly ObjectType[]
  readonly links: readonly Link[]
  readonly rules: readonly Rule[]
  readonly actions: readonly Action[]
  /** Operator set of the lexer, longest first. */
  readonly operators: readonly string[]
  /** Prelude namespace identifier and the runtime names imported by name (7.1). */
  readonly prelude: { readonly namespace: string; readonly values: readonly string[]; readonly types: readonly string[]; readonly always: boolean }
  /** true when a form is not record-emitted, a field is `code:*`, or `rewrite` / `loaders` is set: lowering needs vibelang-lang-code. */
  readonly needsCode: boolean
}

/**
 * Never throws. `language` is present only when there are no errors. Diagnostics are LK03xx with `file` = options.file.
 * Additive: with `options.locate` (vibelang-lang-dsl's `locate` of a `.lang` definition) each diagnostic is placed where it says.
 * Additive: with `options.source` (the text of the definition file) each diagnostic is placed where the path its text
 * names is written (locateKeys); without it, at 1:1.
 */
export function validateDefinition(definition: unknown, options?: { readonly file?: string; readonly source?: string; readonly locate?: (keys: ReadonlyArray<string | number>) => { readonly line: number; readonly column: number } }): { readonly language?: Language; readonly diagnostics: readonly Diagnostic[] }
/** Additive: `text` with what the scanner calls non-code blanked (newlines kept), and its string literals with their unquoted values. */
export function codeOf(text: string): { readonly code: string; readonly strings: ReadonlyArray<{ readonly start: number; readonly end: number; readonly value: string }> }
/**
 * Additive: where the value at the key path `keys` (names, and numbers for array elements) is written in the source of
 * an object literal or JSON. Each step is looked for inside the value of the one before, at the least depth; when a
 * step is not written, the deepest key found; with `value`, the first string literal equal to it inside. Else 1:1.
 */
export function locateKeys(text: string, keys: ReadonlyArray<string | number>, value?: string): { readonly line: number; readonly column: number }
export class DefinitionError extends Error { readonly diagnostics: readonly Diagnostic[] }
/** Throws DefinitionError. */
export function compileDefinition(definition: LanguageDefinition): Language
/** JSON Schema (draft 2020-12) of LanguageDefinition, derived from the same shape table as the validator. */
export function definitionJsonSchema(): Readonly<Record<string, unknown>>
export function canonicalJson(value: unknown): string
export function sha256(text: string): string

// ── parse tree ────────────────────────────────────────────────────────────
export interface Span { readonly start: number; readonly end: number }           // UTF-16 offsets, end exclusive
export interface Token extends Span { readonly kind: "word" | "string" | "number" | "op"; readonly text: string; readonly value: string | number }
export interface Island extends Span { readonly kind: "code"; readonly code: "expression" | "type" | "block" | "params" | "foreign"; readonly text: string; readonly dialect: DialectName }
export type Value = Token | Island

export interface Statement extends Span {
  /** Output field name; undefined when the statement was not recognised (a diagnostic was reported) or is host code of a block. */
  readonly field?: string
  /** Key tokens as written; [] for positional and keyless pattern statements. */
  readonly key: readonly Token[]
  /** Values in source order, separators excluded. */
  readonly values: readonly Value[]
  /** Pattern captures by part name. */
  readonly parts?: Readonly<Record<string, Value>>
  /** Set when a statement rule of `rewrite.statements` matched (its keyword). */
  readonly rule?: string
  /** true for a statement of a `code:block` body that is host code. */
  readonly host?: boolean
  readonly ok: boolean
}

export type FieldState =
  | { readonly state: "literal"; readonly value: unknown; readonly source: "written" | "default"; readonly spans: readonly Span[] }
  | { readonly state: "ref"; readonly names: readonly string[]; readonly spans: readonly Span[] }   // one name unless the field is a list
  | { readonly state: "inline"; readonly fields: Readonly<Record<string, FieldState>>; readonly span: Span }
  | { readonly state: "const"; readonly name: string }
  | { readonly state: "code"; readonly island: Island }
  | { readonly state: "records"; readonly records: ReadonlyArray<Readonly<Record<string, Value>>> }  // repeat pattern fields
  | { readonly state: "absent" }
  | { readonly state: "error" }

export interface Declaration extends Span {
  readonly form: string
  readonly keyword: string
  readonly keywordSpan: Span
  readonly type: string
  readonly name: string
  readonly nameSpan: Span
  readonly exported: boolean          // as written
  readonly indent: string
  /** 1-based line of the keyword. */
  readonly line: number
  readonly header: { readonly from?: Token; readonly inline?: Token; readonly parts: Readonly<Record<string, Value>> }
  /** The braces, inclusive, when a body was written. */
  readonly body?: Span
  readonly statements: readonly Statement[]
  readonly comments: readonly Span[]
  /** Every field of the form, after defaults. */
  readonly fields: Readonly<Record<string, FieldState>>
  /** false when an error diagnostic was reported inside this declaration. */
  readonly ok: boolean
}

export interface Program {
  readonly file?: string
  readonly source: string
  readonly declarations: readonly Declaration[]
  /** Host runs between declarations, in order. */
  readonly host: readonly Span[]
  /** Relative specifiers of host imports that end in `<extension>.vibe`, with the imported names. */
  readonly imports: ReadonlyArray<{ readonly specifier: string; readonly names: readonly string[] }>
  /** Names the host text declares or imports at depth 0 (prelude filtering, LK0107). */
  readonly hostNames: readonly string[]
  readonly diagnostics: readonly Diagnostic[]
}

export interface ParseOptions { readonly file?: string; readonly hooks?: Hooks }
/** Never throws. */
export function parse(language: Language, source: string, options?: ParseOptions): Program

// ── lowering ──────────────────────────────────────────────────────────────
export type Segment = readonly [genStart: number, genEnd: number, srcStart: number, srcEnd: number, kind: 0 | 1]

export interface DeclarationIndex {
  readonly kind: string               // the keyword used
  readonly form: string
  readonly type: string
  readonly name: string
  readonly line: number
  readonly exported: boolean          // as emitted
  /** Range of the declaration in the lowered text. */
  readonly lowered: Span
}

/** The seam through which vibelang-lang-code lowers what the core does not (5.6). Pure and synchronous. */
export interface LowerPlugin {
  readonly id: string
  /** Rewrites a run of code (host text, an island, a block body) with the definition's rewriters. Same newline count; segments relative to `text`. */
  rewrite(input: {
    readonly language: Language; readonly text: string; readonly line: number; readonly context: "host" | "island" | "block"; readonly declaration?: Declaration; readonly namespace: string
    /** Added by code-forms: the literal hooks of `rewrite.literals` `match` rules (the eth slice's `checksum`). */
    readonly hooks?: Hooks
    /** Added by code-forms: the parsed program and the offset of `text` in its source, so diagnostics get exact columns. */
    readonly program?: Program
    readonly offset?: number
  }): { readonly text: string; readonly segments: readonly Segment[]; readonly diagnostics: readonly Diagnostic[] }
  /** Emits a declaration whose form is not record-emitted. Same newline count as the declaration's span (LK0108); segments relative to `text`. */
  emit(input: {
    readonly language: Language; readonly program: Program; readonly declaration: Declaration; readonly namespace: string; readonly loaded: Readonly<Record<string, LoaderOutput>>; readonly hooks?: Hooks
    /** Added by code-forms: LowerOptions.exportAll ?? definition.exportAll ?? true, so `export` is emitted as for record forms. */
    readonly exportAll?: boolean
  }): FormHookOutput
}

export interface LowerOptions extends ParseOptions {
  /** Import specifier of the runtime module. Default: language.definition.runtime.module. */
  readonly runtime?: string
  readonly exportAll?: boolean
  /** Loader results keyed `${declaration name}.${field}`, produced by lowerAsync or the CLI's prepare step (5.6). */
  readonly loaded?: Readonly<Record<string, LoaderOutput>>
  /** The code-bearing plug-in (vibelang-lang-code's `plugin`). Without it a declaration that needs it is LK0309 and lowers to blank lines. */
  readonly plugins?: readonly LowerPlugin[]
  /** Untrusted source: `from "file"` inputs are LK0111 and no loader is asked to read a file. */
  readonly noFiles?: boolean
  /** Reuse an existing parse of the same source. */
  readonly program?: Program
}

export interface Lowered {
  readonly code: string
  readonly segments: readonly Segment[]
  readonly declarations: readonly DeclarationIndex[]
  readonly program: Program
  /** program.diagnostics plus lowering diagnostics (syntax, fields, rewriters, loaders). No ontology. */
  readonly diagnostics: readonly Diagnostic[]
  /** Width of the prelude on line 1 (7.1); 0 when none was emitted. */
  readonly preludeLength: number
  readonly imports: { readonly module: string; readonly namespace: string; readonly values: readonly string[]; readonly types: readonly string[] }
}
/** Never throws. */
export function lower(language: Language, source: string, options?: LowerOptions): Lowered

// ── positions and source maps ─────────────────────────────────────────────
export interface Position { readonly line: number; readonly column: number }      // both 1-based, UTF-16 units
export interface MappedPosition extends Position { readonly offset: number; readonly exact: boolean }
export function offsetAt(text: string, position: Position): number
export function positionAt(text: string, offset: number): Position
/** Lowered position (or offset) -> source position. Line 1 is shifted by preludeLength (7.2). */
export function toSource(lowered: Lowered, at: Position | number): MappedPosition
/** Source position (or offset) -> lowered position. `exact` is false when the source position has no lowered counterpart. */
export function toLowered(lowered: Lowered, at: Position | number): MappedPosition

export interface SourceMapV3 { readonly version: 3; readonly file?: string; readonly sources: readonly string[]; readonly sourcesContent?: ReadonlyArray<string | null>; readonly names: readonly string[]; readonly mappings: string }
/** The `.<ext> -> .<ext>.vibe` map of 7.3. `file` and `source` are written as given (relative paths). */
export function sourceMap(lowered: Lowered, options: { readonly file: string; readonly source: string }): SourceMapV3
/** `outer` maps generated JS to the `.vibe` file; `inner` maps the `.vibe` file to the language file. The result maps generated JS to the language file. Pure. */
export function composeSourceMaps(outer: SourceMapV3, inner: SourceMapV3): SourceMapV3
export function decodeMappings(mappings: string): number[][][]
export function encodeMappings(lines: readonly (readonly (readonly number[])[])[]): string

// ── diagnostics ───────────────────────────────────────────────────────────
export function formatDiagnostic(diagnostic: Diagnostic, mode?: "default" | "terse"): string
export function sortDiagnostics(diagnostics: readonly Diagnostic[]): Diagnostic[]

// ── registry field (feature 13) ───────────────────────────────────────────
export interface RegistryField {
  readonly kit: 1
  readonly name: string
  readonly extension: string
  /** Paths are relative to the package root. */
  readonly definition: string
  readonly language: string                    // generated/language.json
  readonly hash: string
  /** Semver range of vibelang. */
  readonly compiler: string
  readonly skill?: string
  readonly grammar?: { readonly lark?: string; readonly treeSitter?: string; readonly textmate?: string }
  readonly explainer?: string
  readonly playground?: string                 // path or https URL
  readonly mcp?: { readonly command?: string; readonly url?: string }
  readonly health?: string                     // path or https URL of health.json
}
export function validateRegistryField(value: unknown): { readonly field?: RegistryField; readonly errors: readonly string[] }
/** npm-style range check for the field's `compiler` range: exact, =, ^, ~, comparisons, x wildcards, `*`, spaces (and) and `||` (or). */
export function satisfies(version: string, range: string): boolean

// ── hooks and loaders (5.6) ───────────────────────────────────────────────
export interface FormHookInput { readonly language: Language; readonly source: string; readonly declaration: Declaration; readonly namespace: string; readonly file?: string }
export interface FormHookOutput {
  readonly text: string
  /** Offsets in `genStart`/`genEnd` are relative to `text`. */
  readonly segments: readonly Segment[]
  readonly diagnostics?: readonly Diagnostic[]
}
export interface LoaderInput {
  readonly loader: string
  /** The island's text; "" for a `from` input. */
  readonly text: string
  /** 1-based source line of the island's first character. */
  readonly line: number
  /** Header parts as written ({ language: "solidity" }). */
  readonly header: Readonly<Record<string, string>>
  /**
   * A `from` path resolved against the source file's directory: absolute when the caller passes the root `file` is
   * relative to (lowerAsync's `root`, which the CLI always passes), so a loader can open it from any working directory.
   */
  readonly path?: string
  readonly file?: string
  readonly declaration: string
  readonly field: string
  readonly options: Readonly<Record<string, Literal>>
}
export interface LoaderDiagnostic {
  /** Either an offset into LoaderInput.text, or a 1-based line and column in the text the loader compiled. */
  readonly offset?: number
  readonly line?: number
  readonly column?: number
  readonly length?: number
  readonly category: "error" | "warning"
  readonly code: string
  readonly text: string
}
export interface LoaderOutput {
  /**
   * JSON value. In a template hole (`$artifact`) a plain object spreads as its members, `key: <json>`, with arrays
   * and objects followed by `as const` (eth-lang's `abi: [...] as const, bytecode: "0x..."`); any other value is
   * `<json> as const`.
   */
  readonly value: unknown
  readonly diagnostics?: readonly LoaderDiagnostic[]
  /**
   * Extra files the result depends on: absolute, or relative to the source file's directory. The CLI's loader cache
   * records their sha256 (and that of a `from` file) and reruns the loader when any of them changes.
   */
  readonly inputs?: readonly string[]
  /** Width of a wrapper the loader put in front of the text on its first line; subtracted from first-line columns. */
  readonly prefixLength?: number
  /** Set by lowerAsync or a prepare step when the loader threw, was missing or reported an error: the declaration lowers to blank lines. */
  readonly failed?: boolean
}
export interface Hooks {
  readonly forms?: Readonly<Record<string, (input: FormHookInput) => FormHookOutput>>
  readonly loaders?: Readonly<Record<string, (input: LoaderInput) => LoaderOutput | Promise<LoaderOutput>>>
  /** Literal hooks of `rewrite.literals` `match` rules (the eth slice's `checksum`). */
  readonly literals?: Readonly<Record<string, (text: string) => { readonly text?: string; readonly error?: string }>>
  /** The loaders' and hooks' own diagnostic codes (a loader's `SOL`), keyed in upper case; `vibe-lang explain` prints them. */
  readonly codes?: Readonly<Record<string, { readonly title: string; readonly explain: string; readonly bad?: string; readonly good?: string }>>
}
