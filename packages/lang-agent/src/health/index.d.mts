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
