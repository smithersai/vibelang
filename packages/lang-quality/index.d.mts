// Types of vibelang-lang-quality (design 10.10); the suite is implemented by package quality.
export * from "./src/sample.mjs"
import type { KitContext, LoadedLanguage } from "vibelang-lang-cli"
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
/** Text of the generated `<name>.eval.vibe` and of its cases file (feature 12). Pure. */
export function evalFiles(loaded: LoadedLanguage, options?: { readonly seed?: number }): Readonly<Record<string, string>>
