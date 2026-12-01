// vibelang-lang-code/ext: the CLI extension (design 5.6). `prepare` runs the hooks module's loaders for a file
// with a content-hash cache under <root>/.vibelang/cache/loaders/, written through a temporary file and a rename.
// It runs inline (code:foreign) inputs only: a `from "file"` input reads the host, so it is left to lowerAsync,
// which refuses it under noFiles (LK0111) and otherwise runs it uncached.
import { createHash } from "node:crypto"
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { isAbsolute, join, relative, sep } from "node:path"
import { canonicalJson, parse } from "vibelang-lang"
import { loaderRequests, mapLoaderDiagnostics } from "./loaders.mjs"

/** The cache key of one loader input: loader name, version, options, header and text. */
export function cacheKey(language, input) {
  const { loader, header, text, options } = input
  return createHash("sha256").update(canonicalJson({ loader, version: language.definition.loaders?.[loader]?.version, options, header, text })).digest("hex")
}

/** Runs the inline loader inputs of one file through the cache. `hits` and `misses` count cache lookups. */
export async function prepareLoaders({ loaded: lang, file, source, program }) {
  const { language, root, hooks } = lang, dir = join(root, ".vibelang", "cache", "loaders")
  program ??= parse(language, source, { file: isAbsolute(file) ? relative(root, file).split(sep).join("/") : file })
  const loaded = {}, diagnostics = []
  let hits = 0, misses = 0
  for (const input of loaderRequests(language, program).filter((r) => r.path === undefined)) {
    const run = hooks?.loaders?.[input.loader], at = join(dir, `${cacheKey(language, input)}.json`)
    if (!run) continue
    let output
    try {
      output = JSON.parse(readFileSync(at, "utf8"))
      hits++
    } catch {
      try {
        output = await run(input)
      } catch {
        continue // lowerAsync runs it again and reports LK0109 with the error
      }
      misses++
      mkdirSync(dir, { recursive: true })
      const tmp = `${at}.${process.pid}.${Date.now().toString(36)}.tmp`
      writeFileSync(tmp, JSON.stringify(output))
      renameSync(tmp, at)
    }
    const mapped = mapLoaderDiagnostics(input, output, program)
    diagnostics.push(...mapped)
    loaded[`${input.declaration}.${input.field}`] = mapped.some((d) => d.category === "error") ? { ...output, failed: true } : output
  }
  return { loaded, diagnostics, hits, misses }
}

export const extension = {
  id: "vibelang-lang-code",
  async prepare(input) {
    const { loaded, diagnostics } = await prepareLoaders(input)
    return { loaded, diagnostics }
  },
}
