// Types of vibelang-lang-skill (design 10.7), implemented by package skill.
import type { Diagnostic, Language, Lowered } from "vibelang-lang"
import type { KitContext, LoadedLanguage, CommandSpec } from "vibelang-lang-cli"

export interface Fence {
  readonly file: string
  /** 1-based line of the opening fence. */
  readonly line: number
  /** First word of the info string. */
  readonly lang: string
  /** The whole info string (`ts language.ts`). Added by package skill. */
  readonly info: string
  /** The lines between the fences, directive lines included. */
  readonly text: string
  /** Leading `// name` or `// name: value` comment lines: expect-error, fragment, continues, lowered, file. */
  readonly directives: Readonly<Record<string, string | true>>
}
export function extractFences(markdown: string, file: string): Fence[]
export interface FenceResult {
  readonly fence: Fence
  readonly status: "ok" | "fail" | "fragment" | "expected-error" | "skipped"
  /** Positions are Markdown file lines. */
  readonly diagnostics: readonly Diagnostic[]
}
/** Additive (reconcile-2): an LK0501 of a block that failed to check carries the code the block raised as `cause`. */
export interface MarkdownReport { readonly file: string; readonly tokens: number; readonly blocks: readonly FenceResult[]; readonly failures: ReadonlyArray<Diagnostic & { readonly cause?: string }> }
/**
 * Checks every fence of each file. Language fences (lang = language name or extension without the dot) are lowered
 * (lowerFile, so code-bearing languages work) and type-checked; `vibe` fences are type-checked, or compared with the
 * previous fence's lowering under `// lowered`; lines of `sh`/`bash`/`console` fences and of unlabelled fences (no
 * info string) that start with one of `bins` are parsed against `commands` (LK0504: unknown command, unknown
 * subcommand, or unknown `--flag`); a `ts` fence whose info string contains `language.ts` must pass
 * validateDefinition. Other fences are "skipped". `commands` is KitContext.commands (COMMAND_TABLE plus the
 * language's declared commands), so a documented domain command that the definition declares is a true claim.
 * `bins` defaults to [context.bin, "vibe-lang"]. `requireBlocks`: a file with no checked block is LK0502.
 * `budget`: more tokens is LK0503.
 */
export function checkMarkdown(loaded: LoadedLanguage, files: readonly string[], options: { readonly commands: readonly CommandSpec[]; readonly bin: string; readonly bins?: readonly string[]; readonly requireBlocks?: boolean; readonly budget?: number }): Promise<MarkdownReport[]>

export interface Example {
  readonly form: string; readonly file: string; readonly name: string; readonly source: string; readonly lowered: string
  /** Added by package skill: the example and the declarations it references, in source order. */
  readonly names: readonly string[]
  readonly blocks: ReadonlyArray<{ readonly name: string; readonly source: string }>
  /** Number of fields of the example that defaults filled (picks the record example whose lowering is shown). */
  readonly filled: number
}
/** One example per form id: the pinned one when it checks clean (with what it references), else the shortest declaration of that form under examples/ that checks clean, together with the declarations it references. Forms with none are absent. */
export function harvestExamples(loaded: LoadedLanguage): Promise<Readonly<Record<string, Example>>>
export type SectionId = "forms" | "commands" | "enums" | "donts" | "ontology" | "literals"
/** Markdown of one generated section; used for SKILL.md and for marked regions in README and docs. */
export function renderSection(loaded: LoadedLanguage, id: SectionId, context: { readonly commands: readonly CommandSpec[]; readonly bin: string; readonly examples: Readonly<Record<string, Example>>; /** Added by package skill: the result of literalExamples, for the `literals` section. */ readonly literals?: readonly LiteralExample[] }): string
/** `text` is never trimmed: over budget, `diagnostics` holds LK0503 with the per-section counts. `warnings` names forms without an example. */
export function generateSkill(loaded: LoadedLanguage, context: { readonly commands: readonly CommandSpec[]; readonly bin: string }): Promise<{ readonly text: string; readonly tokens: number; readonly budget: number; readonly sections: ReadonlyArray<{ readonly id: string; readonly tokens: number }>; readonly examples: Readonly<Record<string, Example>>; readonly warnings: readonly string[]; readonly diagnostics: readonly Diagnostic[] }>
/** Parses the skill footer comment. `text` is the sha256 (12 hex) of the skill without its stamp; `skills get` serves a skill whose text no longer matches it only with --allow-mismatch (LK0403). */
export function skillStamp(text: string): { readonly language: string; readonly version: string; readonly hash: string; readonly vibelang: string; readonly kit: string; readonly text?: string } | undefined
/** The two authoring skills shipped in this package (feature 5): name -> absolute path of its SKILL.md. */
export function authoringSkills(): Readonly<Record<"write-language-skill" | "codebase-to-language", string>>
/** Text of one authoring skill. Used by `skills get <name>` and by the conversion flow's DraftOntology prompt. */
export function authoringSkill(name: "write-language-skill" | "codebase-to-language"): string

