#!/usr/bin/env node
// Published declaration identity: exported names, strict bidirectional type
// identity checked by tsc, and JSDoc. No declaration text canonicalizer.
import { existsSync, readFileSync, readdirSync, statSync , realpathSync } from "node:fs"
import { createRequire } from "node:module"
import { spawnSync } from "node:child_process"
import { totalmem } from "node:os"
import { dirname, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { dependencyDiagnosticsPlan, fileDiagnosticKeys, saveDependencyDiagnostics } from "./api-identity-diagnostics-cache.mjs"
import { isolateAmbientSnapshots } from "./api-identity-ambient.mjs"
import { alignNominalIdentity } from "./api-identity-nominal.mjs"
import { ownsFile } from "./api-identity-ownership.mjs"

// The repository root: the nearest directory above this file that holds
// scripts/api-identity.mjs, this file's source. The migrate flow carries a
// generated copy in .smithers/flows/migrate/lib, so a fixed ".." would name
// the flow directory.
function findRepoRoot(start) {
  for (let dir = start; ; dir = dirname(dir)) {
    if (existsSync(join(dir, "scripts/api-identity.mjs"))) return dir
    if (dirname(dir) === dir) return resolve(start, "..")
  }
}
export const repoRoot = findRepoRoot(dirname(fileURLToPath(import.meta.url)))
const repo = repoRoot
const declaration = /\.d\.(?:[cm]?ts|vibex?\.ts)$/
const slash = x => x.replaceAll("\\", "/")

// pnpm stores one package per peer context. Keep those installations distinct,
// while the ordinary non-peer store layout retains its existing logical key.
function peerInstallation(root, manifest) {
  const marker = "/node_modules/.pnpm/", at = slash(root).lastIndexOf(marker)
  if (at < 0) return []
  const folder = slash(root).slice(at + marker.length).split("/")[0]
  const ordinary = `${String(manifest.name).replaceAll("/", "+")}@${manifest.version}`
  return folder === ordinary ? [] : [folder]
}

const compilerPaths = new WeakMap()

function loadCompiler(dir) {
  try {
    const require = createRequire(join(resolve(dir), "package.json"))
    const compiler = require.resolve("typescript")
    const ts = require(compiler)
    if (typeof ts?.createProgram !== "function") throw new Error("Missing createProgram")
    compilerPaths.set(ts, compiler)
    return ts
  } catch (cause) {
    throw new Error("Requested TypeScript compiler API unavailable: " + dir, { cause })
  }
}

export function loadTypeScript(dirs = []) {
  for (const dir of [...dirs, join(repo, "docs/tools"), join(repo, "packages/runtime"), join(repo, "experiments")]) {
    try { return loadCompiler(dir) } catch {}
  }
  throw new Error("TypeScript compiler API unavailable; run (cd " + (relative(process.cwd(), join(repo, "docs/tools")) || ".") + " && bun install --frozen-lockfile)")
}

function filesUnder(dir, includeJson = false, includeSource = false) {
  const out = []
  for (const item of readdirSync(dir, { withFileTypes: true })) {
    if (["node_modules", ".jj", ".git"].includes(item.name)) continue
    const path = join(dir, item.name)
    if (item.isDirectory()) out.push(...filesUnder(path, includeJson, includeSource))
    else if (declaration.test(item.name) || (includeJson && item.name.endsWith(".json")) || (includeSource && /\.(?:[cm]?[jt]sx?|vibex?)$/.test(item.name))) out.push(path)
  }
  return out.sort()
}

function declarationPath(path) {
  const emitted = path.replace(/\.(?:[cm]?[jt]sx?|vibex?)$/, /\.m[jt]s$/.test(path) ? ".d.mts"
    : /\.c[jt]s$/.test(path) ? ".d.cts" : ".d.ts")
  const candidates = declaration.test(path) ? [path] : [
    ...(/\.vibex?$/.test(path) ? [path.replace(/\.(vibex?)$/, ".d.$1.ts")] : []),
    emitted, path + ".d.ts", join(path, "index.d.ts"),
  ]
  return candidates.find(p => declaration.test(p) && existsSync(p))
}

// Publication discovery and probes must see the same projected sidecar tree.
function projectSidecarHost(ts, host, virtual = new Map()) {
  const read = host.readFile.bind(host)
  const originalExists = host.fileExists.bind(host)
  const projectCache = new Map(), configCache = new Map()
  function readProject(config, trail = new Set()) {
    if (configCache.has(config)) return configCache.get(config)
    if (trail.has(config)) return {}
    trail = new Set([...trail, config])
    const raw = ts.readConfigFile(config, read).config ?? {}
    let inherited = {}
    for (const extension of [raw.extends ?? []].flat()) {
      try {
        const base = extension.startsWith(".") || extension.startsWith("/")
          ? resolve(dirname(config), extension)
          : createRequire(config).resolve(extension)
        inherited = { ...inherited, ...readProject(originalExists(base) ? base : base + ".json", trail) }
      } catch {}
    }
    const parsed = ts.parseJsonConfigFileContent(raw, ts.sys, dirname(config), {}, config)
    const value = { ...inherited, options: parsed.options,
      ...(typeof raw.vibe?.sidecarDir === "string" ? { sidecar: raw.vibe.sidecarDir, sidecarBase: dirname(config) } : {}) }
    configCache.set(config, value)
    return value
  }
  function project(file) {
    const start = dirname(resolve(file))
    if (projectCache.has(start)) return projectCache.get(start)
    let dir = start, value = {}
    for (;;) {
      const config = ["vibe.config.json", "tsconfig.json"].map(name => join(dir, name)).find(originalExists)
      if (config) {
        value = readProject(config)
        value = { ...value, root: dirname(config), sidecar: value.sidecar === undefined ? undefined
          : resolve(value.sidecarBase, value.sidecar.replaceAll("${configDir}", dirname(config))) }
        break
      }
      if (dirname(dir) === dir) break
      dir = dirname(dir)
    }
    projectCache.set(start, value)
    return value
  }
  function sidecar(path) {
    if (!/\.d\.vibex?\.ts$/.test(path)) return undefined
    const config = project(path)
    if (!config.sidecar) return undefined
    const local = relative(config.root, path)
    if (local.startsWith("../") || local === "..") return undefined
    const mirror = join(config.sidecar, local)
    return originalExists(mirror) ? mirror : undefined
  }
  // Keep public logical paths, but resolve the mirrored file's own imports
  // from the physical declaration location used by the compiler and stock tsc.
  // A real beside-source declaration takes precedence over a stale mirror.
  project.physicalFile = path => originalExists(path) ? path : sidecar(path) ?? path
  host.readFile = path => virtual.get(resolve(path)) ?? read(path) ?? (sidecar(path) ? read(sidecar(path)) : undefined)
  host.fileExists = path => virtual.has(resolve(path)) || originalExists(path) || Boolean(sidecar(path))
  return project
}

/** Names are per published subpath AND types condition, never per private file.
 * Bare declaration trees have no publishing metadata: every file is an entry.
 * An explicit unresolved entry remains in the map and fails closed.
 */
export function publishedEntrypoints(directory, tsCompiler, contexts) {
  directory = resolve(directory)
  if (statSync(directory).isFile()) return { ".": directory }
  const manifestFile = join(directory, "package.json")
  if (!existsSync(manifestFile)) {
    const entries = {}
    for (const file of filesUnder(directory)) {
      const key = slash(relative(directory, file)).replace(/\.d\.vibex?\.ts$/, ".d.ts")
      if (entries[key]) throw new Error("Ambiguous declaration twins for " + key)
      entries[key] = file
    }
    return entries
  }
  const raw = JSON.parse(readFileSync(manifestFile, "utf8"))
  const manifest = { ...raw, ...raw.publishConfig }
  const entries = {}
  let all
  const custom = new Map(), exclusions = new Map()
  const exportMap = manifest.exports && !Array.isArray(manifest.exports) && typeof manifest.exports === "object" &&
    Object.keys(manifest.exports).some(key => key.startsWith(".")) ? manifest.exports : undefined
  // Exact subpaths override patterns; longest prefixes, then longest trailers,
  // win among matching patterns, independently of object insertion order.
  const exportKeys = Object.keys(exportMap ?? {})
  const patterns = exportKeys.filter(key => key.includes("*")).sort((a, b) =>
    b.indexOf("*") - a.indexOf("*") || b.length - a.length)
  const selectedExport = subpath => exportKeys.includes(subpath) ? subpath : patterns.find(key => {
    const star = key.indexOf("*"), prefix = key.slice(0, star), suffix = key.slice(star + 1)
    return subpath.length >= prefix.length + suffix.length && subpath.startsWith(prefix) && subpath.endsWith(suffix)
  })
  function add(key, target, origin) {
    if (typeof target !== "string") return
    // CSS and WASM have no TypeScript declaration surface. JSON is a tsc module.
    // Missing declaration targets fail closed.
    if (/\.(?:css|wasm)$/.test(target)) return
    const path = resolve(directory, target)
    if (target.includes("*") && key.split("#")[0].includes("*")) {
      const expected = declaration.test(path) ? path
        : path.replace(/\.(?:[cm]?[jt]sx?|vibex?)$/, path.endsWith(".mjs") || path.endsWith(".mts") ? ".d.mts"
          : path.endsWith(".cjs") || path.endsWith(".cts") ? ".d.cts" : ".d.ts")
      all ??= filesUnder(directory, true, true)
      const variants = new Set([expected, path])
      const extension = /\.[^.\/]+$/.exec(path)?.[0]
      const replacements = extension === ".js" || extension === ".jsx" ? [".ts", ".tsx"]
        : extension === ".mjs" ? [".mts"] : extension === ".cjs" ? [".cts"]
        : /^\.vibex?$/.test(extension) ? [".d" + extension + ".ts"] : []
      for (const replacement of replacements) variants.add(path.slice(0, -extension.length) + replacement)
      let found = false
      for (const variant of variants) {
        const pieces = slash(variant).split("*")
        const pattern = new RegExp("^" + pieces.map(p => p.replace(/[.*+?^{}$()|[\]\\]/g, "\\$&")).join("(.*)") + "$")
        for (const file of all) {
          // A declaration twin matching *.ts is evidence for x, not x.d.
          if (declaration.test(file) && /\.[cm]?ts$/.test(variant) && !declaration.test(variant)) continue
          const match = slash(file).match(pattern)
          if (!match) continue
          found = true
          if (exportMap && selectedExport(origin.replace("*", match[1])) !== origin) continue
          entries[key.replace("*", match[1])] ??= file
        }
      }
      if (!found) entries[key] = expected
    } else entries[key] = declarationPath(path) ?? path
  }

  function visit(value, key, origin = key) {
    if (typeof value === "string") return add(key, value, origin)
    if (Array.isArray(value)) return value.forEach((v, i) => visit(v, key + "#fallback" + i, origin))
    if (value === null) {
      if (!exclusions.has(origin)) exclusions.set(origin, [])
      exclusions.get(origin).push(key)
      return
    }
    if (!value || typeof value !== "object") return
    // Discover candidates; ordered condition selection belongs to tsc below.
    for (const [condition, child] of Object.entries(value)) {
      if (!["import", "require", "default", "types"].includes(condition)) {
        if (!custom.has(origin)) custom.set(origin, new Set())
        custom.get(origin).add(condition)
      }
      visit(child, condition === "types" ? key : key + "#" + condition, origin)
    }
  }
  if (manifest.exports !== undefined) {
    const exp = manifest.exports
    if (exp && !Array.isArray(exp) && typeof exp === "object" && Object.keys(exp).some(k => k.startsWith("."))) {
      for (const [key, value] of Object.entries(exp)) visit(value, key)
    } else visit(exp, ".")
  } else if (manifest.types ?? manifest.typings) add(".", manifest.types ?? manifest.typings)
  else {
    const root = declarationPath(join(directory, manifest.main ?? "index"))
    if (root) entries["."] = root
  }
  // Both arrays and conditional objects select ordered alternatives.
  // A later types condition cannot override an earlier resolvable default.
  if (manifest.exports !== undefined) {
    const ts = tsCompiler ?? loadTypeScript()
    const packageName = "__api_identity_snapshot__"
    // A declaration-only snapshot retains source spelling in its export map.
    // Resolve an existing emitted twin through tsc, so condition order and
    // fallbacks match the original package without editing its manifest.
    const declarationTargets = value => {
      if (Array.isArray(value)) return value.map(declarationTargets)
      if (value && typeof value === "object")
        return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, declarationTargets(child)]))
      if (typeof value !== "string" || !value.startsWith("./") || declaration.test(value) ||
          !/\.(?:[cm]?ts|tsx)$/.test(value) || value.includes("*")) return value
      const emitted = declarationPath(resolve(directory, value))
      return emitted ? "./" + slash(relative(directory, emitted)) : value
    }
    const publishedManifest = JSON.stringify({ ...manifest, name: packageName, exports: declarationTargets(manifest.exports) })
    const host = { ...ts.sys, readFile: path => resolve(path) === manifestFile ? publishedManifest : ts.sys.readFile(path) }
    projectSidecarHost(ts, host)
    const clean = key => key.replace(/#(?:fallback\d+|default)(?=#|$)/g, "")
    const applies = (key, meaning, extra) => clean(key).split("#").slice(1).every(condition =>
      condition === meaning || extra.includes(condition) || ts.isApplicableVersionedTypesKey?.(["types"], condition))
    const jsonModules = projectJsonModules(ts, directory)
    const resolutionCaches = new Map()
    const resolvePublished = (subpath, extra, mode) => {
      const options = {
        module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
        allowArbitraryExtensions: true, resolveJsonModule: jsonModules, customConditions: extra
      }
      const context = JSON.stringify([extra, mode])
      if (!resolutionCaches.has(context))
        resolutionCaches.set(context, ts.createModuleResolutionCache(directory, path => path, options))
      return ts.resolveModuleName(packageName + (subpath === "." ? "" : subpath.slice(1)),
        join(directory, "__api_identity_consumer.ts"), options, host,
        resolutionCaches.get(context), undefined, mode).resolvedModule
    }
    const groups = new Map()
    for (const [key, path] of Object.entries(entries)) {
      const subpath = key.split("#")[0]
      if (!groups.has(subpath)) groups.set(subpath, [])
      groups.get(subpath).push([key, path])
    }
    // A wildcard with any concrete members needs no literal placeholder.
    const represented = new Set([...groups.keys()].filter(key => !key.includes("*")).map(selectedExport))
    for (const [subpath, candidates] of groups) {
      for (const [key] of candidates) delete entries[key]
      const pattern = subpath.includes("*")
      if (pattern && represented.has(subpath)) continue
      const origin = selectedExport(subpath) ?? subpath
      const conditions = custom.get(origin) ?? new Set()
      const resolutions = new Map()
      for (const extra of conditionSets(conditions)) {
        for (const [mode, meaning] of [[ts.ModuleKind.ESNext, "import"], [ts.ModuleKind.CommonJS, "require"]]) {
          const resolved = !pattern && resolvePublished(subpath, extra, mode)
          if (!resolved) {
            // After all earlier lookups miss, an active null terminates the
            // search, even inside an array. Only an unblocked, applicable
            // target can stand for a missing declaration in this context.
            if (exclusions.get(origin)?.some(key => applies(key, meaning, extra))) continue
            const missing = candidates.findLast(([key]) => applies(key, meaning, extra))
            if (!missing) continue
            entries[clean(missing[0])] = missing[1]
            resolutions.set(contextKey(subpath, meaning, extra), missing[1])
            continue
          }
          const target = declarationPath(resolved.resolvedFileName) ?? resolved.resolvedFileName
          const applicable = candidates.filter(([key, path]) =>
            (path === target || /\.vibex?$/.test(path) && path.replace(/\.(vibex?)$/, ".d.$1.ts") === target) &&
            applies(key, meaning, extra))
          const key = applicable.map(([key]) => clean(key)).sort((a, b) => a.length - b.length || a.localeCompare(b))[0]
            ?? contextKey(subpath, meaning, extra)
          entries[key] = target
          resolutions.set(contextKey(subpath, meaning, extra), target)
        }
      }
      contexts?.set(subpath, { conditions, resolutions })
    }
  }
  return entries
}

function conditionSets(names) {
  // Bound exponential resolution work. A partial comparison cannot prove identity.
  if (names.size > 8) throw new Error("Too many simultaneous custom export conditions to compare completely")
  const sets = [[]]
  for (const name of [...names].sort()) sets.push(...sets.map(set => [...set, name]))
  return sets
}
const contextKey = (path, mode, extra) => path + "#" + mode + (extra.length ? "#" + JSON.stringify(extra) : "")

// Public discovery keeps conventional branch names. Pair the two snapshots by
// consumer instead, folding only contexts selecting the same pair of files.
function pairContexts(left, right, before, after) {
  // An excluded path on both sides has no public surface.
  const paired = new Set([...before.keys()].filter(path => after.has(path) &&
    (before.get(path).resolutions.size || after.get(path).resolutions.size)))
  for (const entries of [left, right]) {
    for (const key of Object.keys(entries)) if (paired.has(key.split("#")[0])) delete entries[key]
  }
  for (const path of paired) {
    const a = before.get(path), b = after.get(path)
    const pairs = new Map()
    for (const extra of conditionSets(new Set([...a.conditions, ...b.conditions]))) {
      for (const mode of ["import", "require"]) {
        const select = side => side.resolutions.get(contextKey(path, mode, extra.filter(name => side.conditions.has(name))))
        const files = [select(a), select(b)]
        const key = JSON.stringify(files)
        if (!pairs.has(key)) pairs.set(key, [contextKey(path, mode, extra), files])
      }
    }
    for (const [context, [first, second]] of pairs.values()) {
      const key = pairs.size === 1 ? path : context
      if (first) left[key] = first
      if (second) right[key] = second
    }
  }
}

const normalized = text => text.replace(/\s+/gu, " ").trim()
  .replace(/\{@(link(?:code|plain)?)\s+([^}]*?)\s*\}/gu,
    (_, kind, target) => `{@${kind} ${target.trim()}}`)
function documentationText(ts, parts = []) {
  return ts.displayPartsToString(parts.map((part, index) =>
    part.kind === "linkText" && parts[index - 1]?.kind === "linkName" && !/^\s/u.test(part.text)
      ? { ...part, text: " " + part.text } : part))
}
function docs(ts, checker, symbol) {
  const text = normalized(documentationText(ts, symbol.getDocumentationComment(checker)))
  const tags = symbol.getJsDocTags(checker).map(tag =>
    "@" + tag.name + " " + normalized(typeof tag.text === "string" ? tag.text : documentationText(ts, tag.text)))
  return [text, ...tags].join("\n").trim()
}

