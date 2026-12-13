// vibelang-lang-code/ext (design 10.3). Node only.
import type { Diagnostic, Language, LoaderInput, LoaderOutput } from "vibelang-lang"
import type { Extension, PrepareInput } from "vibelang-lang-cli"
/** `prepare`: runs the hooks module's loaders with the content-hash cache of 5.6 and returns `loaded`. */
export const extension: Extension
/**
 * The cache key of one loader input: sha256 of the canonical JSON of loader name, version, options, declaration and
 * field (a wrapper may compile the name in), file, line, header, text, `from` path and `hooksDigest` (the sha256 of the hooks module, so editing a loader without a new version misses).
 */
export function cacheKey(language: Language, input: LoaderInput, hooksDigest?: string | null): string
/**
 * What `prepare` runs: every loader input of one file through the cache at <root>/.vibelang/cache/loaders/<key>.json,
 * written through a temporary file and a rename. An entry is `{ inputs, output }`: `inputs` maps the `from` file and
 * every path in `output.inputs` to the sha256 of its contents (null when missing), and a hit requires them all to
 * be unchanged. Under `noFiles` the cache is bypassed and a `from "file"` input is left to lowerAsync, which refuses it (LK0111).
 * `hits` and `misses` count cache lookups.
 */
export function prepareLoaders(input: Omit<PrepareInput, "program"> & { readonly program?: PrepareInput["program"] }): Promise<{ readonly loaded: Readonly<Record<string, LoaderOutput>>; readonly diagnostics: readonly Diagnostic[]; readonly hits: number; readonly misses: number }>
