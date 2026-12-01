// Types of vibelang-lang-skill (design 10.7), implemented by package skill.
import type { Diagnostic } from "vibelang-lang"
import type { KitContext, LoadedLanguage, CommandSpec } from "vibelang-lang-cli"

export interface Fence {
  readonly file: string
  /** 1-based line of the opening fence. */
  readonly line: number
  /** First word of the info string. */
  readonly lang: string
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
export interface MarkdownReport { readonly file: string; readonly tokens: number; readonly blocks: readonly FenceResult[]; readonly failures: readonly Diagnostic[] }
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

export interface Example { readonly form: string; readonly file: string; readonly name: string; readonly source: string; readonly lowered: string }
/** One example per form id: the pinned one, else the shortest declaration of that form under examples/ that checks clean, together with the declarations it references. Forms with none are absent. */
export function harvestExamples(loaded: LoadedLanguage): Promise<Readonly<Record<string, Example>>>
export type SectionId = "forms" | "commands" | "enums" | "donts" | "ontology" | "literals"
/** Markdown of one generated section; used for SKILL.md and for marked regions in README and docs. */
export function renderSection(loaded: LoadedLanguage, id: SectionId, context: { readonly commands: readonly CommandSpec[]; readonly bin: string; readonly examples: Readonly<Record<string, Example>> }): string
export function generateSkill(loaded: LoadedLanguage, context: { readonly commands: readonly CommandSpec[]; readonly bin: string }): Promise<{ readonly text: string; readonly tokens: number; readonly budget: number; readonly sections: ReadonlyArray<{ readonly id: string; readonly tokens: number }> }>
/** Parses the skill footer comment. */
export function skillStamp(text: string): { readonly language: string; readonly version: string; readonly hash: string; readonly vibelang: string; readonly kit: string } | undefined
/** The two authoring skills shipped in this package (feature 5): name -> absolute path of its SKILL.md. */
export function authoringSkills(): Readonly<Record<"write-language-skill" | "codebase-to-language", string>>
/** Text of one authoring skill. Used by `skills get <name>` and by the conversion flow's DraftOntology prompt. */
export function authoringSkill(name: "write-language-skill" | "codebase-to-language"): string