// TypeScript does not attach JSDoc between a type alias's "=" (or a
// property's ":") and its function type. Those comments are still published
// docs; read that leading trivia rather than silently losing authored tags.
function signatureDocs(ts, checker, signature) {
  const ordinary = docs(ts, checker, signature)
  const node = signature.getDeclaration()
  if (!node) return ordinary
  // An arrow or function expression inherits the JSDoc of the binding it
  // initializes, as a function type does, and declaration emit prints it as
  // that function type. Read both kinds from their own comments only.
  const inherits = ts.isFunctionTypeNode(node) || ts.isConstructorTypeNode(node) || ts.isArrowFunction(node) || ts.isFunctionExpression(node)
  if (ordinary && !inherits) return ordinary
  const source = node.getSourceFile()
  // Same-line trivia after "=" or ":" is classified as trailing by the
  // scanner even though it precedes this type node.
  const ranges = new Map([...(ts.getLeadingCommentRanges(source.text, node.pos) ?? []),
    ...(ts.getTrailingCommentRanges(source.text, node.pos) ?? [])].map(range => [range.pos, range]))
  const comments = [...ranges.values()].sort((a, b) => a.pos - b.pos)
    .map(range => source.text.slice(range.pos, range.end)).filter(text => text.startsWith("/**"))
  // Function-type signatures inherit a binding's prose through TypeScript's
  // symbol API. That prose is already compared on the binding itself. An own
  // inline tag must not make that inherited prose appear removed or replaced.
  if (!comments.length) return inherits ? "" : ordinary
  const parsed = ts.createSourceFile("docs.ts", comments.join("\n") + "\nfunction documented() {}", ts.ScriptTarget.Latest, true)
  const blocks = parsed.statements[0]?.jsDoc ?? []
  const text = normalized(blocks.map(doc => ts.getTextOfJSDocComment(doc.comment) ?? "").join(" "))
  const tags = blocks.flatMap(doc => [...doc.tags ?? []]).map(tag => normalized(tag.getText(parsed).replace(/\r?\n[ \t]*\*[ \t]?/gu, "\n")))
  return [text, ...tags].join("\n").trim()
}

// TypeScript coalesces identical prose across JSDoc blocks. Keep the block
// count as well so adding a duplicate authored comment cannot disappear in
// that normalized documentation view. A generated-only block contributes no
// authored content; existing authored throws remain checked by sameExportDocs.
const docHost = (ts, host) => host && ts.isVariableDeclaration(host) && host.parent && ts.isVariableDeclarationList(host.parent) && host.parent.parent && ts.isVariableStatement(host.parent.parent) ? host.parent.parent : host
const docDeclarations = symbol => symbol?.declarations ?? [symbol?.getDeclaration?.() ?? symbol?.valueDeclaration]
function authoredDocBlocks(ts, symbol, kept = new Set()) {
  const seen = new Set()
  for (const declaration of docDeclarations(symbol)) {
    const host = docHost(ts, declaration)
    if (!host) continue
    for (const doc of host.jsDoc ?? []) {
      if (kept.has(doc)) continue
      const text = normalized(ts.getTextOfJSDocComment(doc.comment) ?? "")
      const tags = [...doc.tags ?? []]
      if (!text && tags.length <= 1 && tags.every(tag => normalized(tag.getText()) === "@throws {never}")) continue
      seen.add(doc)
    }
  }
  return seen.size
}
// A file's header comment stacks onto its first declaration when the
// declaration emit drops the imports between them, as an earlier block of that
// declaration. When the converted entry moves the declaration behind a
// re-export, the header stays verbatim at the head of the entry file on another
// statement: it is neither moved nor lost, so the before side does not count it.
// Every other earlier block still counts, so an added duplicate still fails.
function keptHeaderBlocks(ts, before, after, afterEntry) {
  const kept = new Set()
  const first = afterEntry?.statements?.[0]
  if (!first || docDeclarations(after).some(declaration => docHost(ts, declaration) === first)) return kept
  const head = new Set((ts.getLeadingCommentRanges(afterEntry.text, 0) ?? []).map(range => afterEntry.text.slice(range.pos, range.end)))
  for (const declaration of docDeclarations(before)) {
    const host = docHost(ts, declaration)
    if (!host || host !== host.getSourceFile().statements[0]) continue
    for (const doc of (host.jsDoc ?? []).slice(0, -1)) if (head.has(doc.getText())) kept.add(doc)
  }
  return kept
}
function docBlockDifference(ts, before, after, afterEntry) {
  const a = authoredDocBlocks(ts, before, keptHeaderBlocks(ts, before, after, afterEntry)), b = authoredDocBlocks(ts, after)
  return a === b ? {} : { beforeDocBlocks: a, afterDocBlocks: b }
}

// Will, 2026-11-04 / VIP-27: only an added generated never contract is
// discretionary. Compare in twin -> emitted order; an authored tag on the twin
// is never removed, replaced or normalized away.
function sameExportDocs(ts, checker, symbol, before = "", after = "", beforeSymbol, afterEntry) {
  if (authoredDocBlocks(ts, beforeSymbol, keptHeaderBlocks(ts, beforeSymbol, symbol, afterEntry)) !== authoredDocBlocks(ts, symbol)) return false
  if (before === after) return true
  if (!symbol || /^@(?:throws|exception|rethrows)\b/mu.test(before)) return false
  const declaration = symbol.valueDeclaration ?? symbol.declarations?.[0] ?? symbol.getDeclaration?.()
  if (!declaration) return false
  if (!symbol.getDeclaration) {
    const direct = ts.isFunctionDeclaration(declaration) || ts.isMethodDeclaration(declaration) || ts.isMethodSignature(declaration)
    const binding = ts.isVariableDeclaration(declaration) || ts.isPropertyDeclaration(declaration) || ts.isPropertySignature(declaration)
    if (!direct && !binding) return false
    if (binding && !checker.getNonNullableType(checker.getTypeOfSymbolAtLocation(symbol, declaration)).getCallSignatures().length) return false
  }
  const tags = after.split("\n").filter(line => line.startsWith("@throws "))
  if (!tags.length || tags.length > (symbol.declarations?.length ?? 1) || tags.some(tag => tag !== "@throws {never}")) return false
  // One generated tag per emitted overload, never duplicate tags on one node.
  for (const node of symbol.declarations ?? [declaration]) {
    if (ts.getJSDocTags(node).filter(tag => tag.tagName.text === "throws").length > 1) return false
  }
  return before === after.split("\n").filter(line => line !== "@throws {never}").join("\n").trim()
}

const identityPrelude = `type __Assignable<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type __Same<A, B> =
  (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2)
    ? ((<T>() => T extends B ? 1 : 2) extends (<T>() => T extends A ? 1 : 2) ? true : false)
    : false;
type __Assert<T extends true> = T;
`

// Deferred infer/mapped parameters carry declaration-local tsc identities.
// Intern corresponding modules only after proving their complete resolved
// dependency closures have the same syntax (comments/quotes/specifiers aside).
// Original entry bindings and docs remain checked; shared canonical exports
// prove identity directly, while other exports use generated strict probes.
// Changed or unresolved dependencies invalidate every ancestor, including cycles.
// Two checkouts of one workspace can reach a package as source on one side and
// as its declaration on the other. Both name one module of one package.
function workspaceOrigin(file) {
  for (let dir = dirname(file); dirname(dir) !== dir; dir = dirname(dir)) {
    let manifest
    try { manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) } catch { continue }
    if (!manifest.name) return undefined
    return [manifest.name, slash(relative(dir, file)).replace(/(?:\.d)?(?:\.vibex?)?(?:\.[cm]?tsx?)?$/, "")]
  }
}

// What a module adds to the shared environment: its ambient blocks and every
// local declaration they reach, printed. Source and declaration differ in
// everything else, so only this part of each file can be compared.
// A relative module specifier without its extension, as a conversion may
// respell `./work` as `./work.ts` or `./work.js` in the same declaration.
const specifierStem = specifier => specifier.replace(/\.[cm]?[jt]sx?$|\.vibex?$/, "")

function ambientContribution(ts, source, checker) {
  const printer = ts.createPrinter()
  // An inferred import type names the module the same way a named import does.
  // A generated platform alias can replace an inline structural type.
  // Expand only closed type literals: references, queries, generics and nominal
  // types keep their dependency proof rather than borrowing the merged program.
  const closed = node => {
    if (ts.isTypeReferenceNode(node) || ts.isImportTypeNode(node) ||
        ts.isTypeQueryNode(node) || ts.isTypePredicateNode(node) ||
        ts.isThisTypeNode(node) || ts.isInferTypeNode(node) ||
        ts.isComputedPropertyName(node) ||
        ts.isTypeOperatorNode(node) && node.operator === ts.SyntaxKind.UniqueKeyword || node.typeParameters?.length) return false
    return !ts.forEachChild(node, child => !closed(child))
  }
  const transform = context => {
    const copy = node => ts.visitEachChild(ts.setTextRange(ts.factory.cloneNode(node), { pos: -1, end: -1 }), copy, context)
    const visit = node => {
      if (ts.isImportTypeNode(node) && !node.isTypeOf && node.qualifier && !node.typeArguments?.length) {
        let symbol = checker.getSymbolAtLocation(node.qualifier)
        if (symbol?.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol)
        const declarations = symbol?.declarations
        if (declarations?.length === 1 && ts.isTypeAliasDeclaration(declarations[0]) &&
            !declarations[0].typeParameters?.length && closed(declarations[0].type))
          return copy(declarations[0].type)
      }
      return ts.visitEachChild(node, visit, context)
    }
    return node => ts.visitNode(node, visit)
  }
  const print = node => {
    const transformed = ts.transform(node, [transform])
    const text = printer.printNode(ts.EmitHint.Unspecified, transformed.transformed[0], source)
    transformed.dispose()
    return text.replace(/\s+/gu, " ")
    .replace(/\bimport\((["'])(\.{1,2}\/[^"']*)\1\)/gu, (_, quote, specifier) => "import(" + quote + specifierStem(specifier) + quote + ")")
  }
  const locals = new Map()
  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement)) {
      const clause = statement.importClause, specifier = specifierStem(statement.moduleSpecifier.text)
      const bindings = clause?.namedBindings
      const names = [...(clause?.name ? [clause.name] : []), ...(bindings ? ts.isNamespaceImport(bindings) ? [bindings.name] : bindings.elements.map(element => element.name) : [])]
      for (const name of names) locals.set(name.text, "import " + name.text + " from " + specifier)
    } else if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations)
        if (ts.isIdentifier(declaration.name)) locals.set(declaration.name.text, statement)
    } else if (statement.name && !ts.isModuleDeclaration(statement)) locals.set(statement.name.text, statement)
  }
  const ambient = statement => ts.isModuleDeclaration(statement) &&
    (ts.isStringLiteral(statement.name) || (statement.flags & ts.NodeFlags.GlobalAugmentation))
  const seen = new Set(), printed = [], pending = source.statements.filter(ambient).reverse()
  while (pending.length) {
    const node = pending.pop()
    if (seen.has(node)) continue
    seen.add(node)
    printed.push(typeof node === "string" ? node : print(node))
    if (typeof node === "string") continue
    const reached = []
    const visit = child => {
      if (ts.isIdentifier(child) && locals.has(child.text)) reached.push(locals.get(child.text))
      ts.forEachChild(child, visit)
    }
    visit(node)
    pending.push(...reached.reverse())
  }
  return printed
}

