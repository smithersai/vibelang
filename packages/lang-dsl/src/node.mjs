// Node helpers: read a `.lang` file (vibelang-lang-dsl/node).
import { readFileSync } from "node:fs"
import { compileLang, definitionOf } from "./index.mjs"

/** The LangDocument of a `.lang` file. Throws LangError (diagnostics carry `file`). */
export const readLang = (path, options = {}) => compileLang(readFileSync(path, "utf8"), { file: options.file ?? String(path) })

/** One LanguageDefinition of a `.lang` file: `name`, or the first language. Throws when there is none. */
export function readDefinition(path, name) {
  const L = definitionOf(readLang(path), name)
  if (!L) throw new Error(`${path}: no language${name ? ` named ${name}` : ""}`)
  return L
}
