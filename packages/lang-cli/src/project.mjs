// Load a language, lower and materialise siblings with their maps, and check with the published compiler (7.3).
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { lower, parse, positionAt, sha256, sortDiagnostics, sourceMap, toSource, validateDefinition } from "vibelang-lang"
import { checkOntology } from "vibelang-lang-ontology"
import { findBinary } from "vibelang/binary"
import { compileProjectSync } from "vibelang/project"
import M from "./messages.json" with { type: "json" }

export class LanguageLoadError extends Error {
  constructor(diagnostics) {
    super(diagnostics.map((d) => `${d.code}: ${d.text}`).join("\n"))
    this.name = "LanguageLoadError"
    this.diagnostics = diagnostics
  }
}

export const slash = (p) => p.split(sep).join("/")
export const say = (key, v = {}) => M[key].replace(/%(\w+)/g, (_, k) => v[k] ?? "")
export const readJson = (p) => JSON.parse(readFileSync(p, "utf8"))
const fail = (code, text, file) => { throw new LanguageLoadError([{ file, line: 1, column: 1, category: "error", code, text, origin: "kit" }]) }
const packageRootOf = (dir) => {
  for (let d = dir; ; d = dirname(d)) {
    if (existsSync(join(d, "package.json"))) return d
    if (dirname(d) === d) return undefined
  }
}

async function importDefinition(path) {
  if (!existsSync(path)) fail("LK0401", say("noDefinitionAt", { path }))
  if (extname(path) === ".json") {
    const json = readJson(path)
    return json.definition && json.kit !== 1 ? json.definition : json
  }
  // Unresolved imports: LK0401, not a stack trace.
  const mod = await import(`${pathToFileURL(path).href}?v=${sha256(readFileSync(path, "utf8")).slice(0, 16)}`).catch((e) => fail("LK0401", say("cannotLoad", { path, error: e.message })))
  return mod.default ?? mod.definition
}

function fromPackage(dir) {
  const pkg = join(dir, "package.json"), field = existsSync(pkg) ? readJson(pkg).vibelang : undefined
  return field?.definition ? resolve(dir, field.definition) : undefined
}
const findDefinition = (dir) => ["language.ts", "language.mjs", "language.json"].map((f) => join(dir, f)).find(existsSync)

export async function loadLanguage(options = {}) {
  const cwd = resolve(options.cwd ?? process.cwd()), d = options.definition
  let value, path
  if (d !== undefined && typeof d === "object" && !(d instanceof URL)) value = d
  else if (d !== undefined) path = d instanceof URL || String(d).startsWith("file:") ? fileURLToPath(d) : resolve(cwd, String(d))
  else if (options.lang) {
    const p = resolve(cwd, options.lang)
    if (existsSync(p)) path = statSync(p).isDirectory() ? fromPackage(p) ?? findDefinition(p) : p
    else {
      const own = packageRootOf(cwd)
      path = fromPackage(own && readJson(join(own, "package.json")).vibelang?.name === options.lang ? own : join(cwd, "node_modules", options.lang))
    }
    if (!path) fail("LK0401", say("noLanguage", options))
  } else {
    for (let dir = cwd; !path; dir = dirname(dir)) {
      path = fromPackage(dir)
      if (dirname(dir) === dir) break
    }
    if (!(path ??= findDefinition(cwd))) fail("LK0401", say("noDefinition"))
  }
  if (path && existsSync(path)) path = realpathSync(path)
  if (path) value = await importDefinition(path)
  const definitionPath = path ?? join(cwd, "language.ts")
  const result = validateDefinition(value, { file: path && slash(relative(cwd, path)), source: path && readFileSync(path, "utf8") })
  if (!result.language) throw new LanguageLoadError(result.diagnostics)
  const root = packageRootOf(dirname(definitionPath)) ?? dirname(definitionPath)
  const manifest = existsSync(join(root, "package.json")) ? readJson(join(root, "package.json")) : undefined
  let hooks
  if (result.language.definition.hooks) {
    const mod = await import(pathToFileURL(resolve(dirname(definitionPath), result.language.definition.hooks)).href)
    hooks = mod.default ?? mod
  }
  return { language: result.language, root, definitionPath, ...(hooks && { hooks }), ...(manifest && { manifest }) }
}

