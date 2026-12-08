import { existsSync, realpathSync } from "node:fs"
import { registerHooks } from "node:module"
import { dirname, extname, isAbsolute, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { loadPlugins } from "./index.mjs"
import { findProject } from "./project.mjs"
import { compileRuntime, isRunnableSource } from "./run-project.mjs"

const entry = process.argv[1] && resolve(process.argv[1])
const initialDirectory = entry ? dirname(entry) : process.cwd()
const args = process.env.VIBELANG_PROJECT ? ["-p", process.env.VIBELANG_PROJECT] : []
const {tsconfig,language} = findProject(args, initialDirectory)
const plugins = language ? await loadPlugins(language) : []
const roots = new Set()
if (entry && isRunnableSource(entry)) roots.add(entry)
let outputs = tsconfig || roots.size ? compileRuntime(tsconfig,plugins,roots) : new Map()
process.setSourceMapsEnabled(true)

function sourceAt(url) {
  if (!url.startsWith("file:")) return
  const path = fileURLToPath(url)
  return isRunnableSource(path) && !/(?:^|[\\/])node_modules[\\/]/.test(path) ? path : undefined
}
function canonical(path) { return realpathSync(path) }
function emittedSource(url) {
  const path = fileURLToPath(url)
  const ext = extname(path)
  const candidates = path.endsWith(".vibe.js") ? [path.slice(0,-3)]
    : ext === ".js" ? [path.slice(0,-3)+".ts",path.slice(0,-3)+".tsx"]
    : ext === ".jsx" ? [path.slice(0,-4)+".tsx"]
    : ext === ".mjs" ? [path.slice(0,-4)+".mts"]
    : ext === ".cjs" ? [path.slice(0,-4)+".cts"] : []
  return candidates.find(candidate => existsSync(candidate) && outputs.has(canonical(candidate)))
}

registerHooks({
  resolve(specifier,context,next) {
    try { return next(specifier,context) }
    catch (error) {
      if (!["ERR_MODULE_NOT_FOUND","MODULE_NOT_FOUND"].includes(error.code) ||
        !context.parentURL?.startsWith("file:") || !(/^(?:\.\.?\/|file:)/.test(specifier) || isAbsolute(specifier))) throw error
      const url = new URL(specifier,context.parentURL)
      if (url.protocol !== "file:") throw error
      const source = emittedSource(url)
      if (!source) throw error
      return {url:pathToFileURL(canonical(source)).href + url.search + url.hash, shortCircuit:true}
    }
  },
  load(url,context,next) {
    const source = sourceAt(url)
    if (!source) return next(url,context)
    const path = canonical(source)
    if (!outputs.has(path)) {
      roots.add(path)
      outputs = compileRuntime(tsconfig,plugins,roots)
    }
    const output = outputs.get(path)
    if (!output) throw new Error("vibelang/register: no executable output for " + path)
    return {format:output.format,source:output.source,shortCircuit:true}
  }
})
