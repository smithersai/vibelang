// vibelang-lang-grammar/ext: the `grammar` command and its generators.
import type { Extension, LoadedLanguage } from "vibelang-lang-cli"
export const extension: Extension
/** The closed-world scope of `grammar --scope <file>`: a program of the language (declared names by type) or a JSON map. */
export function readScope(loaded: LoadedLanguage, path: string): Readonly<Record<string, readonly string[]>>
