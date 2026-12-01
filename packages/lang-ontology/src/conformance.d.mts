// vibelang-lang-ontology/conformance (design 9.6, 10.4).
import type { Language } from "vibelang-lang"

/** Text of generated/conformance.vibe, or undefined when no form is extern. */
export function conformanceModule(language: Language, options: { readonly runtime: string; readonly exports?: readonly string[] }): string | undefined
/** Text of generated/ontology.vibe, or undefined when every object is extern. Objects on a cycle of links use the Schema API with thunks. */
export function ontologyModule(language: Language): string | undefined

/** Additive: one checked line of the conformance module. */
export interface ConformanceCheck { readonly line: number; readonly form?: string; readonly type?: string; readonly field?: string; readonly enum?: string; readonly text: string }
/** Additive: the conformance module and what each checked line stands for. `exports` limits the enum checks to the runtime's exported type names (omitted: every enum). */
export function conformanceChecks(language: Language, options: { readonly runtime: string; readonly exports?: readonly string[] }): { readonly text: string; readonly checks: readonly ConformanceCheck[] } | undefined
