// Internal loader diagnostic selection. Global configuration errors still fail
// every load: a config is not a listed program source. An inline module shares its containing source's diagnostics.
import { realpathSync } from "node:fs"

const realpath = (path) => {
  try { return realpathSync(path) } catch { return path }
}

// main.vibe.text.js, main.vibex.text.js and main.vibex.text.jsx are module
// declarations of their .vibe or .vibex file: vibelang/project's
// moduleDeclarationSource, which imports this module.
const moduleDeclarationSource = (path) => /^(.+\.vibex?)\.[^./\\]+\.jsx?$/.exec(path)?.[1]

const normalize = (path) => realpath(path).replaceAll("\\", "/")

const isSourceFile = (path) => /\.(?:vibex?|[cm]?[jt]sx?)$/i.test(path)

export function diagnosticsForFile(diagnostics, file, files, includeGlobal = true) {
  if (diagnostics.length === 0) return []
  const source = normalize(moduleDeclarationSource(file) ?? file)
  const listed = includeGlobal ? new Set(files.map(normalize)) : undefined
  return diagnostics.filter((diagnostic) => {
    if (!diagnostic.file) return includeGlobal
    const path = normalize(diagnostic.file)
    if (path === source) return true
    if (listed === undefined) return false
    // A diagnostic located in another source file belongs to that file alone,
    // never to every imported module even if absent from `files` (for example
    // a workspace dependency or declaration sidecar path mismatch). Only
    // non-source files such as tsconfig.json are project-wide.
    if (isSourceFile(path)) return false
    return !listed.has(path)
  })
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
