// Loaded with `--import` after vibelang/register (7.4): composes the compiler's `.vibe -> .js` map with the kit's
import { existsSync, readFileSync } from "node:fs"
import { createRequire, registerHooks } from "node:module"
import { dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { composeSourceMaps } from "vibelang-lang"

const require = createRequire(join(process.cwd(), "package.json"))
const frames = await import(pathToFileURL(join(dirname(require.resolve("vibelang/package.json")), "source-map-frames.mjs")).href)
const INLINE = "//# sourceMappingURL=data:application/json;base64,"

registerHooks({
  load(url, context, nextLoad) {
    const result = nextLoad(url, context)
    if (!url.startsWith("file:") || !url.endsWith(".vibe")) return result
    const mapPath = `${fileURLToPath(url)}.map`
    if (!existsSync(mapPath) || result.source === undefined) return result
    const source = String(result.source)
    const at = source.lastIndexOf(INLINE)
    if (at < 0) return result
    const outer = JSON.parse(Buffer.from(source.slice(at + INLINE.length).trim(), "base64").toString("utf8"))
    const inner = JSON.parse(readFileSync(mapPath, "utf8"))
    const language = pathToFileURL(join(dirname(mapPath), inner.sources[0])).href
    const composed = composeSourceMaps(outer, { ...inner, sources: [language] })
    frames.rememberSourceMap(url, composed)
    return { ...result, source: `${source.slice(0, at)}${INLINE}${Buffer.from(JSON.stringify(composed)).toString("base64")}\n` }
  },
})