function equivalentModules(ts, program, host, left, right, externalGroups, documentation) {
  const printer = ts.createPrinter({ removeComments: true })
  const checker = program.getTypeChecker()
  const nodes = new Map(), normalized = new Map(), origins = new Map()
  let selfNamespaceImportRuns = 0
  function externalOrigin(file) {
    if (host.identityDiagnosticEnvironment.snapshots.some(base => ownsFile(base, file))) return undefined
    if (origins.has(file)) return origins.get(file)
    const marker = "/node_modules/"
    const start = file.lastIndexOf(marker)
    let origin
    if (start >= 0) {
      const tail = file.slice(start + marker.length).split("/")
      const root = file.slice(0, start + marker.length) + tail.slice(0, tail[0].startsWith("@") ? 2 : 1).join("/")
      let manifest = {}
      try { manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) } catch {}
      origin = JSON.stringify([manifest.name ?? relative(dirname(root), root), manifest.version, slash(relative(root, file)), ...peerInstallation(root, manifest)])
    }
    origins.set(file, origin)
    return origin
  }
  // In declarations an empty export can also hide implicitly exported
  // declarations. It is redundant only when another export declaration or
  // assignment already establishes that explicit export boundary.
  function identityStatements(source) {
    const empty = node => ts.isExportDeclaration(node) && !node.moduleSpecifier &&
      node.exportClause && ts.isNamedExports(node.exportClause) && !node.exportClause.elements.length
    return source.statements.some(node => ts.isExportAssignment(node) || ts.isExportDeclaration(node) && !empty(node))
      ? source.statements.filter(node => !empty(node)) : source.statements
  }
  function syntax(file) {
    if (normalized.has(file)) return normalized.get(file)
    const source = program.getSourceFile(file)
    if (!source) return undefined
    const imports = []
    const factory = ts.factory
    const reexportedLocals = new Set()
    for (const statement of source.statements) {
      if (ts.isExportDeclaration(statement) && !statement.moduleSpecifier && !statement.isTypeOnly &&
          statement.exportClause && ts.isNamedExports(statement.exportClause)) {
        for (const element of statement.exportClause.elements) {
          if (!element.isTypeOnly) reexportedLocals.add((element.propertyName ?? element.name).text)
        }
      } else if (ts.isExportAssignment(statement) && ts.isIdentifier(statement.expression)) {
        reexportedLocals.add(statement.expression.text)
      }
    }
    const canonicalImport = (node, module = node.moduleSpecifier) => {
      const clauseTypeOnly = Boolean(node.importClause.isTypeOnly)
      let bindings = node.importClause.namedBindings
      if (bindings && ts.isNamedImports(bindings)) bindings = factory.updateNamedImports(bindings,
        [...bindings.elements].sort((a, b) => a.name.text.localeCompare(b.name.text))
          .map(specifier => factory.updateImportSpecifier(
            specifier,
            (clauseTypeOnly || Boolean(specifier.isTypeOnly)) && reexportedLocals.has(specifier.name.text),
            specifier.propertyName,
            specifier.name,
          )))
      const keepClauseTypeOnly = clauseTypeOnly && (
        (node.importClause.name && reexportedLocals.has(node.importClause.name.text)) ||
        (bindings && ts.isNamespaceImport(bindings) && reexportedLocals.has(bindings.name.text))
      )
      const clause = factory.updateImportClause(node.importClause, Boolean(keepClauseTypeOnly), node.importClause.name, bindings)
      return factory.updateImportDeclaration(node, node.modifiers, clause, module, node.attributes)
    }
    const imported = node => ts.isImportDeclaration(node) && node.importClause
    const importKey = node => printer.printNode(ts.EmitHint.Unspecified,
      canonicalImport(node, factory.createStringLiteral("__module")), source)
    const orderedMembers = members => {
      const name = node => node.name && (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name) || ts.isNumericLiteral(node.name)) ? node.name.text : undefined
      const counts = new Map()
      for (const member of members) if (name(member) !== undefined) counts.set(name(member), (counts.get(name(member)) ?? 0) + 1)
      const eligible = member => name(member) !== undefined && counts.get(name(member)) === 1 &&
        (ts.isPropertySignature(member) || ts.isMethodSignature(member) ||
          ts.isPropertyDeclaration(member) && !member.initializer || ts.isMethodDeclaration(member))
      const sorted = members.filter(eligible).sort((a, b) => name(a).localeCompare(name(b)))
      let index = 0
      return factory.createNodeArray(members.map(member => eligible(member) ? sorted[index++] : member))
    }
    // tsc reads the standard library's ReadonlyArray<T> as readonly T[] and
    // Array<T> as T[]. Print those references as the array syntax, so a
    // respelling keeps the proof; a local declaration of either name shadows
    // the library and keeps its own spelling.
    const libraryArray = node => {
      if (!ts.isTypeReferenceNode(node) || !ts.isIdentifier(node.typeName) || node.typeArguments?.length !== 1) return undefined
      const name = node.typeName.text
      if (name !== "Array" && name !== "ReadonlyArray") return undefined
      const original = ts.getOriginalNode(node.typeName)
      const declarations = original.parent ? checker.getSymbolAtLocation(original)?.declarations : undefined
      return declarations?.some(declaration => program.isSourceFileDefaultLibrary(declaration.getSourceFile())) ? name : undefined
    }
    const transform = context => {
      const visit = node => {
        const array = libraryArray(node)
        if (array) {
          const list = factory.createArrayTypeNode(ts.visitNode(node.typeArguments[0], visit))
          return array === "ReadonlyArray" ? factory.createTypeOperatorNode(ts.SyntaxKind.ReadonlyKeyword, list) : list
        }
        if (ts.isTypeLiteralNode(node)) node = factory.updateTypeLiteralNode(node, orderedMembers(node.members))
        else if (ts.isInterfaceDeclaration(node)) node = factory.updateInterfaceDeclaration(node, node.modifiers, node.name, node.typeParameters, node.heritageClauses, orderedMembers(node.members))
        else if (ts.isClassDeclaration(node)) node = factory.updateClassDeclaration(node, node.modifiers, node.name, node.typeParameters, node.heritageClauses, orderedMembers(node.members))
        if (ts.isStringLiteral(node)) {
          const p = node.parent
          const module = p && ((ts.isImportDeclaration(p) || ts.isExportDeclaration(p)) && p.moduleSpecifier === node ||
            ts.isLiteralTypeNode(p) && p.parent && ts.isImportTypeNode(p.parent) && p.parent.argument === p ||
            ts.isExternalModuleReference(p) && p.expression === node)
          if (module) { imports.push(node); return ts.factory.createStringLiteral("__edge" + (imports.length - 1)) }
          return ts.factory.createStringLiteral(node.text)
        }
        const visited = ts.visitEachChild(node, visit, context)
        return imported(visited) ? canonicalImport(visited) : visited
      }
      return source => {
        const original = identityStatements(source)
        const sorted = original.filter(imported).sort((a, b) => importKey(a).localeCompare(importKey(b)))
        let index = 0
        const statements = original.map(statement => imported(statement) ? sorted[index++] : statement)
        const selfExport = statement => ts.isExportDeclaration(statement) &&
          statement.exportClause && ts.isNamespaceExport(statement.exportClause) && statement.moduleSpecifier &&
          host.resolveModuleNameLiterals([statement.moduleSpecifier], file, undefined,
            program.getCompilerOptions(), source)[0].resolvedModule?.resolvedFileName === file
        // A self-namespace export adds no dependency load. Move it only across
        // bound imports in the same run; keep every other statement's order.
        for (let start = 0; start < statements.length;) {
          let end = start
          while (end < statements.length && (imported(statements[end]) || selfExport(statements[end]))) end++
          if (end === start) { start++; continue }
          const run = statements.slice(start, end)
          const reordered = [...run.filter(imported), ...run.filter(statement => !imported(statement))]
          if (run.some((statement, i) => statement !== reordered[i])) selfNamespaceImportRuns++
          statements.splice(start, run.length, ...reordered)
          start = end
        }
        return ts.visitNode(factory.updateSourceFile(source, statements), visit)
      }
    }
    const transformed = ts.transform(source, [transform])
    let text = printer.printFile(transformed.transformed[0])
    transformed.dispose()
    const resolved = host.resolveModuleNameLiterals(imports, file, undefined, program.getCompilerOptions(), source)
    const ambientImports = []
    const deps = imports.flatMap((literal, index) => {
      if (resolved[index].resolvedModule) return [resolved[index].resolvedModule.resolvedFileName]
      // Built-ins such as node:stream resolve to ambient module declarations,
      // not a physical module file. Prove those declaration sources too; a
      // genuinely missing import still invalidates the complete closure.
      const declarations = checker.getSymbolAtLocation(literal)?.declarations
      if (!declarations?.length || !declarations.every(node =>
        ts.isModuleDeclaration(node) && ts.isStringLiteral(node.name))) return [undefined]
      const files = [...new Set(declarations.map(node => node.getSourceFile().fileName))]
      // Two ambient names can live in the same file and have distinct nominal
      // exports. Keep the selected name and edge boundary in the syntax proof.
      ambientImports.push([index, literal.text, files.length])
      return files
    })
    text += JSON.stringify(ambientImports)
    for (const ref of source.referencedFiles) deps.push(resolve(dirname(file), ref.fileName))
    for (const ref of source.typeReferenceDirectives)
      deps.push(host.identityResolveTypeReferenceDirective
        ? host.identityResolveTypeReferenceDirective(ref, file)?.resolvedFileName
        : ts.resolveTypeReferenceDirective(ref.fileName, file, program.getCompilerOptions(), host).resolvedTypeReferenceDirective?.resolvedFileName)
    const value = { text, deps }
    normalized.set(file, value)
    return value
  }
  // A declaration-only forwarding module adds no declarations of its own.
  // Follow it only when every exported name, symbol and value/type meaning
  // is exactly the underlying module's. Dependency syntax and ambient closure
  // still have to pass the ordinary one-to-one proof below.
  const forwarding = new Map()
  const unalias = symbol => symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol
  function forwarded(file, trail = new Set()) {
    if (forwarding.has(file)) return forwarding.get(file)
    if (trail.has(file)) return file
    const source = program.getSourceFile(file)
    const statements = source && identityStatements(source)
    if (!statements?.length || !statements.every(statement =>
      ts.isExportDeclaration(statement) && statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier))) return file
    const modules = statements.map(statement => host.resolveModuleNameLiterals([statement.moduleSpecifier], file,
      undefined, program.getCompilerOptions(), source)[0].resolvedModule?.resolvedFileName)
    const target = modules[0], targetSource = target && program.getSourceFile(target)
    if (!targetSource || modules.some(module => module !== target)) return file
    const symbol = checker.getSymbolAtLocation(source), targetSymbol = checker.getSymbolAtLocation(targetSource)
    if (!symbol || !targetSymbol) return file
    const exports = checker.getExportsOfModule(symbol), targets = new Map(checker.getExportsOfModule(targetSymbol).map(symbol => [symbol.name, unalias(symbol)]))
    if (!exports.length || exports.length !== targets.size || exports.some(symbol => {
      const original = unalias(symbol)
      if (targets.get(symbol.name) !== original) return true
      // A type-only export must not make a value available to typeof import.
      return Boolean(original.flags & ts.SymbolFlags.Value) && symbol.declarations?.some(declaration => {
        for (let node = declaration; node && !ts.isSourceFile(node); node = node.parent)
          if (ts.isExportDeclaration(node) && node.isTypeOnly || ts.isExportSpecifier(node) && node.isTypeOnly) return true
        return false
      })
    })) return file
    const result = forwarded(target, new Set([...trail, file]))
    if (trail.has(result) || result === file) return file
    forwarding.set(file, result)
    return result
  }
  function pair(a, b) {
    const key = a + "\0" + b
    if (nodes.has(key)) return nodes.get(key)
    const node = { a, b, good: true, parents: [] }
    nodes.set(key, node)
    if (a === b) return node
    if (externalOrigin(a) !== externalOrigin(b)) { node.good = false; return node }
    const forwardedA = forwarded(a), forwardedB = forwarded(b)
    if (forwardedA !== a || forwardedB !== b) {
      node.forwarding = true
      pair(forwardedA, forwardedB).parents.push(node)
      return node
    }
    const x = syntax(a), y = syntax(b)
    // A package's JavaScript outside the program declares no types. The same
    // package file with the same bytes is the same module on both sides.
    if (!x && !y && externalOrigin(a) !== undefined && host.readFile(a) !== undefined && host.readFile(a) === host.readFile(b)) {
      node.outside = true
      return node
    }
    if (!x || !y || x.text !== y.text || x.deps.length !== y.deps.length || documentation && !documentation(a, b)) { node.good = false; return node }
    for (let i = 0; i < x.deps.length; i++) {
      if (!x.deps[i] || !y.deps[i]) { node.good = false; continue }
      pair(x.deps[i], y.deps[i]).parents.push(node)
    }
    return node
  }
  for (const key of Object.keys(left)) if (right[key]) pair(left[key], right[key])
  // Entry syntax can legitimately differ (alias expansion/import order).
  // Seed dependency pairs independently using tsc's package identities, then
  // prove their full resolved closures before interning either copy.
  for (const files of externalGroups.values()) {
    const [a, b, ...extra] = [...files]
    if (a && b && !extra.length) pair(a, b)
  }
  // Paths and frozen resolution edges can bypass tsc package IDs. Recover
  // the same candidates from logical installed-package/module origins.
  const logicalGroups = new Map()
  for (const source of program.getSourceFiles()) {
    if (program.isSourceFileDefaultLibrary(source)) continue
    const origin = externalOrigin(source.fileName)
    if (origin === undefined) continue
    if (!logicalGroups.has(origin)) logicalGroups.set(origin, [])
    logicalGroups.get(origin).push(source.fileName)
  }
  for (const files of logicalGroups.values()) if (files.length === 2) pair(files[0], files[1])
  const bad = [...nodes.values()].filter(n => !n.good)
  for (let i = 0; i < bad.length; i++) for (const parent of bad[i].parents) {
    if (parent.good) { parent.good = false; bad.push(parent) }
  }
  // Only one-to-one pairings preserve the distinct nominal identities of two
  // same-text modules in a single tree.
  const candidates = [...nodes.values()].filter(n => n.good && n.a !== n.b && !n.forwarding)
  const from = new Map(), to = new Map()
  for (const n of candidates) {
    from.set(n.b, (from.get(n.b) ?? new Set()).add(n.a))
    to.set(n.a, (to.get(n.a) ?? new Set()).add(n.b))
  }
  for (const n of candidates) if (from.get(n.b).size !== 1 || to.get(n.a).size !== 1) {
    n.good = false; bad.push(n)
  }
  for (let i = 0; i < bad.length; i++) for (const parent of bad[i].parents) {
    if (parent.good) { parent.good = false; bad.push(parent) }
  }
  // A file outside the program proves its parents but has nothing to intern.
  const equivalent = new Map([...candidates, ...[...nodes.values()].filter(n => n.forwarding)].filter(n => n.good && !n.outside).map(n => [n.b, n.a]))
  // Syntax identity alone ignores comments. Reuse the same closure proof for
  // documentation only when every attached JSDoc in that closure also agrees.
  const comments = new Map()
  function documentationFingerprint(file) {
    if (comments.has(file)) return comments.get(file)
    const source = program.getSourceFile(file), pending = [source], texts = []
    while (pending.length) {
      const node = pending.pop()
      for (const doc of node.jsDoc ?? []) texts.push(source.text.slice(doc.pos, doc.end).replace(/\s+/gu, " ").trim())
      ts.forEachChild(node, child => { pending.push(child) })
    }
    // Detached JSDoc on inline function types is absent from node.jsDoc.
    // Include doc-shaped lexical blocks conservatively in this reuse proof:
    // even one inside a literal may invalidate reuse, never establish it.
    texts.push(...(source.text.match(/\/\*\*[\s\S]*?\*\//gu) ?? []).map(text => text.replace(/\s+/gu, " ").trim()))
    const text = texts.join("\0")
    comments.set(file, text)
    return text
  }
  const docBad = [...nodes.values()].filter(n => !n.good || n.a !== n.b && !n.outside && documentationFingerprint(n.a) !== documentationFingerprint(n.b))
  const invalidDocs = new Set(docBad)
  for (let i = 0; i < docBad.length; i++) for (const parent of docBad[i].parents) {
    if (!invalidDocs.has(parent)) { invalidDocs.add(parent); docBad.push(parent) }
  }
  equivalent.documentation = new Map(candidates.filter(n => n.good && !n.outside && !invalidDocs.has(n)).map(n => [n.b, n.a]))
  equivalent.normalization = { selfNamespaceImportRuns }
  return equivalent
}

// Prove an alias independently of unrelated declarations in its source file.
// Equal printed syntax is necessary, but every referenced binding must also
// correspond: a local alias is followed recursively, while other declarations
// require the complete module-closure proof. Bound parameters and infer/member
// symbols correspond only at the same positions inside the paired aliases.
// Failed dependencies invalidate their ancestors, including recursive cycles.
function typeAliasIdentity(ts, checker, equivalents) {
  const printer = ts.createPrinter({ removeComments: true })
  const text = node => ts.isSourceFile(node) ? printer.printFile(node) :
    printer.printNode(ts.EmitHint.Unspecified, node, node.getSourceFile())
  const canonical = file => equivalents.get(file) ?? file
  const path = node => {
    const parts = []
    while (node.parent) {
      const children = []
      ts.forEachChild(node.parent, child => { children.push(child) })
      parts.push(children.indexOf(node))
      node = node.parent
    }
    return parts.join(".")
  }
  const unalias = symbol => symbol?.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol
  const moduleBinding = (a, b) => {
    const left = a.declarations ?? [], right = b.declarations ?? []
    return left.length > 0 && left.length === right.length && left.every((decl, i) => {
      const other = right[i]
      return canonical(decl.getSourceFile().fileName) === canonical(other.getSourceFile().fileName) &&
        decl.kind === other.kind && path(decl) === path(other) && text(decl) === text(other)
    })
  }
  return (left, right) => {
    const pairs = new Map(), nodes = []
    function pair(a, b) {
      a = unalias(a); b = unalias(b)
      if (!a || !b) return { good: false, parents: [] }
      if (pairs.get(a)?.has(b)) return pairs.get(a).get(b)
      const node = { good: true, parents: [] }
      if (!pairs.has(a)) pairs.set(a, new Map())
      pairs.get(a).set(b, node); nodes.push(node)
      if (a === b || moduleBinding(a, b)) return node
      const ad = a.declarations, bd = b.declarations
      if (ad?.length !== 1 || bd?.length !== 1 ||
          !ts.isTypeAliasDeclaration(ad[0]) || !ts.isTypeAliasDeclaration(bd[0]) ||
          text(ad[0]) !== text(bd[0])) { node.good = false; return node }
      const corresponding = new Map()
      function align(x, y) {
        if (x.kind !== y.kind) { node.good = false; return }
        corresponding.set(x, y)
        const xs = [], ys = []
        ts.forEachChild(x, child => { xs.push(child) })
        ts.forEachChild(y, child => { ys.push(child) })
        if (xs.length !== ys.length) { node.good = false; return }
        xs.forEach((child, index) => align(child, ys[index]))
      }
      align(ad[0], bd[0])
      for (const [x, y] of corresponding) {
        const importLiteral = ts.isStringLiteral(x) && ts.isLiteralTypeNode(x.parent) &&
          ts.isImportTypeNode(x.parent.parent)
        if (!ts.isIdentifier(x) && !importLiteral) continue
        const as = unalias(checker.getSymbolAtLocation(x)), bs = unalias(checker.getSymbolAtLocation(y))
        const bound = as?.declarations?.length && as.declarations.length === bs?.declarations?.length &&
          as.declarations.every((decl, i) => corresponding.get(decl) === bs.declarations[i])
        if (bound) continue
        const dependency = pair(as, bs)
        dependency.parents.push(node)
        if (!dependency.good) node.good = false
      }
      return node
    }
    const root = pair(left, right), bad = nodes.filter(node => !node.good)
    for (let i = 0; i < bad.length; i++) for (const parent of bad[i].parents)
      if (parent.good) { parent.good = false; bad.push(parent) }
    return root.good
  }
}

// Declarations that neither snapshot emitted. The checker reads only emitted
// trees, so the caller supplies each missing declaration's emit diagnostics:
// { before: { "dir/x.d.ts": [{ code, file, line, column }] }, after: { ... } },
// paths relative to each snapshot. A declaration missing on both sides with
// the same nonempty set of codes and source locations compares equal; any
// other listed absence stays unequal. A real saved source can instead be
// checked against the other side's real declaration. Without that proof's
// source and emit evidence, one-sided availability remains a blocking error.
const absentReferenceCodes = new Set([2305, 2307, 2339, 2459, 2460, 2614, 2694, 2724])
const absentReason = records => (Array.isArray(records) ? records : []).map(record =>
  [String(record.code ?? "").replace(/^TS/, ""), slash(String(record.file ?? "")).replace(/^\.\//, ""),
    record.line ?? "", record.column ?? ""].join(":")).sort()
const declarationTwins = path => [path, ...(/\.d\.vibex?\.ts$/.test(path)
  ? [path.replace(/\.d\.vibex?\.ts$/, ".d.ts")]
  : [path.replace(/\.d\.ts$/, ".d.vibe.ts"), path.replace(/\.d\.ts$/, ".d.vibex.ts")])]

function planAbsentDeclarations(before, after, supplied, exists) {
  const plan = { declarations: new Map(), paths: new Map(), sources: new Map(), diagnostics: [] }
  if (!supplied) return plan
  const sides = { before: supplied.before ?? {}, after: supplied.after ?? {} }
  const names = new Map()
  for (const side of ["before", "after"]) for (const [name, records] of Object.entries(sides[side])) {
    const declaration = slash(name).replace(/^\.\//, "")
    if (!declaration.endsWith(".d.ts") && !declaration.endsWith(".d.mts") && !declaration.endsWith(".d.cts"))
      plan.diagnostics.push({ declaration, side, blocking: true, diagnostic: "Absent declaration is not a declaration path: " + declaration })
    else names.set(declaration, { ...names.get(declaration), [side]: records })
  }
  for (const [declaration, reasons] of [...names].sort(([a], [b]) => a.localeCompare(b))) {
    const paths = { before: resolve(before, declaration), after: resolve(after, declaration) }
    // A side's saved source can itself be a twin, such as a native sidecar the
    // checker reads in place of the absent declaration; it is not an emitted one.
    const saved = side => supplied.sources?.[side]?.[declaration]
    const present = Object.entries(paths).filter(([side, path]) => declarationTwins(path)
      .some(twin => twin !== saved(side) && exists(twin))).map(([side]) => side)
    const sources = { before: supplied.sources?.before?.[declaration], after: supplied.sources?.after?.[declaration] }
    if (present.length === 1) {
      const emitted = present[0], missing = emitted === "before" ? "after" : "before"
      // Availability is not equality. Compare the recorded original source
      // against the real header through the ordinary strict API proof.
      if (sources[missing] && exists(sources[missing]) && absentReason(reasons[missing]).length && !absentReason(reasons[emitted]).length) {
        plan.sources.set(paths[missing], sources[missing])
        plan.declarations.set(declaration, { declaration, equal: false, comparedFromSource: true,
          declarationSide: emitted, reason: "saved source compared against the emitted declaration" })
        continue
      }
    }
    if (present.length) {
      plan.diagnostics.push({ declaration, blocking: true, diagnostic: "Declaration listed as absent exists on the " +
        present.join(" and ") + " side; a one-sided absence never compares equal: " + declaration })
      continue
    }
    const a = absentReason(reasons.before), b = absentReason(reasons.after)
    const equal = a.length > 0 && JSON.stringify(a) === JSON.stringify(b)
    const reason = equal ? "absent on both sides with the same emit diagnostics: " + a.join(", ")
      : !a.length || !b.length ? "absent on both sides; emit diagnostics supplied for the " +
        (a.length ? "before" : b.length ? "after" : "neither") + " side only"
      : "absent on both sides with different emit diagnostics: before " + a.join(", ") + "; after " + b.join(", ")
    const record = { declaration, equal, reason, before: a, after: b }
    plan.declarations.set(declaration, record)
    // Both sides kept the source: the checker reads it, so its exports compare
    // like any other module's and the emit diagnostics decide nothing.
    if (sources.before && sources.after) {
      record.comparedFromSource = true
      plan.sources.set(paths.before, sources.before)
      plan.sources.set(paths.after, sources.after)
    } else for (const path of Object.values(paths)) plan.paths.set(path, record)
  }
  return plan
}

// References into an absent declaration fail the same way in both snapshots.
// They stop blocking the entry group only when each file's failed references
// (code, target module and name) agree on both sides; the exports reaching
// them become unavailable one by one in prepareComparison.
function attributeAbsentReferences(ts, program, checker, diagnostics, before, after, absent, resolution, host) {
  const attributed = new Map(), mismatches = []
  if (!absent.paths.size) return { attributed, mismatches, resolveAbsent: () => undefined }
  const absentPaths = new Set(absent.paths.keys())
  const probeHost = { ...host,
    fileExists: path => absentPaths.has(resolve(path)) || host.fileExists(path),
    directoryExists: dir => [...absentPaths].some(path => path.startsWith(resolve(dir) + "/")) ||
      (host.directoryExists ? host.directoryExists(dir) : true) }
  const targetOf = (literal, file) => {
    const source = literal.getSourceFile()
    const resolved = ts.resolveModuleName(literal.text, file, resolution, probeHost, undefined, undefined,
      ts.getModeForUsageLocation(source, literal, resolution)).resolvedModule?.resolvedFileName
    return resolved && resolve(resolved)
  }
  const stars = new Map()
  // The absent declaration a module reaches, itself or through `export *`.
  const resolveAbsent = (file, trail = new Set()) => {
    if (absent.paths.has(file)) return absent.paths.get(file)
    if (stars.has(file)) return stars.get(file)
    if (trail.has(file)) return undefined
    trail.add(file)
    let found
    for (const statement of program.getSourceFile(file)?.statements ?? []) {
      if (!ts.isExportDeclaration(statement) || statement.exportClause || !statement.moduleSpecifier ||
          !ts.isStringLiteral(statement.moduleSpecifier)) continue
      const target = targetOf(statement.moduleSpecifier, file)
      if (target && (found = resolveAbsent(target, trail))) break
    }
    stars.set(file, found)
    return found
  }
  const nodeAt = (source, position) => {
    let found
    const visit = node => {
      if (node.getStart(source) <= position && position < node.end) { found = node; ts.forEachChild(node, visit) }
    }
    ts.forEachChild(source, visit)
    return found
  }
  const moduleLiteral = node => {
    for (let n = node; n && !ts.isSourceFile(n); n = n.parent) {
      if ((ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) && n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier)) return n.moduleSpecifier
      if (ts.isImportTypeNode(n) && ts.isLiteralTypeNode(n.argument) && ts.isStringLiteral(n.argument.literal)) return n.argument.literal
      if (ts.isImportEqualsDeclaration(n) && ts.isExternalModuleReference(n.moduleReference) && ts.isStringLiteral(n.moduleReference.expression)) return n.moduleReference.expression
      if (ts.isQualifiedName(n) || ts.isPropertyAccessExpression(n)) {
        let left = ts.isQualifiedName(n) ? n.left : n.expression
        while (ts.isQualifiedName(left) || ts.isPropertyAccessExpression(left)) left = ts.isQualifiedName(left) ? left.left : left.expression
        const declaration = ts.isIdentifier(left) ? checker.getSymbolAtLocation(left)?.declarations?.[0] : undefined
        if (declaration && ts.isNamespaceImport(declaration)) return declaration.parent.parent.moduleSpecifier
        if (declaration && ts.isImportEqualsDeclaration(declaration) && ts.isExternalModuleReference(declaration.moduleReference))
          return declaration.moduleReference.expression
        return undefined
      }
    }
    return undefined
  }
  const owned = file => [before, after].find(base => ownsFile(base, file))
  const logical = (base, file) => slash(relative(base, file)).replace(/\.d\.vibex?\.ts$/, ".d.ts")
  const records = new Map()
  for (const d of diagnostics) {
    if (!d.file || d.start === undefined || !absentReferenceCodes.has(d.code) || !owned(d.file)) continue
    records.set(d.file + "\0" + d.start + "\0" + d.code, d)
  }
  const files = new Map()
  for (const [key, d] of records) {
    const base = owned(d.file), source = program.getSourceFile(d.file)
    const node = source && nodeAt(source, d.start)
    const literal = node && moduleLiteral(node)
    const target = literal && ts.isStringLiteral(literal) ? targetOf(literal, d.file) : undefined
    const record = target && (d.code === 2307 ? absent.paths.get(target) : resolveAbsent(target))
    if (!record) continue
    const file = logical(base, d.file)
    if (!files.has(file)) files.set(file, { before: [], after: [], keys: [] })
    files.get(file)[base === before ? "before" : "after"].push(
      [d.code, logical(owned(target) ?? base, target), d.code === 2307 || !ts.isIdentifier(node) ? "" : node.text].join("\0"))
    files.get(file).keys.push([key, record])
  }
  for (const [file, item] of files) {
    if (JSON.stringify(item.before.sort()) === JSON.stringify(item.after.sort()))
      for (const [key, record] of item.keys) attributed.set(key, record)
    else mismatches.push({ file, blocking: true, diagnostic: "References into absent declarations differ between the snapshots in " + file +
      "; they cannot be judged identically" })
  }
  return { attributed, mismatches, resolveAbsent: (literal, file) => {
    const target = targetOf(literal, file)
    return target && resolveAbsent(target)
  } }
}

// Read the inherited project setting rather than assuming a JSON export opts
// the project into JSON imports. Declaration-only snapshots may have no config.
function projectJsonModules(ts, path) {
  const start = statSync(path).isFile() ? dirname(path) : path
  const config = ["vibe.config.json", "tsconfig.json"]
    .map(name => ts.findConfigFile(start, ts.sys.fileExists, name)).filter(Boolean)
    .sort((a, b) => dirname(b).length - dirname(a).length)[0]
  if (!config) return true
  return ts.getParsedCommandLineOfConfigFile(config, {}, {
    ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {},
  })?.options.resolveJsonModule ?? false
}

function comparisonOptions(ts, before, after, options) {
  const contexts = options.projectContexts ?? []
  // Project libraries add to the default one, so a dependency's declaration
  // that names DOM types under a project's skipLibCheck stays comparable.
  const libraries = [...new Set(contexts.flatMap(context => context.compilerOptions?.lib ?? []))]
  return {
    target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    types: [], allowImportingTsExtensions: true, allowArbitraryExtensions: true,
    resolveJsonModule: projectJsonModules(ts, before) && projectJsonModules(ts, after),
    ...(libraries.length ? { lib: [ts.getDefaultLibFileName({ target: ts.ScriptTarget.ESNext }), ...libraries] } : {}),
    ...options.compilerOptions,
    // Mandatory even if the caller uses a looser optional property policy.
    exactOptionalPropertyTypes: true,
    strict: true, strictNullChecks: true, strictFunctionTypes: true, noImplicitAny: true, noImplicitThis: true,
    noEmit: true, skipLibCheck: false, noCheck: false, allowSyntheticDefaultImports: true,
  }
}

// Follow the same resolution graph as the probes, from parsed files alone. A
// program over every entry would let a later entry's crash replace the
// diagnostic of an earlier invalid batch.
function ambientEntrypoints(ts, before, after, left, right, keys, options) {
  const compiler = comparisonOptions(ts, before, after, options)
  // The walk writes parent links, so it must not see the shared parsed files.
  const { host } = createIdentityHost(ts, compiler, before, after,
    { ...options, dependencyDocuments: undefined }, new Map())
  const root = file => file && /\.vibex?$/.test(file) && host.fileExists(file.replace(/\.(vibex?)$/, ".d.$1.ts"))
    ? file.replace(/\.(vibex?)$/, ".d.$1.ts") : file
  const files = new Map()
  const read = file => {
    if (files.has(file)) return files.get(file)
    const record = { ambient: false, targets: [] }
    files.set(file, record)
    if (!/\.[cm]?[jt]sx?$/.test(file) || !host.fileExists(file)) return record
    const source = host.getSourceFile(file, { languageVersion: ts.ScriptTarget.Latest,
      impliedNodeFormat: ts.getImpliedNodeFormatForFile(file, undefined, host, compiler) })
    if (!source) return record
    record.ambient = !ts.isExternalModule(source) || source.statements.some(statement =>
      ts.isModuleDeclaration(statement) && (statement.flags & ts.NodeFlags.GlobalAugmentation || ts.isStringLiteral(statement.name)) ||
      ts.isNamespaceExportDeclaration(statement))
    const literals = []
    const visit = node => {
      const name = ts.isImportDeclaration(node) || ts.isExportDeclaration(node) ? node.moduleSpecifier
        : ts.isExternalModuleReference(node) ? node.expression
        : ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) ? node.argument.literal
        : ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword ? node.arguments[0]
        : ts.isModuleDeclaration(node) ? node.name : undefined
      if (name && ts.isStringLiteralLike(name)) literals.push(name)
      ts.forEachChild(node, child => { child.parent ??= node; visit(child) })
    }
    visit(source)
    record.targets = [
      ...source.referencedFiles.map(reference => resolve(dirname(file), reference.fileName)),
      ...source.typeReferenceDirectives.map(reference =>
        host.identityResolveTypeReferenceDirective(reference, file)?.resolvedFileName),
      ...host.resolveModuleNameLiterals(literals, file, undefined, compiler, source)
        .map(({ resolvedModule }) => resolvedModule?.resolvedFileName),
    ].filter(Boolean).map(target => resolve(target))
    return record
  }
  // One entry per ambient file is enough to keep that file in every batch.
  const kept = new Set()
  return keys.filter(key => {
    const reached = new Set([left[key], right[key]].filter(Boolean).map(file => resolve(root(file))))
    for (const file of reached) for (const target of read(file).targets) reached.add(target)
    const added = [...reached].filter(file => read(file).ambient && !kept.has(file))
    for (const file of added) kept.add(file)
    return added.length > 0
  })
}

/** Compile a generated .ts probe. Generic type exports get a local bridge
 * inside their own declaration module, so constraints and private aliases
 * resolve in their original scope; a generic factory preserves constraints.
 * No files are written to either input tree.
 */
export function compareApiIdentity(ts, before, after, options = {}) {
  let stage = "entrypoints", progressDetails = {}
  const started = performance.now()
  try {
    before = resolve(before); after = resolve(after)
    const beforeContexts = new Map(), afterContexts = new Map()
    const left = Object.fromEntries(Object.entries(options.beforeEntrypoints ?? publishedEntrypoints(before, ts, beforeContexts))
      .map(([key, path]) => [key, resolve(before, path)]))
    const right = Object.fromEntries(Object.entries(options.afterEntrypoints ?? publishedEntrypoints(after, ts, afterContexts))
      .map(([key, path]) => [key, resolve(after, path)]))
    pairContexts(left, right, beforeContexts, afterContexts)
    const keys = [...new Set([...Object.keys(left), ...Object.keys(right)])].sort()
    const size = options.entryBatchSize ?? 8
    if (!Number.isSafeInteger(size) || size < 1) throw new Error("entryBatchSize must be a positive safe integer")
    // Batches are subsets of one program. An entry that adds to the global scope
    // or a module stays in each one, or the rest lose names the whole program has.
    const ambientKeys = keys.length > size
      ? ambientEntrypoints(ts, before, after, left, right, keys, options) : []
    const result = { identical: true, comparisonComplete: true, nameDifferences: [], typeDifferences: [], docDifferences: [], environmentDiagnostics: [] }
    if (options.includeComparedFiles) result.comparedFiles = { before: [], after: [] }
    const seen = new Set()
    // Entry groups overlap in the modules they reach. Records are plain and
    // live for this comparison only; `identityReuse: false` turns this off.
    const identityReuse = options.identityReuse === false ? undefined : options.identityReuse ?? { files: new Map(), nominal: new Map() }
    for (let offset = 0; offset < Math.max(1, keys.length); offset += size) {
      const batch = [...new Set([...keys.slice(offset, offset + size), ...ambientKeys])].sort()
      const pick = entries => Object.fromEntries(batch.filter(key => entries[key]).map(key => [key, entries[key]]))
      const part = compareUnchecked(ts, before, after,
        { ...options, identityReuse, beforeEntrypoints: pick(left), afterEntrypoints: pick(right) }, (value, details = {}) => {
          stage = value
          progressDetails = { entryOffset: offset, entryCount: batch.length, totalEntries: keys.length, ...details }
          if (options.profile) console.error(JSON.stringify({ stage,
            elapsedMs: Math.round(performance.now() - started), ...progressDetails, ...process.memoryUsage() }))
        }, [left, right])
      for (const field of ["nameDifferences", "typeDifferences", "docDifferences", "environmentDiagnostics"]) {
        for (const item of part[field]) {
          const key = field + ":" + JSON.stringify(item)
          if (!seen.has(key)) { result[field].push(item); seen.add(key) }
        }
      }
      if (result.comparedFiles) for (const side of ["before", "after"])
        result.comparedFiles[side] = [...new Set([...result.comparedFiles[side], ...(part.comparedFiles?.[side] ?? [])])].sort()
      for (const record of part.absentDeclarations ?? []) {
        result.absentDeclarations ??= []
        if (!result.absentDeclarations.some(item => item.declaration === record.declaration)) result.absentDeclarations.push(record)
      }
      result.identical &&= part.identical
      result.comparisonComplete &&= part.comparisonComplete
      // A later crash must not replace the diagnostic that already made this
      // package unavailable. Incomplete receipts never establish API identity.
      // Exports unavailable on their own leave the later groups comparable.
      if (groupBlocked(part)) break
    }
    if (groupBlocked(result)) result.typeDifferences = []
    return result
  } catch (error) {
    const failure = { stage, ...progressDetails, elapsedMs: Math.round(performance.now() - started),
      error: error?.name ?? "Error", ...process.memoryUsage() }
    return { identical: false, comparisonComplete: false, nameDifferences: [],
      typeDifferences: [], docDifferences: [], failure,
      environmentDiagnostics: [{ blocking: true,
        diagnostic: "API identity comparison failed during " + stage + ": " +
          (error?.name ?? "Error") + ": " + (error?.message ?? String(error)) }] }
  }
}

// A blocking record without `scope: "export"` makes its whole entry group
// unavailable; an export-scoped one makes only that export unavailable.
const groupBlocked = result => !result.comparisonComplete &&
  (result.failure !== undefined || result.environmentDiagnostics.some(d => d.blocking && d.scope !== "export"))

function createIdentityHost(ts, compilerOptions, before, after, options, virtual) {
  const host = ts.createCompilerHost(compilerOptions)
  const originalRead = host.readFile.bind(host)
  const fileContents = new Map()
  host.readFile = file => {
    const key = resolve(file)
    if (!fileContents.has(key)) fileContents.set(key, originalRead(file))
    return fileContents.get(key)
  }
  const discoveredProject = projectSidecarHost(ts, host, virtual)
  const recordedProjects = new Map()
  for (const context of options.projectContexts ?? []) for (const file of context.files) {
    const key = resolve(file), previous = recordedProjects.get(key)
    const value = { root: context.directory, options: context.compilerOptions }
    if (previous && JSON.stringify(previous) !== JSON.stringify(value))
      throw new Error("Conflicting recorded declaration project context")
    recordedProjects.set(key, value)
  }
  const project = file => recordedProjects.get(resolve(file)) ?? discoveredProject(file)
  project.physicalFile = discoveredProject.physicalFile
  // Reuse parsed sources only while their virtual text remains unchanged.
  const sourceCache = new Map()
  const implicitTypeOrigins = new WeakMap()
  const getSource = host.getSourceFile.bind(host)
  host.getSourceFile = (file, languageVersion, onError, fresh) => {
    const key = resolve(file), cached = sourceCache.get(key)
    if (!fresh && cached && cached.text === host.readFile(file)) return cached
    const text = host.readFile(file)
    const owned = recordedProjects.has(key) || [before, after].some(base => ownsFile(base, key))
    const shared = !owned && !fresh && options.dependencyDocuments && key.includes("/node_modules/") &&
      /\.d\.[cm]?ts$/.test(key) && !virtual.has(key) && typeof text === "string"
      ? options.dependencyDocuments.read(file, compilerOptions, languageVersion, text, host) : undefined
    const source = shared ?? getSource(file, languageVersion, onError, fresh)
    if (source) {
      // Implicit type packages belong to the input's project, as they do in
      // its stock TypeScript program. Source text and diagnostic offsets stay
      // unchanged; only the compiler's reference metadata gains the context.
      const context = owned && project(file)
      if (context?.root) {
        const configured = { ...compilerOptions, ...context.options, ...options.compilerOptions }
        if (!Object.hasOwn(context.options ?? {}, "types") &&
            !Object.hasOwn(options.compilerOptions ?? {}, "types")) delete configured.types
        const names = ts.getAutomaticTypeDirectiveNames(configured,
          { ...host, getCurrentDirectory: () => context.root })
        const written = new Set(source.typeReferenceDirectives.map(reference => reference.fileName))
        const implicit = names.filter(name => !written.has(name))
        if (implicit.length) source.typeReferenceDirectives = [...source.typeReferenceDirectives,
          ...implicit.map(fileName => {
            const reference = { fileName, pos: 0, end: 0 }
            // Project-selected types resolve beside the owning configuration;
            // an authored triple-slash reference still resolves beside its source.
            implicitTypeOrigins.set(reference, join(context.root, "__api_identity_types__.ts"))
            return reference
          })]
      }
      sourceCache.set(key, source)
    }
    return source
  }
  // Fuzz/case snapshots live outside their original package. Resolve their
  // external dependencies through the caller's pinned Effect install only
  // after ordinary package resolution has failed.
  const moduleRoots = options.moduleRoots ?? [process.env.EFFECT_NODE_MODULES, join(repo, "experiments/node_modules")].filter(Boolean)
  const frozenResolutions = new Map()
  for (const [base, hints] of [[before, options.beforeResolutions], [after, options.afterResolutions]]) {
    for (const [file, name, target] of hints ?? []) {
      const key = resolve(base, file) + "\0" + name
      const destination = resolve(base, target)
      if (frozenResolutions.has(key) && frozenResolutions.get(key) !== destination)
        throw new Error("Ambiguous frozen declaration resolution: " + file + " -> " + name)
      frozenResolutions.set(key, destination)
    }
  }
  const externalGroups = new Map()
  const resolveTypeReference = (reference, containingFile, redirected) => {
    const name = typeof reference === "string" ? reference : reference.fileName
    const mode = typeof reference === "string" ? undefined : reference.resolutionMode
    const resolutionOptions = { ...compilerOptions, ...project(containingFile).options, ...options.compilerOptions }
    const origin = typeof reference === "string" ? undefined : implicitTypeOrigins.get(reference)
    const result = ts.resolveTypeReferenceDirective(name, origin ?? project.physicalFile(containingFile),
      resolutionOptions, host, redirected, undefined, mode)
    const resolved = result.resolvedTypeReferenceDirective
    if (resolved?.packageId && ![before, after].some(base => ownsFile(base, resolved.resolvedFileName))) {
      const id = JSON.stringify(resolved.packageId)
      if (!externalGroups.has(id)) externalGroups.set(id, new Set())
      externalGroups.get(id).add(resolved.resolvedFileName)
    }
    return { ...result, resolvedTypeReferenceDirective: resolved && { ...resolved, packageId: undefined } }
  }
  host.resolveTypeReferenceDirectiveReferences = (references, file, redirected) =>
    references.map(reference => resolveTypeReference(reference, file, redirected))
  // Closure proofs must use the same project environment as the checker.
  host.identityResolveTypeReferenceDirective = (reference, file) =>
    resolveTypeReference(reference, file).resolvedTypeReferenceDirective
  host.resolveModuleNames = (names, containingFile, modes = []) => names.map((name, index) => {
    const mode = modes[index]
    const frozen = frozenResolutions.get(resolve(containingFile) + "\0" + name)
    if (frozen) return { resolvedFileName: frozen, extension: frozen.endsWith(".d.mts") ? ts.Extension.Dmts
      : frozen.endsWith(".d.cts") ? ts.Extension.Dcts : ts.Extension.Dts, isExternalLibraryImport: false }
    const resolutionOptions = { ...compilerOptions, ...project(containingFile).options, ...options.compilerOptions, allowArbitraryExtensions: true }
    let resolved = ts.resolveModuleName(name, project.physicalFile(containingFile), resolutionOptions, host, undefined, undefined, mode).resolvedModule
    if (!resolved && !name.startsWith(".") && !name.startsWith("/")) {
      for (const modules of moduleRoots) {
        resolved = ts.resolveModuleName(name, join(dirname(resolve(modules)), "__api_identity__.ts"), compilerOptions, host, undefined, undefined, mode).resolvedModule
        if (resolved) break
      }
    }
    // Do not let equal name/version hide a mutated installed snapshot. The
    // closure proof above restores shared identity for equivalent dependency
    // copies even when the published entry itself uses different syntax.
    if (resolved?.packageId && resolved.resolvedFileName.includes("/node_modules/") &&
        ![before, after].some(base => ownsFile(base, resolved.resolvedFileName))) {
      const id = JSON.stringify(resolved.packageId)
      if (!externalGroups.has(id)) externalGroups.set(id, new Set())
      externalGroups.get(id).add(resolved.resolvedFileName)
    }
    return resolved && { ...resolved, packageId: undefined }
  })
  // A name alone discards import attributes and import/require resolution mode.
  // Keep the usage's mode all the way through the original and final probes.
  host.resolveModuleNameLiterals = (literals, file, redirected, compiler, source) => {
    const resolverOptions = { ...compilerOptions, ...project(file).options, ...options.compilerOptions }
    return host.resolveModuleNames(literals.map(literal => literal.text), file,
      literals.map(literal => ts.getModeForUsageLocation(source, literal, resolverOptions)))
      .map(resolvedModule => ({ resolvedModule }))
  }
  const resolveNames = host.resolveModuleNames
  const moduleResolutions = new Map()
  host.resolveModuleNames = (names, file, modes = []) => names.map((name, index) => {
    const key = resolve(file) + "\0" + name + "\0" + (modes[index] ?? "")
    if (!moduleResolutions.has(key)) moduleResolutions.set(key, resolveNames([name], file, [modes[index]])[0])
    return moduleResolutions.get(key)
  })
  host.identityDiagnosticEnvironment = { snapshots: [before, after], resolutions: moduleResolutions }
  return { host, moduleResolutions, externalGroups }
}

// Checking every source with one TypeChecker retains every unrelated generic
// instantiation until the whole dependency closure is done. Keep the identical
// program roots/global environment, but diagnose bounded source groups with
// fresh checkers and return only plain records.
function collectInputDiagnostics(ts, roots, compilerOptions, host, files, options, progress, stage, suppliedProgram) {
  const size = options.diagnosticBatchSize ?? 8
  if (!Number.isSafeInteger(size) || size < 1)
    throw new Error("diagnosticBatchSize must be a positive safe integer")
  const cache = options.dependencyDiagnosticsCache
  if (cache !== undefined && !(cache instanceof Map))
    throw new Error("dependencyDiagnosticsCache must be a Map")
  const fileCache = options.identityReuse?.files
  let firstProgram, plan, saved, keys
  if (cache || fileCache) {
    firstProgram = suppliedProgram ?? ts.createProgram(roots, compilerOptions, host)
    const environment = host.identityDiagnosticEnvironment
    if (cache && environment) plan = dependencyDiagnosticsPlan(ts, firstProgram, compilerOptions,
      environment.snapshots, environment.resolutions, files)
    if (plan) saved = cache.get(plan.key)
    if (fileCache && environment) keys = fileDiagnosticKeys(ts, firstProgram, compilerOptions, environment.resolutions)
  }
  const unsaved = saved ? files.filter(file => !plan.files.has(file)) : files
  const reused = unsaved.filter(file => fileCache?.has(keys?.get(file)))
  const checked = unsaved.filter(file => !fileCache?.has(keys?.get(file)))
  const records = new Map([...(saved ?? []), ...reused.flatMap(file => fileCache.get(keys.get(file)))]
    .map(record => [JSON.stringify(record), { ...record }]))
  const capture = (diagnostic, target = records) => {
    const item = { diagnostic: "TS" + diagnostic.code + ": " + ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"),
      file: diagnostic.file?.fileName, start: diagnostic.start, length: diagnostic.length, code: diagnostic.code,
      line: diagnostic.file && diagnostic.start !== undefined
        ? diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start).line + 1 : 0 }
    target.set(JSON.stringify(item), item)
  }
  // A new program over the last one keeps its parsed structure; each still has
  // a fresh checker, which is what bounds a group's memory.
  let lastProgram
  const group = (offset, batch) => {
    progress(stage, { diagnosticOffset: offset, diagnosticCount: batch.length, totalDiagnosticFiles: files.length,
      reusedDiagnosticFiles: reused.length, reusedInputProgram: Boolean(firstProgram && firstProgram === suppliedProgram) })
    const program = firstProgram ?? ts.createProgram(roots, compilerOptions, host, lastProgram)
    firstProgram = undefined
    lastProgram = program
    if (offset === 0) {
      for (const diagnostic of [...program.getConfigFileParsingDiagnostics(),
        ...program.getOptionsDiagnostics(), ...program.getGlobalDiagnostics()]) capture(diagnostic)
    }
    for (const file of batch) {
      const source = program.getSourceFile(file)
      const own = new Map()
      for (const diagnostic of [...program.getSyntacticDiagnostics(source),
        ...program.getSemanticDiagnostics(source)]) capture(diagnostic, own)
      for (const [text, item] of own) records.set(text, item)
      if (fileCache && keys?.has(file)) fileCache.set(keys.get(file), [...own.values()].map(item => ({ ...item })))
    }
  }
  for (let offset = 0; offset < Math.max(1, checked.length); offset += size)
    group(offset, checked.slice(offset, offset + size))
  if (cache && !saved) saveDependencyDiagnostics(cache, plan, [...records.values()])
  return [...records.values()].sort((a, b) => (a.file ?? "").localeCompare(b.file ?? "") ||
    (a.start ?? -1) - (b.start ?? -1) || (a.length ?? 0) - (b.length ?? 0) ||
    a.code - b.code || a.diagnostic.localeCompare(b.diagnostic))
}

function prepareComparison(ts, before, after, options, progress, allEntrypoints) {
  before = resolve(before); after = resolve(after)
  const entryMap = (base, supplied) => Object.fromEntries(Object.entries(supplied ?? publishedEntrypoints(base, ts))
    .map(([key, path]) => [key, resolve(base, path)]))
  const left = entryMap(before, options.beforeEntrypoints)
  const right = entryMap(after, options.afterEntrypoints)
  const result = { identical: false, comparisonComplete: true, nameDifferences: [], typeDifferences: [], docDifferences: [], environmentDiagnostics: [] }
  const keys = [...new Set([...Object.keys(left), ...Object.keys(right)])].sort()
  const compilerOptions = comparisonOptions(ts, before, after, options)
  const virtual = new Map()
  const { host, moduleResolutions, externalGroups } = createIdentityHost(ts, compilerOptions, before, after, options, virtual)
  const nominalEntries = (allEntrypoints ?? [left, right]).map(entries => ({ ...entries }))
  for (const entries of [left, right, ...nominalEntries]) for (const [key, path] of Object.entries(entries)) {
    if (/\.vibex?$/.test(path) && host.fileExists(path.replace(/\.(vibex?)$/, ".d.$1.ts")))
      entries[key] = path.replace(/\.(vibex?)$/, ".d.$1.ts")
  }
  const absent = planAbsentDeclarations(before, after, options.absentDeclarations, path => host.fileExists(path))
  result.environmentDiagnostics.push(...absent.diagnostics)
  if (options.absentDeclarations) result.absentDeclarations = [...absent.declarations.values()]
  // An entry point absent on both sides has no program root. An equal absence
  // compares equal; a different one makes only that entry point unavailable.
  for (const entries of [left, right, ...nominalEntries]) for (const [key, path] of Object.entries(entries))
    if (absent.sources.has(path)) entries[key] = absent.sources.get(path)
  const absentEntries = new Set()
  for (const key of keys) {
    const record = left[key] && absent.paths.get(left[key])
    if (!record || record !== (right[key] && absent.paths.get(right[key]))) continue
    absentEntries.add(key)
    delete left[key]; delete right[key]
    if (!record.equal) result.environmentDiagnostics.push({ entrypoint: key, export: "*", declaration: record.declaration,
      blocking: true, scope: "export", diagnostic: "Published declaration " + record.reason })
  }
  // Output-layout constraints still apply with noEmit. Keep the synthetic
  // source inside the same effective root without relaxing input validation.
  const probeRoot = resolve(compilerOptions.rootDir ??
    (compilerOptions.composite && compilerOptions.configFilePath ? dirname(compilerOptions.configFilePath) : repo))
  let probe = join(probeRoot, ".api-identity-probe.mts")
  for (let index = 1; host.fileExists(probe); index++) probe = join(probeRoot, `.api-identity-probe-${index}.mts`)
  const roots = [...new Set([...Object.values(left), ...Object.values(right)])]
  progress("create-input-program")
  let program = ts.createProgram(roots, compilerOptions, host)
  if (options.includeComparedFiles) {
    const inputFiles = program.getSourceFiles().map(source => source.fileName)
    result.comparedFiles = Object.fromEntries(
      [["before", before], ["after", after]].map(([side, base]) => [side,
        inputFiles.filter(file => ownsFile(base, file)).sort()]))
  }
  const ambient = isolateAmbientSnapshots(ts, [{ base: before, entries: left }, { base: after, entries: right }], compilerOptions, host, program,
    (isolated, entries, files) => collectInputDiagnostics(ts, entries, compilerOptions, host, files, options, progress, "input-diagnostics", isolated))
  const originalDiagnostics = ambient.diagnostics
  // Input errors already make this entry group unavailable. Preserve their
  // native diagnostics before nominal alignment loads unrelated public roots.
  // Equal references into recorded absent declarations remain export-scoped.
  const originalAbsentReferences = attributeAbsentReferences(ts, program, program.getTypeChecker(),
    originalDiagnostics, before, after, absent,
    { ...compilerOptions, ...options.compilerOptions, allowArbitraryExtensions: true }, host)
  const originalInputRecords = originalDiagnostics.map(({ start, length, code, ...d }) => {
    const absentDeclaration = originalAbsentReferences.attributed.get(d.file + "\0" + start + "\0" + code)?.declaration
    return absentDeclaration ? { ...d, blocking: false, absentDeclaration } : { ...d, blocking: !d.file ||
      [before, after].some(base => ownsFile(base, d.file)) }
  })
  const inputGroupBlocked = originalInputRecords.some(d => d.blocking) || originalAbsentReferences.mismatches.length > 0
  if (inputGroupBlocked) progress("input-group-blocked", { inputDiagnostics: originalInputRecords.length,
    blockingDiagnostics: originalInputRecords.filter(d => d.blocking).length,
    absentReferenceMismatches: originalAbsentReferences.mismatches.length })
  for (const [path, text] of ambient.virtual) virtual.set(path, text)
  if (ambient.virtual.size) {
    moduleResolutions.clear()
    program = ts.createProgram(roots, compilerOptions, host)
  }


  // A shared program merges ambient globals and module augmentations. Prove
  // these shared contributions equivalent using separate dependency closures.
  // Changed contributions cannot be compared soundly by the combined probe.
  const contributesAmbient = source => {
    if (ts.isJsonSourceFile(source)) return false
    const handled = ambient.surfaces.has(source.fileName)
    let contributes = !ts.isExternalModule(source) && !handled
    const visit = node => {
      if (ts.isModuleDeclaration(node) && (((node.flags & ts.NodeFlags.GlobalAugmentation) && !handled) ||
          ts.isStringLiteral(node.name) && (ts.isExternalModule(source) || !handled))) contributes = true
      ts.forEachChild(node, visit)
    }
    visit(source)
    return contributes
  }
  // Library membership belongs to the program. TypeScript 6 no longer sets
  // hasNoDefaultLib on the source files for the standard libraries.
  if (program.getSourceFiles().some(source => !program.isSourceFileDefaultLibrary(source) && contributesAmbient(source))) {
    const ambientDocumentation = new Map(), documentationInputs = new Map(), documentationTexts = new Map()
    const describeAmbientDocumentation = (source, docChecker) => {
      const comments = new Map()
      const inspect = (node, path) => {
        const name = node.name && (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name) || ts.isNumericLiteral(node.name)) ? node.name.text : ""
        const key = path + "/" + ts.SyntaxKind[node.kind] + ":" + name
        const symbol = node.name && docChecker.getSymbolAtLocation(node.name)
        if (symbol) {
          const text = docs(ts, docChecker, symbol)
          if (text) comments.set(key, { symbol, checker: docChecker, text })
        }
        ts.forEachChild(node, child => inspect(child, key))
      }
      inspect(source, "")
      return comments
    }
    // Use the export documentation rule for closure members too. Its one-way
    // generated contract allowance must not erase an authored throw contract.
    const documentationFor = file => {
      if (ambientDocumentation.has(file)) return ambientDocumentation.get(file)
      const input = documentationInputs.get(file)
      if (!input) return undefined
      const value = describeAmbientDocumentation(input.source, input.program.getTypeChecker())
      ambientDocumentation.set(file, value)
      return value
    }
    const documentation = (beforeFile, afterFile) => {
      // Equal bytes carry equal comments. Symbol tags read every merged
      // declaration, so a duplicate copy would double them; the other files
      // of a merged symbol are proved as their own pairs.
      const text = documentationTexts.get(beforeFile)
      if (text !== undefined && text === documentationTexts.get(afterFile)) return true
      const before = documentationFor(beforeFile), after = documentationFor(afterFile)
      if (!before || !after) return false
      return [...new Set([...before.keys(), ...after.keys()])].every(key => {
        const a = before.get(key), b = after.get(key)
        return b && sameExportDocs(ts, b.checker, b.symbol, a?.text ?? "", b.text, a?.symbol)
      })
    }
    // Extract the ambient symbol keys (global:<name> / module:<specifier>) a file
    // contributes. Any unrecognized statement produces "*" so order checking fails closed.
    const ambientSymbolsOf = source => {
      const symbols = new Set()
      const addDecl = node => {
        if (ts.isInterfaceDeclaration(node) || ts.isClassDeclaration(node) || ts.isFunctionDeclaration(node) ||
          ts.isTypeAliasDeclaration(node) || ts.isEnumDeclaration(node)) {
          if (node.name && ts.isIdentifier(node.name)) symbols.add("global:" + node.name.text)
          else symbols.add("*")
        } else if (ts.isVariableStatement(node)) {
          for (const decl of node.declarationList.declarations) {
            if (ts.isIdentifier(decl.name)) symbols.add("global:" + decl.name.text)
            else symbols.add("*")
          }
        } else if (ts.isModuleDeclaration(node)) {
          if (ts.isStringLiteral(node.name)) symbols.add("module:" + node.name.text)
          else if (node.flags & ts.NodeFlags.GlobalAugmentation) {
            if (node.body && ts.isModuleBlock(node.body)) for (const inner of node.body.statements) addDecl(inner)
            else symbols.add("*")
          } else if (ts.isIdentifier(node.name)) symbols.add("global:" + node.name.text)
          else symbols.add("*")
        } else if (!ts.isEmptyStatement(node) && !ts.isImportDeclaration(node) && !ts.isExportDeclaration(node)) {
          symbols.add("*")
        }
      }
      if (!ts.isExternalModule(source)) {
        for (const statement of source.statements) addDecl(statement)
      } else {
        for (const statement of source.statements) {
          if (ts.isModuleDeclaration(statement) &&
            ((statement.flags & ts.NodeFlags.GlobalAugmentation) || ts.isStringLiteral(statement.name))) {
            addDecl(statement)
          }
        }
      }
      return symbols
    }
    const ambient = (roots, base) => {
      const sortedRoots = Object.keys(roots).sort().map(key => roots[key])
      const isolated = ts.createProgram(sortedRoots, compilerOptions, host)
      const sources = new Map(), texts = new Map(), order = [], copies = [], symbols = new Map()
      const docChecker = options.lazyAmbientDocumentation ? undefined : isolated.getTypeChecker()
      for (const source of isolated.getSourceFiles()) {
        if (isolated.isSourceFileDefaultLibrary(source)) continue
        documentationTexts.set(source.fileName, source.text)
        if (options.lazyAmbientDocumentation) documentationInputs.set(source.fileName, { source, program: isolated })
        else ambientDocumentation.set(source.fileName, describeAmbientDocumentation(source, docChecker))
        if (!contributesAmbient(source)) continue
        const file = resolve(source.fileName)
        let key
        const marker = "/node_modules/", at = file.lastIndexOf(marker)
        if (ownsFile(base, file)) key = "owned:" + relative(base, file)
        else if (at >= 0) {
          const tail = file.slice(at + marker.length).split("/")
          const count = tail[0].startsWith("@") ? 2 : 1
          const root = file.slice(0, at + marker.length) + tail.slice(0, count).join("/")
          let manifest = {}
          try { manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) } catch {}
          key = "package:" + JSON.stringify([manifest.name ?? tail.slice(0, count).join("/"), manifest.version, relative(root, file), ...peerInstallation(root, manifest)])
        } else {
          const workspace = workspaceOrigin(file)
          key = workspace ? "workspace:" + JSON.stringify(workspace) : "shared:" + file
        }
        order.push(key)
        const contributed = ambientSymbolsOf(source)
        if (!symbols.has(key)) symbols.set(key, contributed)
        else for (const sym of contributed) symbols.get(key).add(sym)
        // Two installed copies of one package are one origin only when their
        // bytes match here and their closures match in the proof below.
        if (!sources.has(key)) { sources.set(key, file); texts.set(key, source.text) }
        else if (texts.get(key) === source.text) copies.push([sources.get(key), file])
        else result.environmentDiagnostics.push({ blocking: true, file, diagnostic: "Ambiguous ambient declaration origin: " + key })
      }
      return { sources, order, copies, symbols }
    }
    const { sources: ambientLeft, order: leftOrder, copies: leftCopies, symbols: leftSymbols } = ambient(left, before)
    const { sources: ambientRight, order: rightOrder, copies: rightCopies, symbols: rightSymbols } = ambient(right, after)
    // Global overload precedence follows source-file binding order for files
    // contributing to the same ambient symbol (#390). Reordering strictly
    // disjoint ambient contributors is commutative in TypeScript's binder,
    // while any shared symbol (or unrecognized construct "*") still requires
    // identical first-load and last-load origin order on both sides.
    const loadOrders = order => [[...new Set(order)], [...new Set([...order].reverse())].reverse()]
    const leftOrders = loadOrders(leftOrder), rightOrders = loadOrders(rightOrder)
    const orderDifference = [0, 1].find(end => JSON.stringify(leftOrders[end]) !== JSON.stringify(rightOrders[end]))
    if (orderDifference !== undefined) {
      const allSymbols = new Set([
        ...[...leftSymbols.values()].flatMap(set => [...set]),
        ...[...rightSymbols.values()].flatMap(set => [...set])
      ])
      let conflictingSymbol = allSymbols.has("*") ? "*" : null
      if (!conflictingSymbol) {
        for (const sym of [...allSymbols].sort()) {
          const lSub = leftOrder.filter(key => leftSymbols.get(key)?.has(sym))
          const rSub = rightOrder.filter(key => rightSymbols.get(key)?.has(sym))
          const lOrders = loadOrders(lSub), rOrders = loadOrders(rSub)
          if ([0, 1].some(end => JSON.stringify(lOrders[end]) !== JSON.stringify(rOrders[end]))) {
            conflictingSymbol = sym
            break
          }
        }
      }
      if (conflictingSymbol) {
        const beforeOrder = leftOrders[orderDifference], afterOrder = rightOrders[orderDifference]
        let firstDifference = 0
        while (firstDifference < Math.min(beforeOrder.length, afterOrder.length) &&
          beforeOrder[firstDifference] === afterOrder[firstDifference]) firstDifference++
        result.environmentDiagnostics.push({ blocking: true,
          diagnostic: "Ambient declaration load order differs; shared-program comparison is unavailable",
          beforeSources: beforeOrder.length, afterSources: afterOrder.length, firstDifference,
          ...(conflictingSymbol !== "*" ? { conflictingSymbol } : {}) })
        result.comparisonComplete = false
        return result
      }
    }
    const ambientProof = equivalentModules(ts, program, host, Object.fromEntries(ambientLeft), Object.fromEntries(ambientRight), externalGroups, documentation)
    for (const key of new Set([...ambientLeft.keys(), ...ambientRight.keys()])) {
      const a = ambientLeft.get(key), b = ambientRight.get(key)
      if (a && b && (a === b || ambientProof.get(b) === a)) continue
      // A snapshot's own exports are compared as entries; a workspace module
      // is its own package's comparison. Only the environment is left here.
      if (a && b && /^(?:workspace|owned):/.test(key) && JSON.stringify(ambientContribution(ts, program.getSourceFile(a), program.getTypeChecker())) ===
        JSON.stringify(ambientContribution(ts, program.getSourceFile(b), program.getTypeChecker()))) continue
      result.environmentDiagnostics.push({ blocking: true, file: b ?? a, diagnostic: "Ambient declaration closures differ; shared-program comparison is unavailable: " + key })
    }
    const copies = [...leftCopies, ...rightCopies]
    const copyProof = equivalentModules(ts, program, host, Object.fromEntries(copies.map(([first], index) => [index, first])),
      Object.fromEntries(copies.map(([, copy], index) => [index, copy])), externalGroups, documentation)
    for (const [first, copy] of copies) {
      if (copyProof.get(copy) !== first) result.environmentDiagnostics.push({ blocking: true, file: copy,
        diagnostic: "Ambiguous ambient declaration origin: closure of " + copy + " differs from " + first })
    }
    // Export-scoped records leave the shared program comparable.
    if (result.environmentDiagnostics.some(d => d.blocking && d.scope !== "export")) {
      result.comparisonComplete = false
      return result
    }
  }
  // Type alignment may forward a binding to the other snapshot's type.
  // Its comments must still come from each authored input, before rewriting.
  const documentationProgram = program
  const documentationChecker = documentationProgram.getTypeChecker()
  progress("module-equivalence")
  const equivalents = equivalentModules(ts, program, host, left, right, externalGroups)
  progress("module-equivalence-complete", { provedModules: equivalents.size, ...equivalents.normalization })
  for (const [from, to] of ambient.equivalentFiles) equivalents.set(from, to)
  // A dependency can refer directly to a generated private declaration. Its
  // public forwarding entry may belong to another probe batch, but still
  // establishes the identity shared by both snapshots. Load that export graph
  // only for nominal alignment; input diagnostics and probes keep their bounds.
  // Finish the current group's export diagnostics even when it is invalid,
  // while leaving unrelated nominal roots unloaded.
  const nominalRoots = inputGroupBlocked ? roots :
    [...new Set([...roots, ...nominalEntries.flatMap(entries => Object.values(entries))])]
  // The public graph is the same for every group that is not blocked, so its
  // alignment is too, given the same declarations in place.
  const nominalKey = options.identityReuse && JSON.stringify([[...nominalRoots].sort(), nominalEntries, [...virtual], [...ambient.names]])
  const nominalSaved = nominalKey && options.identityReuse.nominal.get(nominalKey)
  progress("nominal-identity", { publicEntries: nominalRoots.length, batchEntries: roots.length, reusedAlignment: Boolean(nominalSaved) })
  const nominalProgram = nominalSaved ? undefined : nominalRoots.every(file => program.getSourceFile(file))
    ? program : ts.createProgram(nominalRoots, compilerOptions, host, program)
  const nominal = nominalSaved ?? alignNominalIdentity(ts, nominalProgram, before, after, join(repo, ".api-identity-brands.d.cts"), nominalEntries, ambient.names,
    typeAliasIdentity(ts, nominalProgram.getTypeChecker(), equivalents))
  if (nominalKey) options.identityReuse.nominal.set(nominalKey, nominal)
  if (nominal.size > 1) {
    for (const [path, text] of nominal) {
      virtual.set(path, text)
    }
    moduleResolutions.clear()
    program = ts.createProgram(roots, compilerOptions, host)
  }
  progress("normalized-input-diagnostics")
  const inputDiagnostics = collectInputDiagnostics(ts, roots, compilerOptions, host,
    program.getSourceFiles().map(source => source.fileName), options, progress, "normalized-input-diagnostics", program)
  const checker = program.getTypeChecker()
  const absentReferences = attributeAbsentReferences(ts, program, checker, inputDiagnostics,
    before, after, absent, { ...compilerOptions, ...options.compilerOptions, allowArbitraryExtensions: true }, host)
  result.environmentDiagnostics.push(...absentReferences.mismatches)
  const absentScope = absentReferences.attributed.size > 0
  // The absent declaration an export's declarations reach: an import binding
  // that resolves to nothing, an unresolved qualified name, or an import type
  // of an absent module, followed through owned local declarations.
  const own = node => [before, after].some(base => ownsFile(base, node.getSourceFile().fileName))
  const absentOf = node => {
    for (let n = node; n && !ts.isSourceFile(n); n = n.parent) {
      if ((ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) && n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier))
        return absentReferences.resolveAbsent(n.moduleSpecifier, n.getSourceFile().fileName)
      if (ts.isImportEqualsDeclaration(n) && ts.isExternalModuleReference(n.moduleReference) && ts.isStringLiteral(n.moduleReference.expression))
        return absentReferences.resolveAbsent(n.moduleReference.expression, n.getSourceFile().fileName)
    }
    return undefined
  }
  const unresolved = { declaration: "an unresolved import", reason: "its target declaration is absent" }
  // A reached declaration is cached at once; a symbol whose whole closure
  // reaches none is negative, and so is every symbol inside that closure.
  const reachCache = new Map()
  function reachesAbsent(symbol) {
    if (reachCache.has(symbol)) return reachCache.get(symbol)
    const visited = new Set()
    const found = walkAbsent(symbol, visited)
    if (!found) for (const item of visited) reachCache.set(item, undefined)
    return found
  }
  function walkAbsent(symbol, visited) {
    if (!symbol || visited.has(symbol)) return undefined
    if (reachCache.has(symbol)) return reachCache.get(symbol)
    visited.add(symbol)
    let found
    const pending = [...(symbol.declarations ?? [])].filter(own)
    while (pending.length && !found) {
      const node = pending.pop()
      if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
        found = absentReferences.resolveAbsent(node.argument.literal, node.getSourceFile().fileName)
        if (found) break
      }
      if (ts.isIdentifier(node) && node.parent) {
        const target = checker.getSymbolAtLocation(node)
        const entity = ts.isQualifiedName(node.parent) || ts.isTypeReferenceNode(node.parent) || ts.isTypeQueryNode(node.parent) ||
          ts.isExpressionWithTypeArguments(node.parent) || ts.isPropertyAccessExpression(node.parent)
        if (!target && entity) { found = unresolved; break }
        if (target && target !== symbol) {
          if (target.flags & ts.SymbolFlags.Alias) {
            const aliased = checker.getAliasedSymbol(target)
            if (!aliased?.declarations?.length) {
              found = target.declarations?.map(absentOf).find(Boolean) ?? unresolved
              break
            }
            found = walkAbsent(aliased, visited)
          } else if (target.declarations?.some(own) && !(target.flags & ts.SymbolFlags.TypeParameter)) found = walkAbsent(target, visited)
          if (found) break
        }
      }
      ts.forEachChild(node, child => { pending.push(child) })
    }
    if (found) reachCache.set(symbol, found)
    return found
  }
  // Error-any can make a strict identity probe pass vacuously, so every
  // compared export is inspected, whatever the rest of the program reports.
  // A declaration outside both snapshots is one physical file on both sides:
  // the walk stops there and records it, and an error inside cannot tell the
  // sides apart as long as both reach the same declarations in the same order.
  const invalidExports = []
  const errorCache = new Map(), boundedErrorCache = new Map()
  let errorWalkTypes = 0, errorWalkCacheHits = 0, closedErrorTypes = 0
  const sharedFile = file => !virtual.has(file) && ![before, after].some(base => ownsFile(base, file))
  const sharedSymbol = symbol => symbol?.declarations?.length > 0 &&
    symbol.declarations.every(d => sharedFile(d.getSourceFile().fileName))
  // An instantiation carries a side's arguments. One whose generic and arguments
  // are all shared is the same type on both sides, whatever errors it holds.
  const sharedDeclaration = type => {
    if (!(type.flags & ts.TypeFlags.StructuredOrInstantiable))
      return !(type.flags & ts.TypeFlags.Any && ["error", "unresolved"].includes(type.intrinsicName))
    if (type.aliasSymbol) return sharedSymbol(type.aliasSymbol) && (type.aliasTypeArguments ?? []).every(sharedDeclaration)
    return Boolean(type.flags & ts.TypeFlags.Object) && !(type.objectFlags & ts.ObjectFlags.Instantiated) && sharedSymbol(type.symbol) &&
      (!(type.objectFlags & ts.ObjectFlags.Reference) || checker.getTypeArguments(type).every(sharedDeclaration))
  }
  // A union lists its members by type id, and each side creates its own
  // types: `Crypto | RelayDb` with a side's RelayDb can list them in another
  // order on the other side, which would make equal frontiers differ. Walk
  // shared members by id, the same on both sides, then a side's by their text.
  const sidelessOrder = types => types.map((type, index) => ({ type, index,
    key: sharedDeclaration(type) ? "0" + String(type.id).padStart(16, "0")
      : "1" + checker.typeToString(type, undefined, ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseFullyQualifiedType) }))
    .sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : a.index - b.index).map(entry => entry.type)
  function walkErrors(root, bounded) {
    const cache = bounded ? boundedErrorCache : errorCache
    if (cache.has(root)) { errorWalkCacheHits++; return cache.get(root) }
    const pending = [root], seen = new Set(), expanded = new Set(), frontier = []
    let closed = true
    while (pending.length) {
      const type = pending.pop()
    if (!type) continue
    if (bounded && type.flags & ts.TypeFlags.StructuredOrInstantiable && sharedDeclaration(type)) { frontier.push(type); continue }
    if (seen.has(type)) continue
    seen.add(type)
    if (cache.get(type)?.closed) { errorWalkCacheHits++; continue }
    errorWalkTypes++
    // Instantiations share shape expansion within a walk. Such a walk cannot
    // prove every intermediate instantiation independently error-free.
    if (type.target && type.target !== type) closed = false
    const identity = type.target ?? type
    if (type.flags & ts.TypeFlags.Any && ["error", "unresolved"].includes(type.intrinsicName)) {
      const walk = { error: true, frontier }
      cache.set(root, walk)
      return walk
    }
    const nested = [...(type.flags & ts.TypeFlags.Union ? sidelessOrder(type.types) : type.types ?? []), ...(type.aliasTypeArguments ?? [])]
    if (type.flags & ts.TypeFlags.TypeParameter) nested.push(checker.getBaseConstraintOfType(type), type.getDefault?.())
    if (type.flags & ts.TypeFlags.Conditional) nested.push(type.checkType, type.extendsType, type.resolvedTrueType, type.resolvedFalseType)
    if (type.flags & ts.TypeFlags.IndexedAccess) nested.push(type.objectType, type.indexType)
    if (type.flags & ts.TypeFlags.Object) {
      if (type.objectFlags & ts.ObjectFlags.Reference) nested.push(...checker.getTypeArguments(type))
      // Arguments are checked for every instantiation; expand a generic shape
      // once to bound recursive Box<T[]> without hiding Box<Box<Missing>>.
      if (!expanded.has(identity)) {
      expanded.add(identity)
      // Default-library methods are not declarations from the compared surface.
      for (const prop of checker.getPropertiesOfType(type)) {
        const d = prop.valueDeclaration ?? prop.declarations?.[0]
        if (d && !program.isSourceFileDefaultLibrary(d.getSourceFile())) nested.push(checker.getTypeOfSymbolAtLocation(prop, d))
      }
      for (const sig of [...type.getCallSignatures(), ...type.getConstructSignatures()]) {
        const declaration = sig.getDeclaration()
        if (declaration && program.isSourceFileDefaultLibrary(declaration.getSourceFile())) continue
        nested.push(checker.getReturnTypeOfSignature(sig), ...(sig.typeParameters ?? []))
        for (const prop of sig.parameters) {
          const d = prop.valueDeclaration ?? prop.declarations?.[0]
          if (d) nested.push(checker.getTypeOfSymbolAtLocation(prop, d))
        }
      }
      for (const index of checker.getIndexInfosOfType(type)) nested.push(index.type, index.keyType)
      }
    }
      for (let i = nested.length - 1; i >= 0; i--) pending.push(nested[i])
    }
    const walk = { error: false, frontier }
    // Only a complete, error-free closure without shared frontiers or generic
    // instantiations proves all visited nodes negative. Cycles are complete
    // once their entire reachable graph has been inspected. Never memoize a
    // partial walk or reuse a frontier whose order belongs to another root.
    if (closed && frontier.length === 0) {
      walk.closed = true
      for (const type of seen) {
        if (!cache.get(type)?.closed) closedErrorTypes++
        cache.set(type, walk)
      }
    }
    cache.set(root, walk)
    return walk
  }
  function erroneous(leftRoots, rightRoots) {
    const sides = [leftRoots, rightRoots].map(roots => roots.map(root => walkErrors(root, true)))
    if (sides.flat().some(walk => walk.error)) return true
    const [left, right] = sides.map(walks => walks.flatMap(walk => walk.frontier))
    let same = 0
    while (same < left.length && left[same] === right[same]) same++
    // From the first difference on, an error in a shared declaration can hide it.
    return [...left.slice(same), ...right.slice(same)].some(type => walkErrors(type, false).error)
  }
  const exportTypes = symbol => {
    const d = symbol.valueDeclaration ?? symbol.declarations?.[0]
    return [...(symbol.declarations ?? []).flatMap(decl => (decl.typeParameters ?? []).flatMap(parameter =>
      [parameter.constraint, parameter.default].filter(Boolean).map(type => checker.getTypeAtLocation(type)))),
      ...(symbol.flags & ts.SymbolFlags.Type ? [checker.getDeclaredTypeOfSymbol(symbol)] : []),
      ...(d && symbol.flags & ts.SymbolFlags.Value ? [checker.getTypeOfSymbolAtLocation(symbol, d)] : [])]
  }
  let recursiveNamespaceViews = 0
  const checks = []
  const imports = []
  const bridges = new Map()
  const genericBridges = new Map()
  let counter = 0, sharedExportProofs = 0, declarationExportProofs = 0
  const exportReference = (path, name) => {
    // TypeScript accepts keyword export aliases, but a type query through
    // import("...").await reports TS1262 in the generated module. A quoted
    // imported name has the same symbol and gives every keyword a legal local.
    if (ts.isIdentifierText(name, ts.ScriptTarget.Latest) && ts.stringToToken(name) === undefined)
      return `import(${JSON.stringify(slash(path))}).${name}`
    const alias = "__api_export_" + counter++
    imports.push(`import type { ${JSON.stringify(name)} as ${alias} } from ${JSON.stringify(slash(path))};`)
    return alias
  }
  const printer = ts.createPrinter()
  const sourceExports = (file, entry, side, input = program) => {
    const checker = input.getTypeChecker()
    const sf = input.getSourceFile(file)
    if (!sf) {
      result.environmentDiagnostics.push({ entrypoint: entry, side, file, blocking: true, diagnostic: "Published declaration not found: " + file })
      return new Map()
    }
    // JSON is bound as an export-equals module even though its syntax is not
    // recognized by getSymbolAtLocation(SourceFile).
    const sym = checker.getSymbolAtLocation(sf) ?? (ts.isJsonSourceFile(sf) ? sf.symbol : undefined)
    if (!sym && !ambient.surfaces.has(file)) {
      result.environmentDiagnostics.push({ entrypoint: entry, file, blocking: true, diagnostic: "Published declaration is not an external module: " + file })
      return new Map()
    }
    // export = is not included in getExportsOfModule.
    const exp = sym?.exports?.get("export=")
    const exports = new Map(exp ? [["export=", exp]] : sym ? checker.getExportsOfModule(sym).map(s => [s.name, s]) : [])
    exports.runtime = sym ? runtimeExports(sym) : new Set()
    exports.refs = new Map()
    const entries = side === "before" ? left : right
    const base = side === "before" ? before : after
    const items = [...(ambient.surfaces.get(file) ?? [])]
    if (entry === Object.keys(entries).sort()[0]) {
      for (const [source, contributions] of ambient.surfaces) {
        if (ambient.sourceFiles.get(base)?.has(source) && !Object.values(entries).includes(source)) items.push(...contributions)
      }
    }
    for (const item of items) {
      const symbol = item.kind === "module"
        ? checker.getAmbientModules().find(symbol => symbol.name === JSON.stringify(item.renamed))
        : checker.resolveName(item.renamed, sf, ts.SymbolFlags.Value | ts.SymbolFlags.Type | ts.SymbolFlags.Namespace, false)
      if (!symbol) {
        result.environmentDiagnostics.push({ entrypoint: entry, export: item.key, blocking: true, diagnostic: "Ambient declaration could not be resolved: " + item.renamed })
        continue
      }
      exports.set(item.key, symbol)
      exports.refs.set(item.key, item.kind === "module" ? `import(${JSON.stringify(item.renamed)})` : item.renamed)
      if (symbol.flags & ts.SymbolFlags.Value) exports.runtime.add(item.key)
    }
    if (exp) exports.runtime.add("export=")
    return exports
  }
  function runtimeExports(module, trail = new Set()) {
    if (trail.has(module)) return new Set()
    trail = new Set([...trail, module])
    const source = module.declarations?.find(ts.isSourceFile)
    const runtime = new Set()
    const unalias = s => s?.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(s) : s
    for (const symbol of checker.getExportsOfModule(module)) {
      if (!(symbol.flags & ts.SymbolFlags.Alias) && symbol.flags & ts.SymbolFlags.Value &&
          symbol.declarations?.some(d => d.getSourceFile() === source)) runtime.add(symbol.name)
    }
    for (const statement of source?.statements ?? []) {
      if (ts.isExportAssignment(statement) && !statement.isExportEquals) runtime.add("default")
      if (!ts.isExportDeclaration(statement) || statement.isTypeOnly) continue
      const clause = statement.exportClause
      const target = statement.moduleSpecifier && checker.getSymbolAtLocation(statement.moduleSpecifier)
      const available = target ? runtimeExports(target, trail) : undefined
      if (!clause) {
        for (const name of available ?? []) if (name !== "default") runtime.add(name)
      } else if (ts.isNamespaceExport(clause)) runtime.add(clause.name.text)
      else for (const specifier of clause.elements) {
        if (specifier.isTypeOnly) continue
        const name = (specifier.propertyName ?? specifier.name).text
        if (available ? available.has(name) : (() => {
          const local = checker.getExportSpecifierLocalTargetSymbol(specifier)
          return local && !checker.getTypeOnlyAliasDeclaration?.(local) && unalias(local).flags & ts.SymbolFlags.Value
        })()) runtime.add(specifier.name.text)
      }
    }
    return runtime
  }
  // Alignment adds these names to the virtual program, not to the package.
  const authored = name => !nominal.inferHelpers.has(name)
  const syntaxDifferences = []
  function recordCheck(entrypoint, name, a, b, aspect) {
    checks.push({ entrypoint, export: name, aspect, a, b })
  }
  function checkDeclarationSyntax(symbolA, symbolB, entrypoint, name) {
    const dchecker = documentationChecker
    const isOwnFile = file => Boolean(file) && [before, after].some(base => ownsFile(base, file))
    const isOwnDecl = decl => Boolean(decl) && isOwnFile(decl.getSourceFile?.().fileName)
    const isOwnSymbol = sym => Boolean(sym?.declarations?.some(isOwnDecl))
    const hasMod = (node, kind) => Boolean(node?.modifiers?.some(m => m.kind === kind))
    const recordDiff = (aspect, detail) => {
      syntaxDifferences.push({
        entrypoint,
        export: name,
        aspect,
        mutuallyAssignable: false,
        diagnostic: detail,
      })
    }
    const typeParamSummary = decls => {
      const relevant = (decls ?? []).filter(d => d.typeParameters?.length)
      if (!relevant.length) return ""
      const count = Math.max(...relevant.map(d => d.typeParameters.length))
      const parts = []
      for (let i = 0; i < count; i++) {
        const mods = []
        if (relevant.some(d => hasMod(d.typeParameters[i], ts.SyntaxKind.ConstKeyword))) mods.push("const")
        if (relevant.some(d => hasMod(d.typeParameters[i], ts.SyntaxKind.InKeyword))) mods.push("in")
        if (relevant.some(d => hasMod(d.typeParameters[i], ts.SyntaxKind.OutKeyword))) mods.push("out")
        parts.push(mods.join(" "))
      }
      return parts.join(",")
    }
    const constructorVisibility = decls => {
      const classes = (decls ?? []).filter(d => ts.isClassDeclaration(d) || ts.isClassExpression(d))
      if (!classes.length) return undefined
      for (const cls of classes) {
        for (const member of cls.members) {
          if (ts.isConstructorDeclaration(member) && hasMod(member, ts.SyntaxKind.PrivateKeyword)) return "private"
        }
      }
      for (const cls of classes) {
        for (const member of cls.members) {
          if (ts.isConstructorDeclaration(member) && hasMod(member, ts.SyntaxKind.ProtectedKeyword)) return "protected"
        }
      }
      return "public"
    }
    const hasThisParameter = decl => {
      const first = decl?.parameters?.[0]
      return Boolean(first && ts.isIdentifier(first.name) && first.name.text === "this")
    }
    const memberForm = sym => {
      const decls = sym?.declarations ?? []
      if (decls.some(d => ts.isMethodSignature(d) || ts.isMethodDeclaration(d))) return "method"
      if (decls.some(d => ts.isPropertySignature(d) || ts.isPropertyDeclaration(d))) return "property"
      return undefined
    }
    const compareSymbolDecls = (sa, sb, aspect, label) => {
      if (!isOwnSymbol(sa) && !isOwnSymbol(sb)) return
      const tpA = typeParamSummary(sa.declarations), tpB = typeParamSummary(sb.declarations)
      if (tpA !== tpB) recordDiff(aspect, `Type parameter modifiers on ${label} differ (${tpA || "none"} vs ${tpB || "none"}).`)
      const ctorA = constructorVisibility(sa.declarations), ctorB = constructorVisibility(sb.declarations)
      if (ctorA && ctorB && ctorA !== ctorB)
        recordDiff("value", `Constructor visibility on ${label} differs (${ctorA} vs ${ctorB}).`)
    }
    const seenPairs = new Map()
    const markSeen = (ta, tb) => {
      const ka = ta?.target ?? ta, kb = tb?.target ?? tb
      if (!ka || !kb) return true
      let inner = seenPairs.get(ka)
      if (inner?.has(kb)) return true
      if (!inner) { inner = new Set(); seenPairs.set(ka, inner) }
      inner.add(kb)
      return false
    }
    const walkTypes = (ta, tb, aspect, path) => {
      if (!ta || !tb || markSeen(ta, tb)) return
      const sa = ta.symbol, sb = tb.symbol
      if (sa && sb && (isOwnSymbol(sa) || isOwnSymbol(sb))) {
        const tpA = typeParamSummary(sa.declarations), tpB = typeParamSummary(sb.declarations)
        if (tpA !== tpB) recordDiff(aspect, `Type parameter modifiers on ${path} differ (${tpA || "none"} vs ${tpB || "none"}).`)
        const ctorA = constructorVisibility(sa.declarations), ctorB = constructorVisibility(sb.declarations)
        if (ctorA && ctorB && ctorA !== ctorB)
          recordDiff("value", `Constructor visibility on ${path} differs (${ctorA} vs ${ctorB}).`)
      }
      for (const [kind, sigsA, sigsB] of [
        ["call", ta.getCallSignatures(), tb.getCallSignatures()],
        ["construct", ta.getConstructSignatures(), tb.getConstructSignatures()],
      ]) {
        if (sigsA.length !== sigsB.length) continue
        for (let i = 0; i < sigsA.length; i++) {
          const da = sigsA[i].getDeclaration(), db = sigsB[i].getDeclaration()
          if (!da || !db || (!isOwnDecl(da) && !isOwnDecl(db))) continue
          const sigLabel = sigsA.length > 1 ? `${path}#${kind}${i}` : `${path}()`
          const tpA = typeParamSummary([da]), tpB = typeParamSummary([db])
          if (tpA !== tpB) recordDiff(aspect, `Type parameter modifiers on ${sigLabel} differ (${tpA || "none"} vs ${tpB || "none"}).`)
          if (kind === "call" && hasThisParameter(da) !== hasThisParameter(db)) {
            recordDiff(aspect, `Explicit this parameter on ${sigLabel} differs (${hasThisParameter(da) ? "present" : "absent"} vs ${hasThisParameter(db) ? "present" : "absent"}).`)
          }
          const paramsA = sigsA[i].getParameters(), paramsB = sigsB[i].getParameters()
          if (paramsA.length === paramsB.length) {
            for (let p = 0; p < paramsA.length; p++) {
              const ha = paramsA[p].valueDeclaration ?? paramsA[p].declarations?.[0] ?? da
              const hb = paramsB[p].valueDeclaration ?? paramsB[p].declarations?.[0] ?? db
              walkTypes(dchecker.getTypeOfSymbolAtLocation(paramsA[p], ha), dchecker.getTypeOfSymbolAtLocation(paramsB[p], hb), aspect, `${sigLabel}.param${p}`)
            }
          }
          walkTypes(dchecker.getReturnTypeOfSignature(sigsA[i]), dchecker.getReturnTypeOfSignature(sigsB[i]), aspect, `${sigLabel}.return`)
        }
      }
      const propsA = new Map(dchecker.getPropertiesOfType(ta).map(p => [p.name, p]))
      const propsB = new Map(dchecker.getPropertiesOfType(tb).map(p => [p.name, p]))
      for (const [propName, pa] of propsA) {
        if (!authored(propName) || propName === "prototype") continue
        const pb = propsB.get(propName)
        if (!pb || (!isOwnSymbol(pa) && !isOwnSymbol(pb))) continue
        const memberPath = `${path}.${propName}`
        const formA = memberForm(pa), formB = memberForm(pb)
        if (formA && formB && formA !== formB)
          recordDiff(aspect, `Member ${memberPath} form differs (${formA} vs ${formB}).`)
        const absA = Boolean(pa.declarations?.some(d => hasMod(d, ts.SyntaxKind.AbstractKeyword)))
        const absB = Boolean(pb.declarations?.some(d => hasMod(d, ts.SyntaxKind.AbstractKeyword)))
        if (absA !== absB)
          recordDiff(aspect, `Abstract modifier on ${memberPath} differs (${absA ? "abstract" : "concrete"} vs ${absB ? "abstract" : "concrete"}).`)
        const accA = Boolean(pa.declarations?.some(d => hasMod(d, ts.SyntaxKind.AccessorKeyword)))
        const accB = Boolean(pb.declarations?.some(d => hasMod(d, ts.SyntaxKind.AccessorKeyword)))
        if (accA !== accB)
          recordDiff(aspect, `Accessor modifier on ${memberPath} differs (${accA ? "accessor" : "property"} vs ${accB ? "accessor" : "property"}).`)
        const da = pa.valueDeclaration ?? pa.declarations?.[0]
        const db = pb.valueDeclaration ?? pb.declarations?.[0]
        if (da && db) walkTypes(dchecker.getTypeOfSymbolAtLocation(pa, da), dchecker.getTypeOfSymbolAtLocation(pb, db), aspect, memberPath)
      }
    }
    compareSymbolDecls(symbolA, symbolB, symbolA.flags & ts.SymbolFlags.Type ? "type" : "value", name)
    if ((symbolA.flags & ts.SymbolFlags.Type) && (symbolB.flags & ts.SymbolFlags.Type)) {
      walkTypes(dchecker.getDeclaredTypeOfSymbol(symbolA), dchecker.getDeclaredTypeOfSymbol(symbolB), "type", name)
    }
    if ((symbolA.flags & ts.SymbolFlags.Value) && (symbolB.flags & ts.SymbolFlags.Value)) {
      const da = symbolA.valueDeclaration ?? symbolA.declarations?.[0]
      const db = symbolB.valueDeclaration ?? symbolB.declarations?.[0]
      if (da && db) walkTypes(dchecker.getTypeOfSymbolAtLocation(symbolA, da), dchecker.getTypeOfSymbolAtLocation(symbolB, db), "value", name)
    }
  }
  function memberDocs(symbol, checker = documentationChecker) {
    const found = new Map(), seen = new Set()
    found.symbols = new Map()
    const own = s => s?.declarations?.some(d => [before, after].some(base =>
      ownsFile(base, d.getSourceFile().fileName)))
    const walk = (root, rootPath) => {
      const pending = [[root, rootPath]]
      while (pending.length) {
        const [type, path] = pending.pop()
        const identity = type?.target ?? type
        if (!type || seen.has(identity)) continue
        seen.add(identity)
        const children = []
        for (const property of checker.getPropertiesOfType(type).sort((a, b) => a.name.localeCompare(b.name))) {
          // Alignment helpers belong to the probe, not the published namespace.
          // Visiting them first would attribute public member docs to that helper.
          if (!authored(property.name) || !own(property)) continue
          const key = path + "." + property.name
          // A namespace property may be a re-export alias. Its public name
          // stays on the path; authored prose and blocks belong to its target.
          const target = property.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(property) : property
          found.symbols.set(key, target)
          const text = docs(ts, checker, property) || docs(ts, checker, target)
          if (text) found.set(key, text)
          const declaration = property.valueDeclaration ?? property.declarations?.[0]
          if (declaration) children.push([checker.getTypeOfSymbolAtLocation(property, declaration), key])
        }
        for (const [kind, signatures] of [["call", type.getCallSignatures()], ["construct", type.getConstructSignatures()]]) {
          for (const [index, signature] of signatures.entries()) {
            const declaration = signature.getDeclaration()
            if (declaration && [before, after].some(base => ownsFile(base, declaration.getSourceFile().fileName))) {
              const key = path + "#" + kind + index
              found.symbols.set(key, signature)
              const text = signatureDocs(ts, checker, signature)
              if (text) found.set(key, text)
              for (const [parameterIndex, parameter] of signature.getParameters().entries()) {
                const host = parameter.valueDeclaration ?? parameter.declarations?.[0] ?? declaration
                children.push([checker.getTypeOfSymbolAtLocation(parameter, host), key + ".parameter" + parameterIndex])
              }
              children.push([checker.getReturnTypeOfSignature(signature), path + "()"])
            }
          }
        }
        for (let i = children.length - 1; i >= 0; i--) pending.push(children[i])
      }
    }
    if (symbol.flags & ts.SymbolFlags.Type) walk(checker.getDeclaredTypeOfSymbol(symbol), symbol.flags & ts.SymbolFlags.Class ? ".prototype" : "")
    const declaration = symbol.valueDeclaration ?? symbol.declarations?.[0]
    if (declaration && symbol.flags & ts.SymbolFlags.Value) walk(checker.getTypeOfSymbolAtLocation(symbol, declaration), "")
    return found
  }
  function visit(a, b, apath, bpath, entrypoint, name, trail = new Set(), sharedModule = false, authoredA = a, authoredB = b) {
    const unalias = s => s.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(s) : s
    const unaliasDocumentation = s => s.flags & ts.SymbolFlags.Alias ? documentationChecker.getAliasedSymbol(s) : s
    const adoc = docs(ts, documentationChecker, authoredA) || docs(ts, documentationChecker, unaliasDocumentation(authoredA))
    const bdoc = docs(ts, documentationChecker, authoredB) || docs(ts, documentationChecker, unaliasDocumentation(authoredB))
    const afterEntry = authoredB.declarations?.[0]?.getSourceFile()
    authoredA = unaliasDocumentation(authoredA); authoredB = unaliasDocumentation(authoredB)
    if (!sameExportDocs(ts, documentationChecker, authoredB, adoc, bdoc, authoredA, afterEntry)) result.docDifferences.push({ entrypoint, export: name, before: adoc, after: bdoc, ...docBlockDifference(ts, authoredA, authoredB, afterEntry) })
    const aliases = [a, b]
    a = unalias(a); b = unalias(b)
    if (absentScope) {
      // References into absent declarations fail alike on both sides, so a
      // probe of an export that reaches one would compare error types.
      const reached = [a, b].map((symbol, index) => symbol.declarations?.length ? reachesAbsent(symbol)
        : aliases[index].declarations?.map(absentOf).find(Boolean) ?? unresolved).filter(Boolean)
      if (reached.length) {
        const declarations = [...new Set(reached.map(record => record.declaration))].sort()
        invalidExports.push({ entrypoint, export: name, blocking: true, scope: "export", absentDeclarations: declarations,
          diagnostic: "Compared export depends on " + declarations.join(", ") + ", " +
            [...new Set(reached.map(record => record.reason))].join("; ") + "; its API is unavailable" })
        return
      }
    }
    const invalidParameter = symbol => symbol.declarations?.some(decl => decl.typeParameters?.some(parameter =>
      inputDiagnostics.some(diagnostic => diagnostic.file === parameter.getSourceFile().fileName &&
        diagnostic.start >= parameter.pos && diagnostic.start < parameter.end)))
    // One shared symbol on both sides is one declaration: it cannot differ.
    if (!(a === b && sharedSymbol(a)) && (invalidParameter(a) || invalidParameter(b) || erroneous(exportTypes(a), exportTypes(b))))
      invalidExports.push({ entrypoint, export: name, blocking: true, ...(absentScope ? { scope: "export" } : {}),
        diagnostic: "Compared export depends on an unresolved or erroneous type; identity probe cannot establish its API." })
    const afiles = new Set(authoredA.declarations?.map(d => d.getSourceFile().fileName))
    const bfiles = new Set(authoredB.declarations?.map(d => d.getSourceFile().fileName))
    const equalDocs = authoredA === authoredB || authoredA.name === authoredB.name && afiles.size === bfiles.size && bfiles.size > 0 &&
      [...bfiles].every(file => afiles.has(equivalents.documentation.get(file)))
    const amembers = equalDocs ? new Map() : memberDocs(authoredA)
    const bmembers = equalDocs ? new Map() : memberDocs(authoredB)
    for (const key of [...new Set([...amembers.keys(), ...bmembers.keys()])].sort()) {
      if (!sameExportDocs(ts, documentationChecker, bmembers.symbols?.get(key), amembers.get(key), bmembers.get(key), amembers.symbols?.get(key))) result.docDifferences.push({
        entrypoint, export: name + key, before: amembers.get(key) ?? "", after: bmembers.get(key) ?? "", ...docBlockDifference(ts, amembers.symbols?.get(key), bmembers.symbols?.get(key))
      })
    }
    if (!sharedModule) checkDeclarationSyntax(authoredA, authoredB, entrypoint, name)
    const amask = a.flags & (ts.SymbolFlags.Type | ts.SymbolFlags.Value | ts.SymbolFlags.Namespace)
    const bmask = b.flags & (ts.SymbolFlags.Type | ts.SymbolFlags.Value | ts.SymbolFlags.Namespace)
    for (const [flag, aspect] of [[ts.SymbolFlags.Value, "value"], [ts.SymbolFlags.Type, "type"]]) {
      if (!!(amask & flag) !== !!(bmask & flag)) {
        result.nameDifferences.push({ entrypoint, export: name, meaning: aspect, side: amask & flag ? "before" : "after" })
        continue
      }
      if (!(amask & flag)) continue
      // Both bindings name the same export in a proven canonical module.
      // Original diagnostics, error taint, meaning, names and docs remain
      // checked; a generated assertion cannot strengthen this identity.
      if (sharedModule) { sharedExportProofs++; continue }
      if (aspect === "value") {
        // Imported module namespace bindings are readonly, including re-exports.
        // Materialize that view without changing ordinary objects or declared
        // namespaces. Individual member meanings, types and docs stay checked.
        const moduleNamespace = symbol => !!(symbol.flags & ts.SymbolFlags.Namespace) && symbol.declarations?.length &&
          symbol.declarations.every(node => ts.isSourceFile(node) && ts.isExternalModule(node) &&
            !node.statements.some(statement => ts.isExportAssignment(statement) && statement.isExportEquals))
        const namespaceViews = (left, right, leftPath, rightPath, trail = []) => {
          const original = ["typeof " + leftPath, "typeof " + rightPath]
          if (!moduleNamespace(left) || !moduleNamespace(right)) return original
          const cycle = trail.find(([a, b]) => a === left || b === right)
          if (cycle) {
            if (cycle[0] !== left || cycle[1] !== right) return original
            // This edge returns to the same pair of module namespaces. Its
            // readonly shape is already being checked by the enclosing view.
            // A raw typeof here would restore tsc's different readonly flags
            // for local bindings and named re-exports. Keep every other member
            // in the strict probe; objects and declared namespaces stay raw.
            recursiveNamespaceViews++
            return ["never", "never"]
          }
          const next = [...trail, [left, right]]
          const rightExports = new Map(checker.getExportsOfModule(right).map(member => [member.name, unalias(member)]))
          const nested = []
          for (const member of checker.getExportsOfModule(left)) {
            const target = unalias(member), other = rightExports.get(member.name)
            if (!other || !moduleNamespace(target) || !moduleNamespace(other)) continue
            const key = JSON.stringify(member.name)
            nested.push([key, namespaceViews(target, other, leftPath + "[" + key + "]", rightPath + "[" + key + "]", next)])
          }
          return [leftPath, rightPath].map((path, side) =>
            `{ readonly [__api_key in keyof typeof ${path}]: ${nested.map(([key, views]) =>
              `__api_key extends ${key} ? ${views[side]} : `).join("")}(typeof ${path})[__api_key] }`)
        }
        const [aview, bview] = namespaceViews(a, b, apath, bpath)
        recordCheck(entrypoint, name, aview, bview, aspect)
      }
      else {
        const bridge = (symbol, path) => {
          const decl = symbol.declarations?.find(d => d.typeParameters?.length)
          if (!decl) return path
          const source = decl.getSourceFile()
          const id = "__api_identity_" + counter++
          const params = decl.typeParameters.map(parameter => {
            // Variance belongs to the original class/interface/type alias.
            // A generic function bridge cannot carry in/out modifiers.
            const legal = ts.factory.updateTypeParameterDeclaration(parameter,
              parameter.modifiers?.filter(modifier => modifier.kind !== ts.SyntaxKind.InKeyword && modifier.kind !== ts.SyntaxKind.OutKeyword),
              parameter.name, parameter.constraint, parameter.default)
            return printer.printNode(ts.EmitHint.Unspecified, legal, source)
          }).join(", ")
          const args = decl.typeParameters.map(p => p.name.text).join(", ")
          // Append where the exported symbol is defined, with its local name.
          let local = decl.name?.text ?? symbol.name
          let ambientModule, globalAugmentation
          for (let parent = decl.parent; parent && !ts.isSourceFile(parent); parent = parent.parent) {
            if (ts.isModuleDeclaration(parent)) {
              if (ts.isStringLiteral(parent.name)) ambientModule = parent
              else if (parent.flags & ts.NodeFlags.GlobalAugmentation) globalAugmentation = true
              else local = parent.name.text + "." + local
            }
          }
          // Closure interning already proves the complete declaration and
          // dependencies equivalent. Reuse its bridge by canonical module
          // and full namespace path; a fresh alias would give the same
          // recursive generic function two unnecessary tsc identities.
          const key = JSON.stringify([equivalents.get(source.fileName) ?? source.fileName, local])
          if (genericBridges.has(key)) return genericBridges.get(key)
          const exportAssignment = source.statements.some(s => ts.isExportAssignment(s) && s.isExportEquals)
          const definition = `export type ${id} = <${params}>() => ${local}<${args}>;`
          if (ambientModule || globalAugmentation || !ts.isExternalModule(source)) {
            const text = ambientModule
              ? `\ndeclare module ${JSON.stringify(ambientModule.name.text)} { ${definition} }\n`
              : globalAugmentation ? `\ndeclare global { ${definition.replace("export ", "")} }\n`
              : `\n${definition.replace("export ", "")}\n`
            bridges.set(source.fileName, (bridges.get(source.fileName) ?? source.text) + text)
            return ambientModule ? `import(${JSON.stringify(ambientModule.name.text)}).${id}` : id
          }
          const text = exportAssignment
            ? `\ndeclare namespace ${local} { ${definition} }\n`
            : `\n${definition}\n`
          // A global generic can be exported under an import alias. Adding an
          // export to its script (notably lib.es5.d.ts) would turn the global
          // library into a module. Instantiate it through the published alias
          // in the probe instead, preserving the original ambient environment.
          if (!ts.isExternalModule(source)) {
            imports.push(`type ${id} = <${params}>() => ${path}<${args}>;`)
            genericBridges.set(key, id)
            return id
          }
          bridges.set(source.fileName, (bridges.get(source.fileName) ?? source.text) + text)
          const reference = `import(${JSON.stringify(slash(source.fileName))}).${id}`
          genericBridges.set(key, reference)
          return reference
        }
        recordCheck(entrypoint, name, bridge(a, apath), bridge(b, bpath), aspect)
      }
    }
    // Member documentation is observable even when its type is unchanged.
    const members = (symbol) => {
      const out = new Map()
      out.symbols = new Map()
      // The raw exports table contains only an export-star marker for a
      // forwarded module. Resolve its public members before comparing docs.
      const exports = symbol.flags & ts.SymbolFlags.Namespace
        ? new Map(documentationChecker.getExportsOfModule(symbol).map(member => [member.name, member]))
        : symbol.exports
      for (const table of [symbol.members, exports]) {
        for (const [key, member] of table ?? []) {
          if (key === "prototype" || key.startsWith("__")) continue
          const target = member.flags & ts.SymbolFlags.Alias ? documentationChecker.getAliasedSymbol(member) : member
          out.symbols.set(key, target)
          const doc = docs(ts, documentationChecker, member) || docs(ts, documentationChecker, target)
          if (doc) out.set(key, doc)
        }
      }
      return out
    }
    const amd = members(authoredA), bmd = members(authoredB)
    for (const child of new Set([...amd.keys(), ...bmd.keys()])) {
      if (!sameExportDocs(ts, documentationChecker, bmd.symbols.get(child), amd.get(child), bmd.get(child), amd.symbols.get(child)))
        result.docDifferences.push({ entrypoint, export: name + "." + child, before: amd.get(child) ?? "", after: bmd.get(child) ?? "", ...docBlockDifference(ts, amd.symbols.get(child), bmd.symbols.get(child)) })
    }
    // A namespace's runtime shape omits type-only members.
    if (((amask | bmask) & ts.SymbolFlags.Namespace) && !((a.flags | b.flags) & ts.SymbolFlags.Enum)) {
      if (trail.has(a) || trail.has(b)) return
      trail = new Set([...trail, a, b])
      const ae = new Map(checker.getExportsOfModule(a).map(s => [s.name, s]))
      const be = new Map(checker.getExportsOfModule(b).map(s => [s.name, s]))
      const nsRuntime = symbol => symbol.declarations?.some(ts.isSourceFile)
        ? runtimeExports(symbol)
        : new Set(checker.getExportsOfModule(symbol)
            .filter(s => !checker.getTypeOnlyAliasDeclaration?.(s) && (unalias(s).flags & ts.SymbolFlags.Value))
            .map(s => s.name))
      const aruntime = nsRuntime(a), bruntime = nsRuntime(b)
      const docExports = symbol => symbol.flags & ts.SymbolFlags.Namespace
        ? new Map(documentationChecker.getExportsOfModule(symbol).map(s => [s.name, s])) : new Map()
      const adocs = docExports(authoredA), bdocs = docExports(authoredB)
      for (const child of [...new Set([...ae.keys(), ...be.keys()])].filter(authored).sort()) {
        if (!ae.has(child) || !be.has(child)) result.nameDifferences.push({ entrypoint, export: name + "." + child, side: ae.has(child) ? "before" : "after" })
        else {
          if (aruntime.has(child) !== bruntime.has(child))
            result.nameDifferences.push({ entrypoint, export: name + "." + child, meaning: "runtime value", side: aruntime.has(child) ? "before" : "after" })
          // A namespace export can merge with a type alias of the same name.
          // Qualifying its type members through that alias loses the module
          // namespace in a type-position import. Refer to the resolved module
          // itself; ordinary declared namespaces keep their lexical path.
          const childPath = (symbol, path) => {
            const source = symbol.declarations?.find(ts.isSourceFile)
            return source ? exportReference(source.fileName, child) : path + "." + child
          }
          visit(ae.get(child), be.get(child), childPath(a, apath), childPath(b, bpath), entrypoint, name + "." + child, trail, sharedModule, adocs.get(child), bdocs.get(child))
        }
      }
    }
  }
  progress("export-surface")
  for (const proof of nominal.inferProofs ?? []) {
    if (proof.bindingIdentity) declarationExportProofs++
    else recordCheck(proof.entrypoint, proof.export, proof.a, proof.b, proof.aspect ?? "type")
  }
  for (const key of keys) {
    if (absentEntries.has(key)) continue
    if (!left[key] || !right[key]) {
      result.nameDifferences.push({ entrypoint: key, export: "*", side: left[key] ? "before" : "after" })
      continue
    }
    const a = sourceExports(left[key], key, "before"), b = sourceExports(right[key], key, "after")
    const adocs = sourceExports(left[key], key, "before", documentationProgram)
    const bdocs = sourceExports(right[key], key, "after", documentationProgram)
    for (const name of [...new Set([...a.keys(), ...b.keys()])].filter(authored).sort()) {
      if (!a.has(name) || !b.has(name)) result.nameDifferences.push({ entrypoint: key, export: name, side: a.has(name) ? "before" : "after" })
      else {
        if (a.runtime?.has(name) !== b.runtime?.has(name))
          result.nameDifferences.push({ entrypoint: key, export: name, meaning: "runtime value", side: a.runtime?.has(name) ? "before" : "after" })
        const ref = (path, name, exports) => {
          if (exports.refs?.has(name)) return exports.refs.get(name)
          if (name === "export=") {
            const alias = "__api_export_" + counter++
            imports.push(`import type ${alias} from ${JSON.stringify(slash(path))};`)
            return alias
          }
          return exportReference(path, name)
        }
        const sharedModule = !a.refs?.has(name) && !b.refs?.has(name) &&
          (equivalents.get(left[key]) ?? left[key]) === (equivalents.get(right[key]) ?? right[key])
        visit(a.get(name), b.get(name), ref(left[key], name, a), ref(right[key], name, b),
          key, name, new Set(), sharedModule, adocs.get(name), bdocs.get(name))
      }
    }
  }
  progress("export-comparison-plan", { sharedExportProofs, declarationExportProofs, structuralProbes: checks.length,
    errorWalkTypes, errorWalkCacheHits, closedErrorTypes })
  progress("recursive-namespace-views", { recursiveNamespaceViews })
  for (const [path, text] of bridges) virtual.set(resolve(path), text)
  for (const [from, to] of equivalents) {
    const text = bridges.get(from)
    if (text) {
      const original = program.getSourceFile(from).text
      virtual.set(to, (virtual.get(to) ?? host.readFile(to)) + text.slice(original.length))
    }
  }
  // Original-snapshot positions predate nominal alignment; match them by text.
  const attributedText = new Map(inputDiagnostics.map(d => [d, absentReferences.attributed.get(d.file + "\0" + d.start + "\0" + d.code)])
    .filter(([, record]) => record).map(([d, record]) => [d.file + "\0" + d.code + "\0" + d.diagnostic, record]))
  const diagnostics = [...originalDiagnostics, ...inputDiagnostics].map(({ start, length, code, ...d }) => {
    const absentDeclaration = (absentReferences.attributed.get(d.file + "\0" + start + "\0" + code) ??
      attributedText.get(d.file + "\0" + code + "\0" + d.diagnostic))?.declaration
    return absentDeclaration ? { ...d, blocking: false, absentDeclaration } : { ...d, blocking: !d.file || [before, after].some(base =>
      ownsFile(base, d.file)) }
  })
  // An unavailable export has no probe: its error types prove nothing.
  const unavailable = new Set(invalidExports.filter(item => item.scope === "export").map(item => item.entrypoint + "\0" + item.export))
  const seenSyntax = new Set()
  for (const item of syntaxDifferences) {
    if (unavailable.has(item.entrypoint + "\0" + item.export)) continue
    const key = JSON.stringify(item)
    if (!seenSyntax.has(key)) { seenSyntax.add(key); result.typeDifferences.push(item) }
  }
  const comparable = checks.filter(check => !unavailable.has(check.entrypoint + "\0" + check.export))
  // Only plain comparison data survives preparation. No Program, TypeChecker,
  // SourceFile or diagnostic node is retained while fresh probes are checked.
  return { before, after, options, result, compilerOptions, roots, probe, virtual,
    equivalents, checks: comparable, imports, bridges: [...bridges.keys()], invalidExports, diagnostics,
    absentReferences: [...absentReferences.attributed.keys()] }
}

