// Internal loader diagnostic selection. Global configuration errors still fail
// every load: a config is not a listed program source. An inline module shares its containing source's diagnostics.
import { realpathSync } from "node:fs"

const realpathCache = new Map()
const realpath = (path) => {
  const cached = realpathCache.get(path)
  if (cached !== undefined) return cached
  let resolved = path
  try { resolved = realpathSync(path) } catch {}
  if (realpathCache.size > 50_000) realpathCache.clear()
  realpathCache.set(path, resolved)
  return resolved
}

// main.vibe.text.js, main.vibex.text.js and main.vibex.text.jsx are module
// declarations of their .vibe or .vibex file: vibelang/project's
// moduleDeclarationSource, which imports this module.
const moduleDeclarationSource = (path) => /^(.+\.vibex?)\.[^./\\]+\.jsx?$/.exec(path)?.[1]

const normalize = (path) => realpath(path).replaceAll("\\", "/")

const isSourceFile = (path) => /\.(?:vibex?|[cm]?[jt]sx?)$/i.test(path)

// Index each compile's diagnostic array once (O(D)) so per-file loader lookups
// are O(1) instead of rescanning diagnostics and calling realpathSync on every
// project file for every imported module.
const indexedDiagnostics = new WeakMap()

function indexDiagnostics(diagnostics, files) {
  let byFiles = indexedDiagnostics.get(diagnostics)
  if (byFiles === undefined) indexedDiagnostics.set(diagnostics, byFiles = new WeakMap())
  let entry = byFiles.get(files)
  if (entry !== undefined) return entry
  const byFile = new Map()
  const global = []
  let listed
  for (const diagnostic of diagnostics) {
    if (!diagnostic.file) {
      global.push(diagnostic)
      continue
    }
    const path = normalize(diagnostic.file)
    let list = byFile.get(path)
    if (list === undefined) byFile.set(path, list = [])
    list.push(diagnostic)
    // A diagnostic located in another source file belongs to that file alone,
    // never to every imported module even if absent from `files` (for example
    // a workspace dependency or declaration sidecar path mismatch). Only
    // non-source files such as tsconfig.json are project-wide.
    if (!isSourceFile(path)) {
      if (listed === undefined) listed = new Set(files.map(normalize))
      if (!listed.has(path)) global.push(diagnostic)
    }
  }
  entry = { byFile, global }
  byFiles.set(files, entry)
  return entry
}

export function diagnosticsForFile(diagnostics, file, files, includeGlobal = true) {
  if (diagnostics.length === 0) return []
  const source = normalize(moduleDeclarationSource(file) ?? file)
  const { byFile, global } = indexDiagnostics(diagnostics, files)
  const own = byFile.get(source) ?? []
  if (!includeGlobal || global.length === 0) return own
  if (own.length === 0) return global
  // Preserve original diagnostic ordering without duplicating a non-source match.
  const out = [...own]
  const seen = new Set(own)
  for (const diagnostic of global) {
    if (!seen.has(diagnostic)) out.push(diagnostic)
  }
  return out
}

/** Formats a diagnostic as `file:line:column - error TS2322: text`. */
export function formatDiagnostic(diagnostic) {
  const where = diagnostic.file ? `${diagnostic.file}:${diagnostic.line}:${diagnostic.column} - ` : ""
  return `${where}${diagnostic.category} ${diagnostic.code}: ${diagnostic.text}`
}

// What vibelang/register and vibelang/bun print for a module they load: each
// warning of that module, and each project-wide one, once per compile. A
// warning is a diagnostic the build prints but does not fail on, such as an
// Effect lint error under ignoreEffectErrorsInTscExitCode, which `vibelang -p`
// prints before it exits 0. The bundler plugins hand the same warnings to the
// bundler's log.
const reported = new WeakMap()

export function reportWarnings(result, file, report, options = {}) {
  const mode = (options.mode ?? "file").toLowerCase()
  if (mode === "none" || mode === "off" || mode === "0" || mode === "false") return
  let seen = reported.get(result)
  if (seen === undefined) reported.set(result, seen = new Set())
  const warnings = mode === "all"
    ? result.warnings
    : diagnosticsForFile(result.warnings, file, result.files)
  const limit = mode === "all" ? Infinity : (options.maxPerFile ?? Infinity)
  let printedForFile = 0
  let omittedForFile = 0
  for (const warning of warnings) {
    if (seen.has(warning)) continue
    seen.add(warning)
    const formatted = formatDiagnostic(warning)
    if (seen.has(formatted)) continue
    seen.add(formatted)
    if (warning.file && printedForFile >= limit) {
      omittedForFile++
      continue
    }
    if (warning.file) printedForFile++
    report(formatted)
  }
  if (omittedForFile > 0) {
    report(`... and ${omittedForFile} more ${omittedForFile === 1 ? "warning" : "warnings"} in ${file} (set VIBELANG_REGISTER_WARNINGS=all to show all)`)
  }
}
