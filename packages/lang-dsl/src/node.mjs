// Node helpers (vibelang-lang-dsl/node): read a `.lang` file, or import any definition file the kit accepts.
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { fileURLToPath, pathToFileURL } from "node:url"
import { compileLang, definitionOf, LangError } from "./index.mjs"

const pathOf = (p) => p instanceof URL || String(p).startsWith("file:") ? fileURLToPath(p) : String(p)

/** The LangDocument of a `.lang` file (a path, file: URL or URL). Throws LangError (diagnostics carry `file`). */
export const readLang = (path, options = {}) => compileLang(readFileSync(pathOf(path), "utf8"), { file: options.file ?? pathOf(path) })

/** One LanguageDefinition of a `.lang` file: `name`, or the first language. Throws when there is none. */
export function readDefinition(path, name) {
  const L = definitionOf(readLang(path), name)
  if (!L) throw new Error(`${pathOf(path)}: no language${name ? ` named ${name}` : ""}`)
  return L
}

/**
 * The definition a file holds: a `.lang` file's first language, a `.json` definition (or a generated/language.json),
 * or the default export of an ES module (a legacy `language.ts` that calls the IR constructor `defineLanguage`).
 * Throws LangError: LK06xx for `.lang` text, LK0401 when a module does not load (`file` names it).
 */
export async function importDefinition(path, options = {}) {
  path = pathOf(path)
  if (path.endsWith(".lang")) return readLang(path, options).languages[0]
  const text = readFileSync(path, "utf8")
  if (path.endsWith(".json")) {
    const json = JSON.parse(text)
    return json.definition && json.kit !== 1 ? json.definition : json
  }
  const v = createHash("sha256").update(text).digest("hex").slice(0, 16)
  const mod = await import(`${pathToFileURL(path).href}?v=${v}`).catch((e) => {
    throw new LangError([{ file: options.file, line: 1, column: 1, category: "error", code: "LK0401", text: `${path} could not be loaded (${e.message}). Install the language's dependencies beside it.`, origin: "kit" }])
  })
  return mod.default ?? mod.definition
}