function compareUnchecked(ts, before, after, options, progress, allEntrypoints) {
  const plan = prepareComparison(ts, before, after, options, progress, allEntrypoints)
  if (!plan.result) return plan
  return checkComparison(ts, plan, progress)
}

function checkComparison(ts, plan, progress) {
  const { before, after, options, result, compilerOptions, roots, probe, virtual,
    equivalents, checks, imports, bridges, invalidExports } = plan
  const absentReferences = new Set(plan.absentReferences)
  const { host } = createIdentityHost(ts, compilerOptions, before, after, options, virtual)
  let program
  const resolveModules = host.resolveModuleNames
  host.resolveModuleNames = (names, file, modes) => resolveModules(names, file, modes).map(resolved => resolved &&
    { ...resolved, resolvedFileName: equivalents.get(resolved.resolvedFileName) ?? resolved.resolvedFileName })
  const batchSize = options.probeBatchSize ?? 8
  if (!Number.isSafeInteger(batchSize) || batchSize < 1)
    throw new Error("probeBatchSize must be a positive safe integer")
  const seen = new Set()
  for (const item of plan.diagnostics) {
    const key = JSON.stringify(item)
    if (!seen.has(key)) result.environmentDiagnostics.push(item)
    seen.add(key)
  }
  // A checker retains every type relation it instantiates. Restrict each fresh
  // checker to a small probe and diagnose the already validated inputs once.
  for (let offset = 0; offset < Math.max(1, checks.length); offset += batchSize) {
    const batch = checks.slice(offset, offset + batchSize)
  const lines = [...imports, ...identityPrelude.split("\n")]
  const byLine = new Map()
  const assignmentLines = new Map()
  for (const check of batch) {
    byLine.set(lines.length, check)
    lines.push(`type __check${byLine.size} = __Assert<__Same<${check.a}, ${check.b}>>;`)
    assignmentLines.set(lines.length, check)
    lines.push(`type __assign${byLine.size} = __Assert<__Assignable<${check.a}, ${check.b}>>;`)
  }
  virtual.set(probe, lines.join("\n"))
  progress("create-probe-program", { probeOffset: offset, probeCount: batch.length, totalProbes: checks.length })
  // Inputs were already validated with the caller's unused-code checks.
  // Private aliases/imports in this synthetic module are implementation details.
  program = ts.createProgram([...roots, probe],
    { ...compilerOptions, noUnusedLocals: false, noUnusedParameters: false }, host)
  const diagnosticText = d => "TS" + d.code + ": " + ts.flattenDiagnosticMessageText(d.messageText, "\n")
  progress("probe-diagnostics", { probeOffset: offset, probeCount: batch.length, totalProbes: checks.length })
  const probeSource = program.getSourceFile(probe)
  const diagnostics = [
    ...(offset === 0 ? bridges.flatMap(file => ts.getPreEmitDiagnostics(program, program.getSourceFile(file))) : []),
    ...ts.getPreEmitDiagnostics(program, probeSource),
  ]
  const sameFailures = new Set(diagnostics.filter(d => d.file?.fileName === probe && d.start !== undefined && d.code === 2344)
    .map(d => byLine.get(d.file.getLineAndCharacterOfPosition(d.start).line)).filter(Boolean))
  const assignmentFailures = new Set(diagnostics.filter(d => d.file?.fileName === probe && d.start !== undefined)
    .map(d => assignmentLines.get(d.file.getLineAndCharacterOfPosition(d.start).line)).filter(Boolean))
  for (const d of diagnostics) {
    // Input preparation already recorded these references, without blocking.
    if (d.file && absentReferences.has(d.file.fileName + "\0" + d.start + "\0" + d.code)) continue
    // TypeScript's quantified equality helper can exceed its instantiation
    // depth even for Same<F, F>. The exact same resolved Type object proves
    // reflexivity without evaluating that helper. Compare the actual probe
    // operands (including generic bridges), never rendered names or flags.
    // All original input diagnostics and error-taint checks remain in force.
    if (d.code === 2589 && d.file?.fileName === probe && d.start !== undefined) {
      const line = d.file.getLineAndCharacterOfPosition(d.start).line
      const check = byLine.get(line) ?? assignmentLines.get(line)
      const alias = probeSource.statements.find(node => ts.isTypeAliasDeclaration(node) &&
        node.pos <= d.start && d.start < node.end)
      const operands = alias?.type?.typeArguments?.[0]?.typeArguments
      if (check && operands?.length === 2) {
        const checker = program.getTypeChecker()
        const a = checker.getTypeFromTypeNode(operands[0]), b = checker.getTypeFromTypeNode(operands[1])
        if (a === b && a.intrinsicName !== "error") {
          progress("probe-reflexive-type", { probeOffset: offset, entrypoint: check.entrypoint,
            export: check.export, aspect: check.aspect })
          continue
        }
      }
    }
    const line = d.file && d.start !== undefined ? d.file.getLineAndCharacterOfPosition(d.start).line : -1
    if (d.file?.fileName === probe && assignmentLines.has(line) && d.code === 2344) {
      const assignCheck = assignmentLines.get(line)
      if (sameFailures.has(assignCheck)) continue
      const item = { entrypoint: assignCheck.entrypoint, export: assignCheck.export, aspect: assignCheck.aspect,
        mutuallyAssignable: false, diagnostic: diagnosticText(d), probe: lines[line] }
      const key = JSON.stringify(item)
      if (!seen.has(key)) result.typeDifferences.push(item)
      seen.add(key)
      continue
    }
    const check = d.file?.fileName === probe && d.code === 2344 ? byLine.get(line) : undefined
    const context = d.file?.fileName === probe ? byLine.get(line) ?? assignmentLines.get(line) : undefined
    const item = check
      ? { entrypoint: check.entrypoint, export: check.export, aspect: check.aspect, mutuallyAssignable: !assignmentFailures.has(check), diagnostic: diagnosticText(d), probe: lines[line] }
      : { ...(context ? { entrypoint: context.entrypoint, export: context.export, aspect: context.aspect, probe: lines[line] } : {}),
          diagnostic: diagnosticText(d), file: d.file?.fileName, line: line + 1,
          blocking: !d.file || d.file.fileName === probe || [before, after].some(base =>
            ownsFile(base, d.file.fileName)) }
    const key = JSON.stringify(item)
    if (!seen.has(key)) (check ? result.typeDifferences : result.environmentDiagnostics).push(item)
    seen.add(key)
  }
  }
  for (const item of invalidExports) {
    const key = JSON.stringify(item)
    if (!seen.has(key)) result.environmentDiagnostics.push(item)
    seen.add(key)
  }
  result.comparisonComplete = !result.environmentDiagnostics.some(d => d.blocking)
  // No error-recovery probe result qualifies as an API difference. Exports
  // that are unavailable on their own have no probe; the others stand.
  if (groupBlocked(result)) result.typeDifferences = []
  result.identical = result.comparisonComplete && !result.nameDifferences.length && !result.typeDifferences.length && !result.docDifferences.length
  return result
}


