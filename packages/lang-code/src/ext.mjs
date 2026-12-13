// vibelang-lang-code/ext: the CLI extension (design 5.6). `prepare` runs the hooks module's loaders for a file
// with a content-hash cache under <root>/.vibelang/cache/loaders/, written through a temporary file and a rename.
// An entry records the sha256 of every file the output depends on (a `from` path and the output's `inputs`) and is
// used only while they are unchanged. Under noFiles a `from` input is left to lowerAsync, which refuses it (LK0111).
import { createHash } from "node:crypto"
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path"
import { canonicalJson, parse } from "vibelang-lang"
import { loaderRequests, mapLoaderDiagnostics } from "./loaders.mjs"

const sha = (data) => createHash("sha256").update(data).digest("hex")
const digest = (path) => { try { return sha(readFileSync(path)) } catch { return null } }

/**
 * The cache key of one loader input: loader name, version, options, declaration and field (a wrapper such as eth-lang's
 * `contract <Name> {` compiles them in), file, line, header, text, `from` path and the hooks module.
 */
export function cacheKey(language, input, hooksDigest) {
  const { loader, declaration, field, file, line, header, text, options, path } = input
  return sha(canonicalJson({ loader, version: language.definition.loaders?.[loader]?.version, options, declaration, field, file, line, header, text, path, hooks: hooksDigest }))
}

/** Runs the loader inputs of one file through the cache. `hits` and `misses` count cache lookups. */
export async function prepareLoaders({ loaded: lang, file, source, program, noFiles }) {
  const { language, root, hooks } = lang, dir = join(root, ".vibelang", "cache", "loaders")
  program ??= parse(language, source, { file: isAbsolute(file) ? relative(root, file).split(sep).join("/") : file })
  const hooksFile = language.definition.hooks && lang.definitionPath && resolve(dirname(lang.definitionPath), language.definition.hooks)
  const hooksDigest = !noFiles && hooksFile ? digest(hooksFile) : null, base = resolve(root, dirname(program.file ?? "."))
  const loaded = {}, diagnostics = []
  let hits = 0, misses = 0
  for (const input of loaderRequests(language, program, { root }).filter((r) => r.path === undefined || !noFiles)) {
    const run = hooks?.loaders?.[input.loader], at = join(dir, `${cacheKey(language, input, hooksDigest)}.json`)
    if (!run) continue
    let output
    if (!noFiles) {
      try {
        const entry = JSON.parse(readFileSync(at, "utf8"))
        if (Object.entries(entry.inputs).every(([p, d]) => digest(resolve(base, p)) === d)) {
          output = entry.output
          hits++
        }
      } catch {} // Missing or invalid cache entry.
    }
    if (!output) {
      try {
        output = await run(input)
      } catch {
        continue // lowerAsync runs it again and reports LK0109 with the error
      }
      if (!noFiles) {
        misses++
        const inputs = Object.fromEntries([...(input.path === undefined ? [] : [input.path]), ...(output.inputs ?? [])].map((p) => [p, digest(resolve(base, p))]))
        mkdirSync(dir, { recursive: true })
        const tmp = `${at}.${process.pid}.${Date.now().toString(36)}.tmp`
        writeFileSync(tmp, JSON.stringify({ inputs, output }))
        renameSync(tmp, at)
      }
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
