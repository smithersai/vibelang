// vibelang-lang-dev/format (design 10.5), implemented by package cli-dev.
import type { Language } from "vibelang-lang"
export interface FormatOptions { readonly indent?: string /* default two spaces */ }
/** Prints every declaration canonically (one statement per line, canonical key spelling, comments kept); host text, islands, block host statements, statement-rule lines and foreign bodies are copied byte for byte. Returns the source unchanged when the program has error diagnostics. Idempotent. */
export function formatProgram(language: Language, source: string, options?: FormatOptions): string
/** True when `after` parses to the same forms as `before`: declarations, field states, statement values and comment texts (and, unless `host` is false, the same host text). Used by `fmt --vibe` and the formatter's own guard. */
export function sameForms(language: Language, before: string, after: string, options?: { readonly host?: boolean }): boolean
