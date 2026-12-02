// vibelang-lang-agent/health (design 10.8), implemented by package health.
import type { Diagnostic } from "vibelang-lang"
import type { KitContext, LoadedLanguage } from "vibelang-lang-cli"
export interface HealthReport {
  readonly ok: boolean
  readonly language: string
  readonly hash: string
  readonly claims: number
  readonly failures: readonly Diagnostic[]
  readonly corpus: { readonly total: number; readonly ok: number; readonly gaps: number; readonly pending: number; readonly failing: number; readonly backlog: ReadonlyArray<{ readonly code: string; readonly count: number; readonly files: readonly string[] }> }
  readonly badge: { readonly schemaVersion: 1; readonly label: "health"; readonly message: string; readonly color: "brightgreen" | "red" }
}
/** Never writes. `health --write` serialises the report to generated/health.json (no timestamps). */
export function health(loaded: LoadedLanguage, context: KitContext): Promise<HealthReport>

// ── Added by package health (additive) ─────────────────────────────────────
/**
 * One claim health checked. `command`: a `<bin> <command> ...` line of a shell or unlabelled fence, or an inline code
 * span (bracketed `[--flag]` included; a `<placeholder>` command or a bare bin is no claim), read wherever the bin
 * starts a segment (`cd x && <bin> ...`, after `VAR=value` prefixes), with `\` continuations joined and fences found at
 * any indent (inside list items too). Every LK0504 that `checkMarkdown` (`skill --check`) reports is reported
 * too (a `<placeholder>` command in a fence included), and a failure both find is reported once; `fence`: a checked language, `vibe` or
 * `language.ts` fence; `region`: a `<!-- vibe-lang:begin <id> -->` region; `build`, `registry`: `build --check` and
 * checkRegistry; `corpus`: an `ok` or `gap` corpus program; `checks`: an extension's `checks`. Paths are root-relative.
 */
export interface HealthClaim { readonly kind: "command" | "fence" | "region" | "build" | "registry" | "corpus" | "checks"; readonly file: string; readonly line: number; readonly text: string }
/**
 * The report of `health` and the claims it counted (`report.claims === claims.length`). Failures are sorted and have
 * no `lowered` positions. A fence failure is LK0501 whose `cause` is the code the block raised (`LK0110`), also named
 * in its text (`LK0110 1.5 days ...`).
 * `build --check`: a stale file is LK0402 at its first line that differs from what `build` generates now (line 1 for a
 * missing file). A generator that throws is reported at line 1 of the definition with the code its message starts with
 * (`LK0503` for a SKILL over budget), else LK0402; the other generators' files are still compared, except package.json,
 * whose registry field depends on the files of the generator that threw. LK0508 is placed at the key or path it names.
 * Corpus counts: `ok` counts `ok` programs that pass; `gaps` and `pending` count markers; `failing` counts programs with
 * an error, whatever their marker;
 * the backlog groups failing programs by each error code, most frequent first. Each `corpus/*.<ext>` program (not
 * subdirectories) is checked alone; a `gap` marker needs an upper-case code (`gap LK0102 <reason>`).
 * Writes nothing but the kit's own gitignored scratch (siblings of checked files, `.vibelang/`).
 */
export function inspectHealth(loaded: LoadedLanguage, context: KitContext): Promise<{ readonly report: HealthReport & { readonly failures: readonly HealthFailure[] }; readonly claims: readonly HealthClaim[] }>
/** A failure of the report; an LK0501 of a fence that failed to check carries the code the block raised as `cause`. */
export type HealthFailure = Diagnostic & { readonly cause?: string }
/** README.md, a hand-written SKILL.md, generated/skills/**\/SKILL.md and docs/**\/*.md that exist, root-relative. */
export function healthDocuments(loaded: LoadedLanguage): string[]
/** Text of generated/health.json: `{ "//": <notice>, ...report }`, two-space JSON, no timestamps or absolute paths. */
export function healthJson(loaded: LoadedLanguage, report: HealthReport, bin?: string): string
/** The plain report: one formatted diagnostic per failure, a summary line and, with `backlog`, the backlog by code. */
export function healthText(report: HealthReport, options?: { readonly backlog?: boolean }): string
