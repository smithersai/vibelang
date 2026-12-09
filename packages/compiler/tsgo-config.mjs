// Adapts VibeLang CLI/project invocations for stock TypeScript 7 (tsgo) +
// vibelang-lang-mapper: strips legacy fork flags, ensures --runExternalCode,
// and generates a temporary extended tsconfig with contentMappers when the
// project's tsconfig does not declare contentMappers yet.
import { randomBytes } from "node:crypto"
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { basename, dirname, isAbsolute, join, resolve } from "node:path"
import { parseJsonc } from "./cache.mjs"

const NO_PROJECT_FLAGS = new Set(["-h", "--help", "-v", "--version", "--init", "--all", "-b", "--build"])

// Value-taking tsc/tsgo flags that may precede positional arguments.
const VALUE_FLAGS = new Set([
  "-p", "--project", "-t", "--target", "-m", "--module", "--moduleResolution", "--moduleDetection",
  "--lib", "--jsx", "--jsxFactory", "--jsxFragmentFactory", "--jsxImportSource", "--reactNamespace",
  "--outDir", "--outFile", "--rootDir", "--rootDirs", "--baseUrl", "--declarationDir", "--tsBuildInfoFile",
  "--sourceRoot", "--mapRoot", "--newLine", "--types", "--typeRoots", "--maxNodeModuleJsDepth",
  "--locale", "--generateCpuProfile", "--generateTrace", "--pprofDir", "--explainFiles"
])

const relativeSpecifier = (specifier) => /^\.\.?(?:[\\/]|$)/.test(specifier) || isAbsolute(specifier)

function resolveExtends(specifier, directory) {
  if (relativeSpecifier(specifier)) {
    const path = resolve(directory, specifier)
    return existsSync(path) || path.endsWith(".json") ? path : `${path}.json`
  }
  const require = createRequire(join(directory, "tsconfig.json"))
  for (const candidate of [specifier, `${specifier}.json`, `${specifier}/tsconfig.json`]) {
    try { return require.resolve(candidate) } catch { /* next candidate */ }
  }
  return undefined
}

function inspectConfig(configPath, visited = new Set()) {
  const abs = resolve(configPath)
  if (visited.has(abs) || !existsSync(abs)) return { hasContentMappers: false, severities: {} }
  visited.add(abs)
  let json
  try { json = parseJsonc(readFileSync(abs, "utf8")) } catch { return { hasContentMappers: false, severities: {} } }
  let hasContentMappers = Array.isArray(json.contentMappers) && json.contentMappers.length > 0
  const severities = {}
  const parents = json.extends === undefined ? [] : [json.extends].flat()
  for (const specifier of parents) {
    const parent = resolveExtends(String(specifier), dirname(abs))
    if (!parent) continue
    const inherited = inspectConfig(parent, visited)
    if (inherited.hasContentMappers) hasContentMappers = true
    Object.assign(severities, inherited.severities)
  }
  if (json.vibe?.severities && typeof json.vibe.severities === "object") {
    Object.assign(severities, json.vibe.severities)
  }
  return { hasContentMappers, severities }
}

function defaultContentMappers(severities) {
  const rules = {}
  for (const [k, v] of Object.entries(severities)) {
    if (typeof v === "string") rules[k] = v
  }
  const options = Object.keys(rules).length > 0 ? { rules } : undefined
  return [
    {
      package: "vibelang-lang-mapper",
      extensions: [".vibe", ".vibex"],
      outputExtensions: { ".vibe": ".js", ".vibex": ".js" },
      ...(options ? { options } : {})
    },
    {
      package: "vibelang-lang-mapper",
      extensions: [".ts", ".tsx"],
      directive: "@vibe",
      ...(options ? { options } : {})
    }
  ]
}

/**
 * Ensures `configPath` configures VibeLang's contentMappers. When it already
 * does, returns `{ project: configPath, cleanup: () => {} }`. Otherwise writes
 * a lightweight temporary extended tsconfig beside `configPath` and returns a
 * `cleanup` function that deletes it. `original` is always `configPath`: a
 * compile's file listing names the temporary config, which the cache must
 * record as the project's own tsconfig (it is gone after `cleanup`).
 */
