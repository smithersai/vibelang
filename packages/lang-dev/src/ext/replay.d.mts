// vibelang-lang-dev/ext/replay (design 10.5, 13.4), implemented by package replay.
import type { LoadedLanguage, RunOptions, Extension } from "vibelang-lang-cli"
/** The RunOptions.provide that replays (or records) every `run.effects` service with Test.replayService / Test.recordService (13.4). Pure. */
export function replayProvide(loaded: LoadedLanguage, options: { readonly fixture: string; readonly record: boolean }): NonNullable<RunOptions["provide"]>
/** Replays every example that has a fixture and compares stdout; used by `test`, by quality and by MCP. */
export function replayExamples(loaded: LoadedLanguage): Promise<ReadonlyArray<{ readonly example: string; readonly ok: boolean; readonly detail?: string }>>
export const extension: Extension