export function installedLanguages(cwd) {
  const m = join(cwd, "node_modules"), dirs = [cwd, ...(existsSync(m) ? readdirSync(m).flatMap((n) => n.startsWith("@") ? readdirSync(join(m, n)).map((i) => join(m, n, i)) : n.startsWith(".") ? [] : [join(m, n)]) : [])]
  return dirs.filter((d) => existsSync(join(d, "package.json"))).map((d) => [d, readJson(join(d, "package.json"))]).filter(([, j]) => j.vibelang?.name).map(([root, j]) => ({ name: j.vibelang.name, root, version: j.version ?? "0.0.0" }))
}

const require = createRequire(import.meta.url)
export function compilerInfo() {
  return { binary: findBinary(), version: require("vibelang/package.json").version }
}

export const loweredPath = (sourcePath) => `${sourcePath}.vibe`

export function runtimeSpecifier(loaded, fromDir, runtime) {
  const rt = loaded.language.definition.runtime
  if (runtime) return runtime
  if (rt.dev && loaded.manifest?.name === rt.module) {
    const rel = slash(relative(fromDir, resolve(loaded.root, rt.dev)))
    return rel.startsWith(".") ? rel : `./${rel}`
  }
  return rt.module
}

let codePlugin
export async function lowerFile(loaded, file, source, options = {}) {
  const runtime = runtimeSpecifier(loaded, dirname(resolve(file)), options.runtime)
  const base = { ...options, file: options.file ?? file, runtime, hooks: loaded.hooks }
  // Only a missing plug-in falls back to the core lowerer (LK0309); an error of the plug-in itself is not hidden.
  if (loaded.language.needsCode && (codePlugin ??= await import("vibelang-lang-code").catch(() => null))) {
    return await codePlugin.lowerAsync(loaded.language, source, { ...base, root: loaded.root, services: { loaders: loaded.hooks?.loaders ?? {} } })
  }
  return lower(loaded.language, source, base)
}

export function sourceFiles(loaded, root = loaded.root) {
  const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? (e.name.startsWith(".") || ["node_modules", "generated", "dist"].includes(e.name) ? [] : walk(join(dir, e.name))) : e.name.endsWith(loaded.language.extension) ? [join(dir, e.name)] : [])
  return walk(root).sort()
}

function footer(loaded, source, mapName) {
  return `// vibe-lang ${loaded.language.name} ${loaded.language.hash.slice(0, 12)} ${sha256(source).slice(0, 12)}\n//# sourceMappingURL=${mapName}\n`
}

function writeSibling(loaded, file, lowered, out) {
  const target = out ?? loweredPath(file)
  mkdirSync(dirname(target), { recursive: true })
  const map = sourceMap(lowered, { file: basename(target), source: slash(relative(dirname(target), file)) })
  const code = lowered.code.endsWith("\n") || lowered.code === "" ? lowered.code : `${lowered.code}\n`
  writeFileSync(target, code + footer(loaded, lowered.program.source, `${basename(target)}.map`))
  writeFileSync(`${target}.map`, JSON.stringify(map))
  return target
}

// Extensions' prepare steps (loaders), then the lowering of one file, parsed once under its relative name.
export async function lowerOne(loaded, file, options, lowerOptions) {
  const source = readFileSync(file, "utf8"), diagnostics = [], program = parse(loaded.language, source, { ...lowerOptions, hooks: loaded.hooks })
  let extra = { program }
  for (const ext of options.extensions ?? []) {
    if (!ext.prepare) continue
    const { diagnostics: d = [], ...rest } = await ext.prepare({ loaded, file: lowerOptions.file, source, program, noFiles: lowerOptions.noFiles })
    extra = { ...extra, ...rest, loaded: { ...extra.loaded, ...rest.loaded } }
    diagnostics.push(...d)
  }
  const lowered = await lowerFile(loaded, file, source, { ...extra, ...lowerOptions })
  return { lowered, diagnostics: [...diagnostics, ...lowered.diagnostics] }
}

export async function materialize(loaded, files, options = {}) {
  const written = [], diagnostics = [], declarations = []
  for (const file of (files ?? sourceFiles(loaded)).map((f) => resolve(loaded.root, f))) {
    const out = options.outDir ? join(resolve(loaded.root, options.outDir), relative(loaded.root, file)) + ".vibe" : undefined
    const r = await lowerOne(loaded, file, options, { file: slash(relative(loaded.root, file)), runtime: runtimeSpecifier(loaded, dirname(out ?? file), options.runtime) })
    diagnostics.push(...r.diagnostics)
    written.push(writeSibling(loaded, file, r.lowered, out))
    declarations.push(r.lowered.declarations)
  }
  return { written, diagnostics: sortDiagnostics(diagnostics), declarations }
}

