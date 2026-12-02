// vibelang-lang-agent/mcp (design 10.8), implemented by package mcp.
import type { KitContext, LoadedLanguage } from "vibelang-lang-cli"
export const TOOL_NAMES: readonly ["check", "run", "explain", "definition", "attempts", "context", "grammar", "skill"]
/**
 * Runs the stdio MCP server until the client disconnects. The `run` tool is registered only when options.run is
 * true. `context` supplies the command table and bin for the `skill` tool; default: kitContext(loaded).
 * Source received over MCP is untrusted: every lowering uses `noFiles: true`.
 */
export function serveMcp(loaded: LoadedLanguage, options?: { readonly run?: boolean; readonly live?: boolean; readonly http?: number; readonly context?: KitContext }): Promise<void>
/** Additive (package mcp): one candidate row of the `attempts` tool. */
export interface AttemptRow {
  readonly index: number
  readonly ok: boolean
  readonly errors: number
  readonly warnings: number
  readonly ruleViolations: number
  readonly undecided: number
  readonly byCode: Readonly<Record<string, number>>
  readonly tokens: number
  readonly lowered: string
}
/** Additive (package mcp): the deterministic ranking of `attempts` (ok first, then fewer errors, fewer rule violations, fewer tokens, lower index). Pure. */
export function rankAttempts(rows: ReadonlyArray<Pick<AttemptRow, "index" | "ok" | "errors" | "ruleViolations" | "tokens">>): number[]
/**
 * Additive (package mcp): text sent back to the untrusted client with no path of the server's file system: the
 * language root (and its file URL) becomes `.`, any absolute path up to a `node_modules/` becomes `node_modules/`,
 * and the home directory becomes `~`. Applied to the run tool's stdout and stderr and to every error result.
 */
export function hide(root: string, text: string): string