// Run heavy comparisons in a bounded child so a fatal V8 allocation failure or
// signal is still an explicit invalid receipt in the caller. A killed child
// retries at the next heap size; the machine's memory bounds the last one.
const workerHeaps = () => [2048, 4096, 8192].filter((size, index) => !index || size * 1024 * 1024 <= totalmem() * 0.75)

export function compareApiIdentityInWorker(ts, before, after, options = {}) {
  const started = performance.now()
  let child
  for (const heap of options.workerHeaps ?? workerHeaps()) try {
    const preload = []
    if (!process.versions.bun) for (let i = 0; i < process.execArgv.length; i++) {
      const arg = process.execArgv[i]
      if (["--import", "--require", "-r"].includes(arg)) preload.push(arg, process.execArgv[++i])
      else if (arg.startsWith("--import=") || arg.startsWith("--require=")) preload.push(arg)
    }
    const compilerOptions = options.compilerOptions && { ...options.compilerOptions, configFile: undefined }
    child = spawnSync(process.versions.bun ? "node" : process.execPath,
      [...preload, "--max-old-space-size=" + heap, fileURLToPath(import.meta.url), "--api-identity-worker"], {
        // Profiled stage records arrive as they happen, so a lost box keeps them.
        ...(options.profile ? { stdio: ["pipe", "pipe", "inherit"] } : {}),
        input: JSON.stringify({ compiler: compilerPaths.get(ts) ?? ts.sys.getExecutingFilePath(), before, after,
          options: { ...options, compilerOptions } }),
        encoding: "utf8", maxBuffer: 64 * 1024 * 1024,
      })
    if (!child.signal && !child.error && [0, 1, 2].includes(child.status)) {
      const result = JSON.parse(child.stdout)
      const valid = typeof result.identical === "boolean" && typeof result.comparisonComplete === "boolean" &&
        ["nameDifferences", "typeDifferences", "docDifferences", "environmentDiagnostics"].every(k => Array.isArray(result[k]))
      const exit = result.comparisonComplete === false ? 2 : result.identical ? 0 : 1
      if (valid && child.status === exit && (!result.identical || result.comparisonComplete &&
          !result.nameDifferences.length && !result.typeDifferences.length && !result.docDifferences.length &&
          !result.environmentDiagnostics.some(d => d.blocking))) return result
    }
    if (!child.signal) break
  } catch { break }
  return { identical: false, comparisonComplete: false, nameDifferences: [], typeDifferences: [], docDifferences: [],
    failure: { stage: "worker", elapsedMs: Math.round(performance.now() - started),
      exitCode: child?.status ?? null, signal: child?.signal ?? null, error: child?.error?.code,
      stderrBytes: Buffer.byteLength(child?.stderr ?? "") },
    environmentDiagnostics: [{ blocking: true,
      diagnostic: "API identity worker failed to return a complete receipt" +
        (child?.signal ? " (signal " + child.signal + ")" : " (exit " + (child?.status ?? "unavailable") + ")") }] }
}