function checkConfig(loaded, dir, files, name = "tsconfig.json") {
  mkdirSync(dir, { recursive: true })
  const base = existsSync(join(loaded.root, "tsconfig.json"))
  const config = {
    ...(base && { extends: `./${slash(relative(dir, join(loaded.root, "tsconfig.json")))}`.replace(/^\.\/\.\.\//, "../") }),
    compilerOptions: { ...(base ? {} : M.compilerDefaults), ...M.checkOptions, rootDir: slash(relative(dir, loaded.root)) || "." },
    include: [],
    files: files.map((f) => slash(relative(dir, f))),
  }
  const path = join(dir, name)
  writeFileSync(path, JSON.stringify(config, null, 2) + "\n")
  return path
}
export { checkConfig as writeProjectConfig }

export async function check(loaded, options = {}) {
  const t0 = performance.now()
  const queue = (options.files ?? sourceFiles(loaded)).map((f) => resolve(loaded.root, f))
  const lowered = {}, diagnostics = [], programs = [], declarations = []
  const rel = (f) => slash(relative(loaded.root, f))
  for (let i = 0; i < queue.length; i++) {
    const file = queue[i]
    if (lowered[file]) continue
    const r = await lowerOne(loaded, file, options, { file: options.names?.[file] ?? rel(file), runtime: options.runtime, noFiles: options.noFiles }), l = (lowered[file] = r.lowered)
    writeSibling(loaded, file, l)
    programs.push(l.program)
    diagnostics.push(...r.diagnostics)
    declarations.push(...l.declarations.map((d) => ({ ...d, file: l.program.file })))
    for (const imp of l.program.imports) {
      const target = resolve(dirname(file), imp.specifier.replace(/\.vibe$/, ""))
      if (existsSync(target) && !queue.includes(target)) queue.push(target)
    }
  }
  const ontology = checkOntology(loaded.language, programs, { strictRules: options.strictRules })
  diagnostics.push(...ontology.diagnostics)
  const lowerMs = performance.now() - t0
  let suppressed = 0
  if (options.typecheck !== false && queue.length) {
    const siblings = new Map(queue.map((f) => [loweredPath(f), f]))
    const project = checkConfig(loaded, join(loaded.root, ".vibelang", "check"), [...siblings.keys()])
    const result = compileProjectSync({ project, root: loaded.root, compiler: findBinary() })
    for (const d of [...result.errors, ...result.warnings]) {
      if (d.file === undefined) {
        diagnostics.push({ ...d, line: 0, column: 0, origin: "vibe" })
        continue
      }
      const source = siblings.get(resolve(d.file))
      if (!source) continue
      const l = lowered[source]
      const at = toSource(l, { line: d.line, column: d.column })
      const mapped = { file: l.program.file, line: at.line, column: at.column, category: d.category, code: d.code, text: d.text, origin: "vibe", ...(at.exact ? {} : { exact: false }), lowered: { file: rel(d.file), line: d.line, column: d.column } }
      const decl = l.program.declarations.find((x) => at.offset >= x.start && at.offset < x.end)
      const last = decl && positionAt(l.program.source, decl.end).line
      const kit = diagnostics.filter((k) => (k.origin === "kit" || k.code === d.code && at.exact) && k.file === mapped.file && ((k.line === at.line && k.column === at.column) || (!at.exact && decl && k.category === "error" && k.line >= decl.line && k.line <= last)))
      kit.length ? suppressed++ : diagnostics.push(mapped)
    }
  }
  // Extension checks (LK0507, LK0203): `check` and `run` gate on them.
  for (const e of options.checks ?? []) diagnostics.push(...(await e.checks?.({ loaded, result: { diagnostics, lowered, declarations } }) ?? []))
  const sorted = sortDiagnostics(diagnostics)
  return { ok: !sorted.some((d) => d.category === "error"), diagnostics: sorted, declarations, lowered, undecided: ontology.undecided.length, suppressed, timings: { lowerMs, compileMs: performance.now() - t0 - lowerMs } }
}

export async function checkVirtual(loaded, sources, options = {}) {
  const dir = join(loaded.root, ".vibelang", "tmp", `${process.pid}-${Date.now().toString(36)}`)
  const names = {}, files = []
  try {
    for (const [name, text] of Object.entries(sources)) {
      const path = join(dir, name)
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, text)
      names[path] = name
      if (name.endsWith(loaded.language.extension)) files.push(path)
    }
    return await check(loaded, { ...options, files, names })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
