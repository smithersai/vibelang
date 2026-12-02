// Types of vibelang-lang-quality (design 10.10); the suite is implemented by package quality.
export * from "./src/sample.mjs"
import type { KitContext, LoadedLanguage } from "vibelang-lang-cli"
import type { Language } from "vibelang-lang"
export interface SeededDefect {
  /** A rule code (TW2201) or a syntactic MutationKind. */
  readonly kind: string
  /** The one code the mutant must raise. */
  readonly expect: string
  /** A program that checks clean. */
  readonly base: string
  /** The same program with exactly one defect. */
  readonly mutant: string
}
/**
 * Deterministic and pure (no compiler run): one defect per rule code and per syntactic MutationKind, built from
 * sampleProgram / mutateProgram and, for rules, from the rule's own predicate. `codes` restricts the result.
 * Used by `explain <rule code>` (through a guarded dynamic import), by the `defects` command and by runQuality.
 */
export function seededDefects(loaded: LoadedLanguage, options?: { readonly seed?: number; readonly codes?: readonly string[] }): readonly SeededDefect[]

export interface QualityReport {
  readonly fuzz: { readonly executions: number; readonly findings: readonly string[] }
  readonly properties: Readonly<Record<string, { readonly runs: number; readonly ok: boolean }>>
  readonly defects: ReadonlyArray<{ readonly kind: string; readonly expect: string; readonly got: readonly string[]; readonly ok: boolean }>
  /** One entry per example that has a replay fixture; empty when vibelang-lang-dev's replay extension is not installed. */
  readonly replays: ReadonlyArray<{ readonly example: string; readonly ok: boolean }>
}
export function runQuality(loaded: LoadedLanguage, options: { readonly seed: number; readonly executions: number; readonly programs: number; readonly context?: KitContext }): Promise<QualityReport>
export interface BenchReport { readonly files: number; readonly rounds: number; readonly parseMs: number; readonly lowerMs: number; readonly checkMs: number }
export function bench(loaded: LoadedLanguage, options?: { readonly rounds?: number }): Promise<BenchReport>
/**
 * Text of the generated `<name>.eval.vibe` and of its cases file (feature 12). Pure. Additive (feature 12 audit): also
 * `<name>.eval.record.mjs`, which records the reference answers over a scripted model and writes the baseline, and
 * `options.model`, the seat of the eval's `live` export (default "anthropic:claude-sonnet-5-5").
 */
export function evalFiles(loaded: LoadedLanguage, options?: { readonly seed?: number; readonly model?: string }): Readonly<Record<string, string>>

// ── additions of package quality (additive; design 15.2 rule 3) ──────────────────────────────────────────────────
/**
 * What runQuality returns beyond QualityReport: the seed, the problems behind each failing property, and the checks
 * that could not run (`format-idempotent` and `replays` need vibelang-lang-dev; `replays` is also not run when no
 * example has a recording, rather than passing with nothing checked). `options.programs` defaults to 6 and
 * `options.corpus` (the Fuzz.Store directory, default `<root>/test/corpus/fuzz`) may be given; both are optional
 * fields read at run time, so the declared signature above is unchanged.
 */
export interface QualityRun extends QualityReport {
  readonly seed: number
  readonly defects: ReadonlyArray<QualityReport["defects"][number] & { readonly base?: readonly string[] }>
  readonly replays: ReadonlyArray<{ readonly example: string; readonly ok: boolean; readonly detail?: string }>
  readonly problems: Readonly<Record<string, readonly string[]>>
  readonly skipped: ReadonlyArray<{ readonly property: string; readonly reason: string }>
}
/** True when a report has no fuzz finding and every property, defect and replay is ok (the exit code of `quality`). */
export function passed(report: QualityReport): boolean

/** One stored entry of an Experimental.Fuzz corpus. */
export interface FuzzStoreEntry { readonly kind: "Input" | "Failure"; readonly key: string; readonly text: string }
/** A file-backed Fuzz.Store: `<dir>/<target>/<kind>-<sha256 of key>.json`. Its methods return Effects (effect 4.1.1). */
export function fileStore(dir: string): { readonly load: (target: string) => unknown; readonly save: (target: string, entry: FuzzStoreEntry) => unknown }
export interface FuzzSummary {
  /** The Fuzz report's tag: Passed, Falsified, Flaky, Exhausted or ReplayMismatch. */
  readonly tag: string
  readonly executions: number
  readonly corpus: number
  readonly findings: ReadonlyArray<{ readonly signature: string; readonly message: string; readonly input: unknown }>
}
export interface FuzzOptions { readonly seed: number; readonly executions: number; /** Corpus directory, or false for an in-memory corpus. */ readonly store: string | false; readonly maxFindings?: number }
/** Target `parser`: parse, lower and (code-bearing languages) lowerAsync with scripted loaders on mutated samples and raw text. */
export function fuzzParser(loaded: LoadedLanguage, options: FuzzOptions): Promise<FuzzSummary>
/** Target `structure`: scanner classes and declarations of programs built from tagged atoms equal their construction. */
export function fuzzStructure(loaded: LoadedLanguage, options: FuzzOptions): Promise<FuzzSummary>
/** One program of the `structure` target: its text, its pieces with their scanner class, and its declarations with lines. */
export function structured(language: Language, choice: readonly [seed: number, items: ReadonlyArray<readonly [kind: number, salt: number]>]): { readonly text: string; readonly pieces: ReadonlyArray<readonly [text: string, kind: "code" | "string" | "template" | "comment" | "regex"]>; readonly decls: ReadonlyArray<{ readonly name: string; readonly line: number }> }
