// Extension loading (10.2): each module exports `extension`; a missing module is skipped.
import { createRequire } from "node:module"
import { join } from "node:path"
import { pathToFileURL } from "node:url"

export const EXTENSION_MODULES = [
  "vibelang-lang-code/ext", "vibelang-lang-ontology/ext", "vibelang-lang-dev/ext/dev", "vibelang-lang-dev/ext/replay",
  "vibelang-lang-grammar/ext", "vibelang-lang-editor/ext", "vibelang-lang-skill/ext", "vibelang-lang-agent/ext/context",
  "vibelang-lang-agent/ext/health", "vibelang-lang-agent/ext/mcp", "vibelang-lang-pages/ext", "vibelang-lang-quality/ext",
]

const MISSING = ["MODULE_NOT_FOUND", "ERR_MODULE_NOT_FOUND", "ERR_PACKAGE_PATH_NOT_EXPORTED"]
export async function loadExtensions(cwd) {
  const out = []
  for (const specifier of EXTENSION_MODULES) {
    for (const require of [createRequire(join(cwd, "package.json")), createRequire(import.meta.url)]) {
      let path
      try {
        path = require.resolve(specifier)
      } catch {
        continue
      }
      try {
        const mod = await import(pathToFileURL(path).href)
        if (mod.extension) out.push(mod.extension)
      } catch (error) {
        if (!MISSING.includes(error?.code)) throw error
      }
      break
    }
  }
  return out
}
