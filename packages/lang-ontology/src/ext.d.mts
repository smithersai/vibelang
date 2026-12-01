// vibelang-lang-ontology/ext (design 10.4): the conformance generator and checks (LK0203, LK0507).
import type { Diagnostic } from "vibelang-lang"
import type { Extension, LoadedLanguage } from "vibelang-lang-cli"

export const extension: Extension
/** Additive: LK0203 for every capability or effect pattern Capability.parsePattern rejects (none when vibelang-runtime is not installed). */
export function capabilityDiagnostics(loaded: LoadedLanguage): Promise<readonly Diagnostic[]>
/** Additive: LK0507 for every failing check of the conformance module, compiled with the published compiler. */
export function conformanceDiagnostics(loaded: LoadedLanguage): Promise<readonly Diagnostic[]>
