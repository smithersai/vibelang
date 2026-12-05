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

const slashes = (path) => path.replaceAll("\\", "/")
const normalize = (path) => slashes(realpath(path))
const isSourceFile = (path) => /\.(?:vibex?|[cm]?[jt]sx?)$/i.test(path)

// A loader asks for each module it loads, against the same compile's files
// and diagnostics. A program lists every library declaration it reads, and
// resolving each of them on every load made loading a project with warnings
// take minutes. A compile's files are compared as written, and resolved,
// once per compile, only for a diagnostic whose file is not listed as written.
const listedFiles = new WeakMap()
const diagnosticPaths = new WeakMap()

const listedOf = (files) => {
  let listed = listedFiles.get(files)
  if (listed === undefined) listedFiles.set(files, listed = { written: new Set(files.map(slashes)), resolved: undefined })
  return listed
}

const isListed = (listed, files, written, resolved) => {
  if (listed.written.has(written) || listed.written.has(resolved)) return true
  listed.resolved ??= new Set(files.map(normalize))
  return listed.resolved.has(resolved)
}

const pathsOf = (diagnostics) => {
  let paths = diagnosticPaths.get(diagnostics)
  if (paths === undefined) {
    paths = diagnostics.map((diagnostic) => diagnostic.file ? { written: slashes(diagnostic.file), resolved: normalize(diagnostic.file) } : undefined)
    diagnosticPaths.set(diagnostics, paths)
  }
  return paths
}

export function diagnosticsForFile(diagnostics, file, files, includeGlobal = true) {
  if (diagnostics.length === 0) return []
  const source = normalize(moduleDeclarationSource(file) ?? file)
  const listed = includeGlobal ? listedOf(files) : undefined
  const paths = pathsOf(diagnostics)
  return diagnostics.filter((diagnostic, index) => {
    if (!diagnostic.file) return includeGlobal
    const path = paths[index]
    if (path.resolved === source) return true
    if (listed === undefined) return false
    // A diagnostic located in another source file belongs to that file alone,
    // never to every imported module even if absent from `files` (for example
    // a workspace dependency or declaration sidecar path mismatch). Only
    // non-source files such as tsconfig.json are project-wide.
    if (isSourceFile(path.resolved)) return false
    return !isListed(listed, files, path.written, path.resolved)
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