// ── Added by package skill (additive) ──────────────────────────────────────
/** The one-line synopsis of a form: keywords, a name, the header and the body. */
export function synopsis(form: Language["forms"][number]): string
/**
 * LK0504 problems of one shell line (unknown command, subcommand or `--flag`); `checked` is false when no word starts with
 * one of `bins`. A line of the language's own bin uses the last spec of a name in `commands` (a command the definition
 * declares wins over a kit row of that name, for a bin not built on the kit); a `vibe-lang` line uses the first.
 */
export function commandProblems(line: string, options: { readonly commands: readonly CommandSpec[]; readonly bins: readonly string[]; readonly language?: Language }): { readonly checked: boolean; readonly problems: ReadonlyArray<{ readonly column: number; readonly text: string }> }
export type LiteralRuleDefinition = NonNullable<NonNullable<Language["definition"]["rewrite"]>["literals"]>[number] | NonNullable<NonNullable<Language["definition"]["rewrite"]>["statements"]>[number]
export interface LiteralExample { readonly rule: LiteralRuleDefinition; readonly example?: { readonly from: string; readonly to: string } }
/** One example per rewrite rule, found in the lowerings of examples/ (`lower` defaults to lowerFile). */
export function literalExamples(loaded: LoadedLanguage, options?: { readonly lower?: (loaded: LoadedLanguage, file: string, source: string, options: { readonly file: string }) => Promise<Pick<Lowered, "code" | "segments" | "preludeLength">> | Pick<Lowered, "code" | "segments" | "preludeLength"> }): Promise<readonly LiteralExample[]>
export const AUTHORING: readonly ["write-language-skill", "codebase-to-language"]
/** Lint id (SK01 ...) -> what it requires; exactly the ids write-language-skill documents. */
export const LINTS: Readonly<Record<string, string>>
/** The SK lints of one page. `fresh` enables SK02; `definitionLints` adds SK03 to SK05 (with `examples`). */
export function lintPage(loaded: LoadedLanguage, file: string, text: string, options: { readonly fresh?: string; readonly examples?: Readonly<Record<string, Example>>; readonly definitionLints?: boolean }): Diagnostic[]
export interface SkillEntry { readonly name: string; readonly kind: "authoring" | "compiler" | "language"; readonly version?: string; readonly path?: string; readonly root?: string; readonly shadowedBy?: string }
/** Every skill `skills get` can print from `cwd`: the authoring skills, the compiler's, installed languages. */
export function skillList(cwd: string): readonly SkillEntry[]
/** `{ text, json }`, or `{ code: 2 | 3, error }`; exit 3 is LK0403 (stamp hash or compiler range mismatch) unless allowMismatch. */
export function getSkill(cwd: string, name: string, options?: { readonly allowMismatch?: boolean }): { readonly text?: string; readonly json?: Readonly<Record<string, unknown>>; readonly warning?: string; readonly code?: number; readonly error?: string }
/** npm-style semver range test (exact, ^, ~, comparisons, x ranges, `||`). */
export function satisfies(version: string, range: string): boolean