export function prepareProjectConfig(configPath) {
  const abs = resolve(configPath)
  if (!existsSync(abs)) return { project: abs, original: abs, cleanup: () => {} }
  const { hasContentMappers, severities } = inspectConfig(abs)
  if (hasContentMappers) return { project: abs, original: abs, cleanup: () => {} }
  const temp = join(dirname(abs), `.vibelang-tsconfig-${process.pid}-${randomBytes(6).toString("hex")}.json`)
  const body = {
    extends: `./${basename(abs)}`,
    compilerOptions: {
      rewriteRelativeImportExtensions: true
    },
    contentMappers: defaultContentMappers(severities)
  }
  writeFileSync(temp, JSON.stringify(body, null, 2) + "\n")
  let cleaned = false
  return {
    project: temp,
    original: abs,
    cleanup() {
      if (cleaned) return
      cleaned = true
      rmSync(temp, { force: true })
    }
  }
}

/**
 * Strips legacy Go-fork flags (`--project-emit`, `--loader-root`), adds
 * `--runExternalCode` for normal compiles, and wraps projects lacking
 * `contentMappers` in a temporary extended tsconfig.
 */
export function adaptTsgoArgs(rawArgs, cwd = process.cwd()) {
  const args = []
  let hasRunExternalCode = false
  let skipProject = false
  let projectIndex = -1
  let projectEqualsIndex = -1
  let projectValue
  let hasPositional = false

  for (let i = 0; i < rawArgs.length; i++) {
    const arg = rawArgs[i]
    if (arg === "--project-emit") continue
    if (arg === "--loader-root") { i++; continue }
    if (arg.startsWith("--loader-root=")) continue
    if (arg === "--runExternalCode") hasRunExternalCode = true
    if (NO_PROJECT_FLAGS.has(arg)) skipProject = true
    if ((arg === "-p" || arg === "--project") && i + 1 < rawArgs.length) {
      projectIndex = args.length + 1
      projectValue = rawArgs[i + 1]
      args.push(arg, rawArgs[++i])
      continue
    }
    if (arg.startsWith("--project=") || arg.startsWith("-p=")) {
      projectEqualsIndex = args.length
      projectValue = arg.slice(arg.indexOf("=") + 1)
      args.push(arg)
      continue
    }
    if (!arg.startsWith("-")) {
      const prev = args.at(-1)
      if (!prev || !prev.startsWith("-") || !VALUE_FLAGS.has(prev)) hasPositional = true
    }
    args.push(arg)
  }

  if (!skipProject && !hasRunExternalCode) {
    args.push("--runExternalCode")
  }

  if (skipProject) return { args, cleanup: () => {} }

  let configPath
  let explicitProject = projectValue !== undefined
  if (explicitProject) {
    const candidate = resolve(cwd, projectValue)
    try {
      configPath = statSync(candidate).isDirectory() ? join(candidate, "tsconfig.json") : candidate
    } catch {
      configPath = candidate
    }
  } else if (!hasPositional) {
    for (const name of ["vibe.config.json", "tsconfig.json"]) {
      const candidate = join(cwd, name)
      if (existsSync(candidate)) { configPath = candidate; break }
    }
  }

  if (!configPath || !existsSync(configPath)) return { args, cleanup: () => {} }

  const prepared = prepareProjectConfig(configPath)
  if (prepared.project !== resolve(configPath)) {
    if (projectIndex >= 0) args[projectIndex] = prepared.project
    else if (projectEqualsIndex >= 0) args[projectEqualsIndex] = `--project=${prepared.project}`
    else args.push("-p", prepared.project)
  } else if (!explicitProject && basename(configPath) !== "tsconfig.json") {
    args.push("-p", configPath)
  }

  return { args, cleanup: prepared.cleanup }
}
