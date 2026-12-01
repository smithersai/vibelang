// vibelang-lang-agent/mcp (design 10.8), implemented by package mcp.
import type { KitContext, LoadedLanguage } from "vibelang-lang-cli"
export const TOOL_NAMES: readonly ["check", "run", "explain", "definition", "attempts", "context", "grammar", "skill"]
/**
 * Runs the stdio MCP server until the client disconnects. The `run` tool is registered only when options.run is
 * true. `context` supplies the command table and bin for the `skill` tool; default: kitContext(loaded).
 * Source received over MCP is untrusted: every lowering uses `noFiles: true`.
 */
export function serveMcp(loaded: LoadedLanguage, options?: { readonly run?: boolean; readonly live?: boolean; readonly http?: number; readonly context?: KitContext }): Promise<void>