export function formatResult(result) {
  return [
    ["Name differences", result.nameDifferences],
    ["Type differences", result.typeDifferences],
    ["Doc-comment differences", result.docDifferences],
    ["Environment diagnostics" + (result.comparisonComplete === false ? " (comparison unavailable)" : ""), result.environmentDiagnostics ?? []],
  ].map(([label, items]) => label + ":\n" + (items.length ? items.map(x => "  " + JSON.stringify(x)).join("\n") : "  (none)")).join("\n")
}

function main(args) {
  if (args.includes("--help")) {
    console.log("node " + slash(relative(process.cwd(), fileURLToPath(import.meta.url))) + " --before <dir|package> --after <dir|package> [--json] [--profile] [--typescript <directory>]")
    return 0
  }
  const values = {}
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--profile") values.profile = true
    else if (args[i] === "--json") values.json = true
    else if (["--before", "--after", "--typescript"].includes(args[i]) && args[i + 1]) values[args[i].slice(2)] = args[++i]
    else throw new Error("Unknown or incomplete argument: " + args[i])
  }
  if (!values.before || !values.after) throw new Error("--before and --after are required")
  const ts = values.typescript ? loadCompiler(values.typescript) : loadTypeScript()
  const result = compareApiIdentityInWorker(ts, values.before, values.after, { profile: values.profile })
  console.log(values.json ? JSON.stringify(result, null, 2) : formatResult(result))
  return result.comparisonComplete === false ? 2 : result.identical ? 0 : 1
}
const evaluating = process.execArgv.some(arg => ["-e", "--eval", "-p", "--print"].includes(arg) ||
  arg.startsWith("--eval=") || arg.startsWith("--print="))
if (!evaluating && (() => { try { return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)) } catch { return false } })()) {
  try {
    if (process.argv[2] === "--api-identity-worker") {
      const request = JSON.parse(readFileSync(0, "utf8"))
      const ts = createRequire(import.meta.url)(request.compiler)
      const result = compareApiIdentity(ts, request.before, request.after, request.options)
      console.log(JSON.stringify(result))
      process.exitCode = result.comparisonComplete === false ? 2 : result.identical ? 0 : 1
    } else process.exitCode = main(process.argv.slice(2))
  }
  catch (error) { console.error(error.stack ?? error); process.exitCode = 2 }
}
