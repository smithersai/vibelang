// Types of vibelang-lang-code (design 10.3), implemented by package code-forms in wave 1.
import type { Language, LowerOptions, Lowered, LowerPlugin, LoaderInput, LoaderOutput, Program, Diagnostic } from "vibelang-lang"

/** The plug-in passed in LowerOptions.plugins: rewriters (5.6) and call, block, hook, object and action emission. */
export const plugin: LowerPlugin
/** Every loader input of a parsed program, in source order: code:foreign fields with a loader, and `from "file"` headers whose field has one. */
export function loaderRequests(language: Language, program: Program, options?: { readonly file?: string; /** The directory `file` is relative to; with it a `from` path is absolute. */ readonly root?: string }): readonly LoaderInput[]
/** Loader diagnostics moved to the language file: `line` -> input.line + line - 1; first-line columns minus prefixLength; no position -> the declaration name (5.6). */
export function mapLoaderDiagnostics(input: LoaderInput, output: LoaderOutput, program: Program): readonly Diagnostic[]
export interface LowerServices {
  /** Loader implementations by name; defaults to the definition's hooks module's loaders when the caller passes LoadedLanguage hooks. */
  readonly loaders: Readonly<Record<string, (input: LoaderInput) => LoaderOutput | Promise<LoaderOutput>>>
}
/** Parses, runs every loader request through services.loaders, then lowers with `plugin`. Never rejects: a failing or missing loader is LK0109. */
export function lowerAsync(language: Language, source: string, options: Omit<LowerOptions, "plugins" | "loaded"> & { readonly services: LowerServices; /** The directory `file` is relative to (the CLI passes the language root): `from` paths reach loaders absolute. */ readonly root?: string }): Promise<Lowered>
