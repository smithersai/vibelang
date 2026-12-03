// vibelang-lang-dsl: the `.lang` text front-end of the language kit. Browser-safe. The formatter and the composition
// compiler are vibelang-lang-compose (split for the 40 kB package limit).
import { LOCATE, parseLang } from "./parse.mjs"
export { LOCATE, parseLang } from "./parse.mjs"

export class LangError extends Error {
  constructor(diagnostics) {
    super(diagnostics.map((d) => `${d.file ?? "<lang>"}:${d.line}:${d.column} ${d.code} ${d.text}`).join("\n"))
    this.name = "LangError"
    this.diagnostics = diagnostics
  }
}

/** parseLang that throws LangError on any diagnostic. */
export function compileLang(text, options) {
  const { document, diagnostics } = parseLang(text, options)
  if (diagnostics.length) throw new LangError(diagnostics)
  return document
}

/** The language `name` of a document, else its only (or first) language. */
export const definitionOf = (document, name) => name === undefined ? document.languages[0] : document.languages.find((L) => L.name === name)

/** Where the IR path `keys` (["forms", "tweet", "fields", "max"]) of a parsed definition is written, or undefined. */
export const locate = (definition, keys) => definition?.[LOCATE]?.(keys)
