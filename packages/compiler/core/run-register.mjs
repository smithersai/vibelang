import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync } from "node:fs"
import { spawnSync } from "node:child_process"
import { tmpdir } from "node:os"
import { deserialize } from "node:v8"
import { registerHooks } from "node:module"
import { dirname, extname, isAbsolute, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { loadPlugins } from "./index.mjs"
import { findProject, languageConfig, owningConfig } from "./project.mjs"
import { compileRuntime, isRunnableSource } from "./run-project.mjs"

function canonical(path) {
  if (!path) return path
  try {
    return realpathSync(path)
  } catch {
    return resolve(path)
  }
}

function stripSpecifierSuffix(specifier) {
  const query = specifier.indexOf("?")
  const hash = specifier.indexOf("#", specifier.startsWith("#") ? 1 : 0)
  const cut = query === -1 ? hash : hash === -1 ? query : Math.min(query, hash)
  return cut === -1 ? specifier : specifier.slice(0, cut)
}

const entry = process.argv[1] && canonical(resolve(process.argv[1]))
const initialDirectory = entry ? dirname(entry) : canonical(process.cwd())
const args = process.env.VIBELANG_PROJECT ? ["-p", canonical(resolve(process.env.VIBELANG_PROJECT))] : []
const owners = new Map()
const inputs = new Map()
function ownerOf(directory, file) {
  const dir = canonical(directory)
  let owner = owners.get(dir)
  if (!owner) {
    const project = findProject(args, dir)
    owner = {
      tsconfig: canonical(project.tsconfig),
      language: canonical(project.language)
    }
    owners.set(dir, owner)
  }
  // VIBELANG_PROJECT names the project outright. Otherwise look through a
  // solution config for the one that includes this file.
  if (!file || !owner.tsconfig || args.length) return owner
  const config = owningConfig(owner.tsconfig, file, inputs)
  return config === owner.tsconfig
    ? owner
    : { tsconfig: canonical(config), language: canonical(languageConfig(config, dirname(config))) }
}
const rootOwner = ownerOf(initialDirectory, entry)
const { tsconfig, language } = rootOwner
const plugins = language ? await loadPlugins(language) : []
const roots = new Set()
if (entry && isRunnableSource(entry)) roots.add(entry)
const outputs = new Map()
const sourcesByOutput = new Map()
function cache(graph, owner) {
  for (const [file, output] of graph) {
    // A sibling can appear in the type graph without having been compiled
    // under its own language configuration. Never cache that foreign emit.
    const realFile = canonical(file)
    const project = ownerOf(dirname(realFile), realFile)
    if (project.tsconfig !== owner.tsconfig || project.language !== owner.language) continue
    outputs.set(realFile, output)
    if (output.name) sourcesByOutput.set(resolve(output.name), realFile)
  }
}
if (tsconfig || roots.size) cache(compileRuntime(tsconfig, plugins, roots), rootOwner)
process.setSourceMapsEnabled(true)

function sourceAt(url) {
  if (!url.startsWith("file:")) return
  const path = fileURLToPath(url)
  return isRunnableSource(path) && !/(?:^|[\\/])node_modules[\\/]/.test(path) ? path : undefined
}
function emittedSource(url) {
  const path = fileURLToPath(url)
  const ext = extname(path)
  const candidates = path.endsWith(".vibe.js")
    ? [path.slice(0, -3), path.slice(0, -3) + ".ts", path.slice(0, -3) + ".tsx"]
    : ext === ".js"
      ? [path.slice(0, -3) + ".ts", path.slice(0, -3) + ".tsx"]
      : ext === ".jsx"
        ? [path.slice(0, -4) + ".tsx"]
        : ext === ".mjs"
          ? [path.slice(0, -4) + ".mts"]
          : ext === ".cjs"
            ? [path.slice(0, -4) + ".cts"]
            : []
  return candidates.find((candidate) => existsSync(candidate) && sourceAt(pathToFileURL(candidate).href))
}

function compileFor(path, owner) {
  if (owner.tsconfig === tsconfig && owner.language === language) {
    roots.add(path)
    return compileRuntime(tsconfig, plugins, roots)
  }
  // Keep plugin stdout/stderr separate from the compiled module graph. A
  // private temporary file avoids a size limit on whole-project diagnostics
  // and sourcemaps, including when the child loads a large workspace.
  const dir = mkdtempSync(join(tmpdir(), "vibe-execution-"))
  try {
    const resultFile = join(dir, "outputs")
    const fd = openSync(resultFile, "wx", 0o600)
    let child
    try {
      child = spawnSync(
        process.execPath,
        [
          fileURLToPath(new URL("./run-external.mjs", import.meta.url)),
          owner.tsconfig ?? "",
          owner.language ?? "",
          path
        ],
        {
          stdio: ["ignore", "inherit", "inherit", fd],
          env: { ...process.env, NODE_OPTIONS: "" }
        }
      )
    } finally {
      closeSync(fd)
    }
    if (child.error) throw child.error
    if (child.status !== 0) throw new Error("vibelang/register: compilation failed for " + path)
    return deserialize(readFileSync(resultFile))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

registerHooks({
  resolve(specifier, context, next) {
    const parent = context.parentURL && sourceAt(context.parentURL)
    const imports = parent && outputs.get(canonical(parent))?.imports
    if (imports) {
      const key = stripSpecifierSuffix(specifier)
      const target = imports[context.conditions.includes("require") ? "require" : "import"].get(key)
      if (target) {
        const suffix = specifier.slice(key.length)
        return { url: pathToFileURL(canonical(target)).href + suffix, shortCircuit: true }
      }
    }
    try {
      const resolved = next(specifier, context)
      // Computed imports and createRequire can bypass the static edge map.
      // Only redirect files already checked in this process, and let Node
      // retain its own precedence for extensionless relative requires.
      if (imports && resolved.url.startsWith("file:") &&
          (!specifier.startsWith(".") || /\.[cm]?jsx?$/.test(stripSpecifierSuffix(specifier)))) {
        const url = new URL(resolved.url)
        const path = fileURLToPath(url)
        const target = sourcesByOutput.get(path) ?? emittedSource(url)
        if (target && outputs.has(target) && path !== target)
          return { url: pathToFileURL(target).href + url.search + url.hash, shortCircuit: true }
      }
      return resolved
    } catch (error) {
      if (
        !["ERR_MODULE_NOT_FOUND", "MODULE_NOT_FOUND"].includes(error.code) ||
        !context.parentURL?.startsWith("file:") ||
        !(/^(?:\.\.?\/|file:)/.test(specifier) || isAbsolute(specifier))
      )
        throw error
      const url = new URL(specifier, context.parentURL)
      if (url.protocol !== "file:") throw error
      const source = emittedSource(url)
      if (!source) throw error
      return { url: pathToFileURL(canonical(source)).href + url.search + url.hash, shortCircuit: true }
    }
  },
  load(url, context, next) {
    const source = sourceAt(url)
    if (!source) return next(url, context)
    const path = canonical(source)
    if (!outputs.has(path)) {
      const owner = ownerOf(dirname(path), path)
      cache(compileFor(path, owner), owner)
    }
    const output = outputs.get(path)
    if (!output) throw new Error("vibelang/register: no executable output for " + path)
    if (output.error) throw new Error(output.error)
    return { format: output.format, source: output.source, shortCircuit: true }
  }
})
