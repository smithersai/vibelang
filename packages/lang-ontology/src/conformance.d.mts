// vibelang-lang-ontology/conformance (design 9.6, 10.4), implemented by package ontology-runtime.
import type { Language } from "vibelang-lang"
/** Text of generated/conformance.vibe, or undefined when no form is extern. */
export function conformanceModule(language: Language, options: { readonly runtime: string }): string | undefined
/** Text of generated/ontology.vibe, or undefined when every object is extern. */
export function ontologyModule(language: Language): string | undefined
