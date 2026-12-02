// vibelang-lang-quality/sample (design 10.10): browser-safe; imports only vibelang-lang.
import type { Language } from "vibelang-lang"
export interface SampleOptions { readonly seed: number; readonly declarations?: number /* default 6 */; readonly forms?: readonly string[] }
export interface Sampled { readonly source: string; readonly names: Readonly<Record<string /* type */, readonly string[]>>; /** Form ids that could not be sampled (code-bearing forms without example text). */ readonly skipped: readonly string[] }
/** Deterministic. Produces a program that parses with no diagnostics and whose references name earlier declarations of the right type. */
export function sampleProgram(language: Language, options: SampleOptions): Sampled
export type MutationKind = "misspell-key" | "drop-required" | "bad-enum" | "wrong-kind" | "duplicate-key" | "dangling-ref" | "wrong-ref-type" | "delete-token" | "swap-tokens"
export interface Mutant { readonly source: string; readonly kind: MutationKind; readonly expect?: string /* the kit code this must raise, when determined */ }
export function mutateProgram(language: Language, sampled: Sampled, options: { readonly seed: number; readonly kinds?: readonly MutationKind[] }): Mutant
/** The syntactic mutation kinds, in the order mutateProgram tries them. */
export const KINDS: readonly MutationKind[]
/** The sampler's deterministic generator: numbers in [0, 1) from a 32-bit seed. */
export function rng(seed: number): () => number
