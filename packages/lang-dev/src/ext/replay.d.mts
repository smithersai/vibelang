// vibelang-lang-dev/ext/replay (design 10.5, 13.4), implemented by package replay.
import type { LoadedLanguage, RunOptions, Extension } from "vibelang-lang-cli"
/**
 * The RunOptions.provide that replays (or records) every `run.effects` service with Test.replayService /
 * Test.recordService (13.4). Pure. `fixture` is absolute or relative to the language root. Optional, additive:
 * `file` is the program the driver runs (its imports are relative to the driver; default an example at the top of
 * examples/), and `flags` fills the language's `run.provide(...)` argument as `vibe-lang run` does.
 */
export function replayProvide(
  loaded: LoadedLanguage,
  options: { readonly fixture: string; readonly record: boolean; readonly file?: string; readonly flags?: Readonly<Record<string, string | boolean | number>> }
): NonNullable<RunOptions["provide"]>
/** Replays every example that has a fixture and compares stdout; used by `test`, by quality and by MCP. */
export function replayExamples(loaded: LoadedLanguage): Promise<ReadonlyArray<{ readonly example: string; readonly ok: boolean; readonly detail?: string }>>
/** Additive (package mcp): the examples/ files of the language, sorted, as absolute paths. */
export function exampleFiles(loaded: LoadedLanguage): string[]
/** Additive (package mcp): test/replay/<name>.replay.json (or `fixture`) and the `.stdout.txt` and `.flags.json` beside it; `file` is a program path or a bare recording name. */
export function recordingPaths(loaded: LoadedLanguage, file: string, fixture?: string): { readonly name: string; readonly fixture: string; readonly stdout: string; readonly flags: string }
/** Additive (package mcp): the language flags stored beside a recording, or {}. */
export function storedFlags(paths: { readonly flags: string }): Readonly<Record<string, string | boolean | number>>
/** Additive (package mcp): whether the language root's vibelang-runtime has Test.recordService and Test.replayService. */
export function supportsReplay(loaded: LoadedLanguage): Promise<boolean>
export const extension: Extension
