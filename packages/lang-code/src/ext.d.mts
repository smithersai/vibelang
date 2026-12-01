// vibelang-lang-code/ext (design 10.3). Node only.
import type { Diagnostic, Language, LoaderInput, LoaderOutput } from "vibelang-lang"
import type { Extension, PrepareInput } from "vibelang-lang-cli"
/** `prepare`: runs the hooks module's loaders with the content-hash cache of 5.6 and returns `loaded`. */
export const extension: Extension
/** The cache key of one loader input: sha256 of the canonical JSON of loader name, version, options, header and text. */
export function cacheKey(language: Language, input: LoaderInput): string
/**
 * What `prepare` runs: every inline (code:foreign) loader input of one file through the cache at
 * <root>/.vibelang/cache/loaders/<key>.json, written through a temporary file and a rename. `from "file"` inputs are
 * left to lowerAsync (which refuses them under noFiles). `hits` and `misses` count cache lookups.
 */
export function prepareLoaders(input: Omit<PrepareInput, "program"> & { readonly program?: PrepareInput["program"] }): Promise<{ readonly loaded: Readonly<Record<string, LoaderOutput>>; readonly diagnostics: readonly Diagnostic[]; readonly hits: number; readonly misses: number }>
