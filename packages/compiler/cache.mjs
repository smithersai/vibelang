import { isNodeScript } from "./compiler-override.mjs"
import { resolveNativeBinary } from "./binary.mjs"
// The persistent compile cache behind vibelang/project.
//
// A whole-project compile costs hundreds of milliseconds, and every Node
// process that imports .vibe source repeats it. The cache stores a successful
// compile's result with a fingerprint of everything the result depends on, and
// a later process reuses the result while the fingerprint still holds:
//
//   compiler     the compiler file, and the native binary its launcher runs
//   configs      the tsconfig, every config it extends, and its references,
//                and the tsconfig each other package's .vibe source checks
//                with (D297)
//   directories  each directory the project's include patterns scan, so an
//                added or deleted source file is seen
//   installs     lockfiles and package-manager state files above the project
//   files        every file the compile read, dependencies included
//   packages     the package.json nearest each of those files
//
// A source edit, an added or deleted file, a tsconfig change, a reinstalled
// dependency, and a rebuilt compiler each change the fingerprint. A failed
// compile is never stored. Entries are written to a temporary file and renamed
// into place, so a reader sees a whole entry or none, and any number of
// processes can share one directory.
import { createHash, randomBytes } from "node:crypto"
import { accessSync, closeSync, constants as fsConstants, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { homedir, userInfo } from "node:os"
import { temporaryRoot } from "./temporary.mjs"
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path"

// Bump when an entry's shape or meaning changes. 2: a compile checks only
// its project's own files (vibelang --loader-root).
// 3: loaders retain emission and select diagnostics per loaded source.
// 4: source maps name sources by absolute path again, not file URL.
// 5: sidecars beside their sources are compiler outputs.
// 6: a directory record names the vibe.sidecarDir children its listing omits.
// 7: configured sidecar layouts fingerprint inputs, including overlapping roots.
// 8: discard cached results populated by text-rewriting loader records.
// 9: a pattern that writes a leading dot scans dotted names.
// 10: decode compiler UTF-8 incrementally; discard corrupted cached warnings.
// 11: collect Vibex outputs and fingerprint JSX source discovery.
// 12: private emission preserves the configured declaration sidecar layout.
// 13: a module's native declaration x.d.ts is an output like its sidecar.
// 14: key entries on package module format and record absent ancestor package.json files.
// 15: record absent configs that would override a workspace dependency's settings.
const format = 15
const version = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")).version

// A file whose timestamp is this close to a compile's start may have changed
// while the compiler read it. Linux stamps files from a clock that lags the
// real time by up to a tick (10 ms at HZ=100), and Windows by up to 16 ms.
const racyMilliseconds = 50
// Filesystems that keep whole seconds (FAT, HFS+) need a wider margin.
const coarseRacyMilliseconds = 2000

const isDependency = (path) => /[\\/]node_modules[\\/]/.test(path)
const digest = (data) => createHash("sha256").update(data).digest("base64url")

function owner() {
  if (typeof process.getuid === "function") return String(process.getuid())
  try {
    return userInfo().username.replace(/[^\w.-]/g, "_")
  } catch {
    return "user"
  }
}

// Checks whether `candidate` can be used as a cache directory: either it
// already exists as a writable directory (or an unsafe one that unsafe() must
// reject rather than silently bypassing), or its nearest existing ancestor is a
// writable directory. When `requireRoot` is set, that root directory itself
// must already exist so a bogus HOME like /nonexistent falls back to tmpdir().
function usableCacheLocation(candidate, requireRoot) {
  const existing = statOf(candidate)
  if (existing !== undefined) {
    if (!existing.isDirectory()) return false
    if (unsafe({ path: candidate, shared: false }) !== undefined) return true
    try {
      accessSync(candidate, fsConstants.W_OK | fsConstants.X_OK)
      return true
    } catch {
      return false
    }
  }
  if (requireRoot !== undefined && !statOf(requireRoot)?.isDirectory()) return false
  let current = dirname(candidate)
  for (;;) {
    const stat = statOf(current)
    if (stat !== undefined) {
      if (!stat.isDirectory()) return false
      try {
        accessSync(current, fsConstants.W_OK | fsConstants.X_OK)
        return true
      } catch {
        return false
      }
    }
    const parent = dirname(current)
    if (parent === current) return false
    current = parent
  }
}

function defaultCacheDirectory() {
  if (process.platform === "win32") {
    if (process.env.LOCALAPPDATA) {
      const candidate = join(resolve(process.env.LOCALAPPDATA), "vibelang")
      if (usableCacheLocation(candidate, undefined)) return { path: candidate, shared: false }
    }
    return { path: join(temporaryRoot(), `vibelang-cache-${owner()}`), shared: false }
  }
  if (process.env.XDG_CACHE_HOME) {
    const candidate = join(resolve(process.env.XDG_CACHE_HOME), "vibelang")
    if (usableCacheLocation(candidate, undefined)) return { path: candidate, shared: false }
  } else {
    let home = ""
    try {
      home = homedir()
    } catch { /* fall back to tmpdir */ }
    if (home) {
      const resolvedHome = resolve(home)
      const candidate = join(resolvedHome, ".cache", "vibelang")
      if (usableCacheLocation(candidate, resolvedHome)) return { path: candidate, shared: false }
    }
  }
  return { path: join(temporaryRoot(), `vibelang-cache-${owner()}`), shared: false }
}

/**
 * Returns the cache directory, or undefined when caching is off. `option` is
 * false to turn the cache off, or { directory }. VIBELANG_DISABLE_CACHE=1
 * turns it off everywhere; VIBELANG_CACHE_DIR moves it; the default is a
 * stable per-user cache directory (XDG_CACHE_HOME/vibelang or ~/.cache/vibelang
 * on POSIX, LOCALAPPDATA/vibelang on Windows), falling back to a private
 * directory under the system's temporary directory when unwritable.
 */
export function cacheDirectory(option) {
  if (option === false) return undefined
  const disabled = process.env.VIBELANG_DISABLE_CACHE
  if (disabled && disabled !== "0" && disabled !== "false") return undefined
  if (option && typeof option === "object" && option.directory) return { path: resolve(option.directory), shared: true }
  if (process.env.VIBELANG_CACHE_DIR) return { path: resolve(process.env.VIBELANG_CACHE_DIR), shared: true }
  return defaultCacheDirectory()
}

/**
 * Exports the resolved default cache directory into VIBELANG_CACHE_DIR when
 * unset and safe, so child processes inherit the same cache directory even if
 * they override TMPDIR.
 */
export function pinCacheDirectory() {
  if (process.env.VIBELANG_CACHE_DIR) return process.env.VIBELANG_CACHE_DIR
  const location = cacheDirectory()
  if (location === undefined) return undefined
  if (unsafe(location) !== undefined) return undefined
  process.env.VIBELANG_CACHE_DIR = location.path
  return location.path
}

// The default directory lives in a temporary directory other users can write
// to, so it must be this user's alone, or a stranger's entry could put code
// into this process. Returns why a directory is unsafe, or undefined.
function unsafe(cache) {
  if (cache.shared || typeof process.getuid !== "function") return undefined
  const stat = statOf(cache.path)
  if (stat === undefined) return undefined
  if (stat.uid !== process.getuid() || (stat.mode & 0o022) !== 0) {
    return `${cache.path} belongs to another user or is writable by others`
  }
  return undefined
}

export function prepare(cache) {
  mkdirSync(cache.path, { recursive: true, mode: 0o700 })
  const reason = unsafe(cache)
  if (reason !== undefined) throw new Error(reason)
}

const entryFile = (cache, key) =>
  join(cache.path, `${digest(JSON.stringify([format, version, key.project, key.root, key.scope, key.moduleFormat])).slice(0, 32)}.json`)

// A stamp is what a stat says about a file's content: [size, mtimeMs, ctimeMs, ino].
const stampOf = (stat) => [stat.size, stat.mtimeMs, stat.ctimeMs, stat.ino]
const statOf = (path) => statSync(path, { throwIfNoEntry: false })
const sameStamp = (a, b, dependency) =>
  a[0] === b[0] && a[1] === b[1] && a[3] === b[3] && (dependency || a[2] === b[2])

// A file changed at or after `since`, or one whose stamp may be that recent.
function racy(stat, since, dependency) {
  const coarse = stat.mtimeMs % 1000 === 0 && stat.ctimeMs % 1000 === 0
  const latest = dependency ? stat.mtimeMs : Math.max(stat.mtimeMs, stat.ctimeMs)
  return latest >= since - (coarse ? coarseRacyMilliseconds : racyMilliseconds)
}

// Records a file the compile read, or returns undefined when it changed since
// `since`. A dependency's stamp alone identifies it: package managers write new
// files rather than editing installed ones, and hard links into a shared store
// change a file's ctime without changing it. A project file also keeps a hash,
// so a checkout that rewrites it with the same bytes does not miss.
function recordFile(path, since, hashDependencies = false) {
  const dependency = isDependency(path)
  const before = statOf(path)
  if (before === undefined || racy(before, since, dependency)) return undefined
  if (dependency && !hashDependencies) return { path, stamp: stampOf(before) }
  const hash = digest(readFileSync(path))
  const after = statOf(path)
  if (after === undefined || !sameStamp(stampOf(before), stampOf(after), dependency)) return undefined
  return { path, stamp: stampOf(before), hash }
}

// Records a file before the compile starts, whether or not it exists.
function snapshotFile(path) {
  const stat = statOf(path)
  if (stat === undefined) return { path, stamp: null }
  return { path, stamp: stampOf(stat), hash: digest(readFileSync(path)) }
}

function fileHolds(record) {
  const stat = statOf(record.path)
  if (stat === undefined || record.stamp === null) return stat === undefined && record.stamp === null
  const dependency = record.hash === undefined
  if (sameStamp(stampOf(stat), record.stamp, dependency)) return true
  if (dependency || stat.size !== record.stamp[0]) return false
  try {
    return digest(readFileSync(record.path)) === record.hash
  } catch {
    return false
  }
}

/**
 * Returns the native binary that compiler, the vibelang package's launcher,
 * runs (bin/vibelang's findBinary), or undefined when compiler is another
 * program or the launcher finds none.
 */
export function launcherBinary(compiler) {
  if (basename(dirname(compiler)) !== "bin" || basename(compiler) !== "vibelang") return undefined
  const packageDir = dirname(dirname(compiler))
  try {
    const manifest = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8"))
    if (manifest.name !== "vibelang") return undefined
  } catch {
    return undefined
  }
  if (!isNodeScript(compiler)) return undefined
  return resolveNativeBinary({ from: compiler, packageDir, launcher: compiler })
}

// The compiler a project compiles with: the given file, and, for the vibelang
// package's launcher, the native binary it runs.
function compilerFiles(compiler) {
  const binary = launcherBinary(compiler)
  return binary === undefined ? [compiler] : [compiler, binary]
}


// Stat-only and read at every lookup: a rebuilt compiler is a new file.
const compilerIdentity = (compiler) =>
  compilerFiles(compiler).map((path) => {
    const stat = statOf(path)
    return [path, stat === undefined ? null : stampOf(stat)]
  })

// The compiler files' contents, read only when their stamps differ from an
// entry's: a chmod, a hard link or a copy with the same bytes changes a stamp
// (its ctime, its mtime) but not what the compiler emits, and every Vite run
// recompiled every package after one (drive-t3code-apps, 2026-10-31).
const compilerDigests = (identity) =>
  identity.map(([path, stamp]) => (stamp === null ? null : digest(readFileSync(path))))

// tsconfig files are JSON with comments and trailing commas.
export function parseJsonc(text) {
  const len = text.length
  const start = len > 0 && text.charCodeAt(0) === 0xfeff ? 1 : 0
  let out = ""
  let chunkStart = start
  for (let i = start; i < len; i++) {
    const ch = text.charCodeAt(i)
    if (ch === 34 /* " */) {
      for (i++; i < len; i++) {
        const c = text.charCodeAt(i)
        if (c === 92 /* \\ */) i++
        else if (c === 34 /* " */) break
      }
    } else if (ch === 47 /* / */ && i + 1 < len) {
      const next = text.charCodeAt(i + 1)
      if (next === 47 /* / */) {
        out += text.slice(chunkStart, i)
        const nl = text.indexOf("\n", i + 2)
        if (nl === -1) {
          out += "\n"
          chunkStart = len
          break
        }
        i = nl
        chunkStart = nl
      } else if (next === 42 /* * */) {
        out += text.slice(chunkStart, i) + " "
        const end = text.indexOf("*/", i + 2)
        if (end === -1) {
          chunkStart = len
          break
        }
        i = end + 1
        chunkStart = end + 2
      }
    } else if (ch === 44 /* , */) {
      let next = i + 1
      while (next < len) {
        const nc = text.charCodeAt(next)
        if (nc === 32 || nc === 9 || nc === 10 || nc === 13 || nc === 12 || nc === 11 || nc === 0xfeff || nc === 0xa0) {
          next++
        } else if (nc === 47 /* / */ && next + 1 < len) {
          const nn = text.charCodeAt(next + 1)
          if (nn === 47) {
            const nl = text.indexOf("\n", next + 2)
            next = nl === -1 ? len : nl + 1
          } else if (nn === 42) {
            const end = text.indexOf("*/", next + 2)
            next = end === -1 ? len : end + 2
          } else break
        } else break
      }
      if (next < len && (text.charCodeAt(next) === 125 /* } */ || text.charCodeAt(next) === 93 /* ] */)) {
        out += text.slice(chunkStart, i)
        chunkStart = i + 1
      }
    }
  }
  if (chunkStart < len) out += text.slice(chunkStart)
  return JSON.parse(out)
}

const relativeSpecifier = (specifier) => /^\.\.?(?:[\\/]|$)/.test(specifier) || isAbsolute(specifier)

// Resolves an `extends` the way TypeScript does: a path, with .json added when
// the file is missing, or a package specifier through node_modules.
function resolveExtends(specifier, directory) {
  if (relativeSpecifier(specifier)) {
    const path = resolve(directory, specifier)
    return existsSync(path) || path.endsWith(".json") ? path : `${path}.json`
  }
  const require = createRequire(join(directory, "tsconfig.json"))
  for (const candidate of [specifier, `${specifier}.json`, `${specifier}/tsconfig.json`]) {
    try {
      return require.resolve(candidate)
    } catch { /* the next candidate */ }
  }
  throw new Error(`cannot resolve the tsconfig ${specifier} extends from ${directory}`)
}

// Reads a project's tsconfig, every config it extends, and the configs its
// references name. Returns the main config's node and every file read.
function readConfigs(project) {
  const nodes = new Map()
  const files = []
  function read(path, optional) {
    let node = nodes.get(path)
    if (node !== undefined) return node
    node = { path, json: {}, parents: [] }
    nodes.set(path, node)
    files.push(path)
    if (optional && !existsSync(path)) return node
    node.json = parseJsonc(readFileSync(path, "utf8"))
    const parents = node.json.extends === undefined ? [] : [node.json.extends].flat()
    for (const specifier of parents) node.parents.push(read(resolveExtends(String(specifier), dirname(path)), false))
    for (const reference of Array.isArray(node.json.references) ? node.json.references : []) {
      if (typeof reference?.path !== "string") continue
      const target = resolve(dirname(path), reference.path)
      read(target.endsWith(".json") ? target : join(target, "tsconfig.json"), true)
    }
    return node
  }
  return { main: read(project, false), files }
}

// A setting from the config that sets it: its own, else the last of its
// parents that does. Returns the value and the directory it is relative to.
function setting(node, get) {
  const own = get(node.json)
  if (own !== undefined) return { value: own, base: dirname(node.path) }
  for (const parent of [...node.parents].reverse()) {
    const found = setting(parent, get)
    if (found !== undefined) return found
  }
  return undefined
}

// The directories TypeScript scans for a project's files, each recursive or
// not, and the excluded directories it skips. Over-approximate: a directory
// scanned here and not by TypeScript only costs a needless recompile.
function scannedDirectories(main) {
  const home = dirname(main.path)
  const expand = (value, base) => resolve(base, String(value).replaceAll("${configDir}", home))
  const include = setting(main, (json) => json.include)
  const files = setting(main, (json) => json.files)
  const specs = include !== undefined
    ? [include.value].flat().map((spec) => expand(spec, include.base))
    : files === undefined ? [join(home, "**/*")] : []
  // TypeScript's wildcards skip a dotted name unless the pattern writes the dot.
  let hidden = false
  const roots = specs.map((spec) => {
    // A backslash is a separator on Windows alone; elsewhere it is a name's.
    const parts = spec.split(process.platform === "win32" ? /[\\/]/ : /\//)
    const wild = parts.findIndex((part) => /[*?]/.test(part))
    if (parts.slice(wild === -1 ? -1 : wild).some((part) => part.startsWith("."))) hidden = true
    if (wild === -1) {
      // TypeScript reads a last component without '.', '*' or '?' as a directory.
      return /[.*?]/.test(parts.at(-1)) ? { path: dirname(spec), recursive: false } : { path: spec, recursive: true }
    }
    return { path: parts.slice(0, wild).join(sep) || sep, recursive: wild < parts.length - 1 || parts[wild] === "**" }
  })
  const skip = new Set()
  const exclude = setting(main, (json) => json.exclude)
  if (exclude !== undefined) {
    for (const spec of [exclude.value].flat()) if (!/[*?]/.test(String(spec))) skip.add(expand(spec, exclude.base))
  } else {
    for (const option of ["outDir", "declarationDir"]) {
      const found = setting(main, (json) => json.compilerOptions?.[option])
      if (found !== undefined) skip.add(expand(found.value, found.base))
    }
  }
  const sidecars = setting(main, (json) => typeof json.vibe?.sidecarDir === "string" ? json.vibe.sidecarDir : undefined)
  return { roots, skip, home, hidden, sidecarDir: sidecars === undefined ? undefined : expand(sidecars.value, sidecars.base) }
}

// A module's native declaration (VIP-27): x.d.ts holding only the re-export
// of its sidecar that the compiler writes, in one of its three forms. It is an
// output like the sidecar; any other x.d.ts beside a module is a hand-written
// declaration, which the compiler refuses to overwrite, so it stays a change.
function isNativeDeclaration(path, specifier) {
  let text
  try {
    text = readFileSync(path, "utf8")
  } catch {
    return false
  }
  const quoted = `"${specifier}"`
  return text === `export * from ${quoted};\n` ||
    text === `export * from ${quoted};\nexport { default } from ${quoted};\n` ||
    text === `import vibe = require(${quoted});\nexport = vibe;\n`
}

// The VibeLang source extension whose native declaration path is at stem.d.ts,
// given whether stem plus an extension names a source file.
function nativeDeclarationOf(path, hasSource) {
  if (!path.endsWith(".d.ts") || /\.d\.[^./\\]+\.ts$/.test(path)) return false
  const stem = path.slice(0, -".d.ts".length)
  return [".vibe", ".vibex"].some((extension) => hasSource(stem, extension) &&
    isNativeDeclaration(path, "./" + basename(stem) + extension))
}

// A module body's declaration (VIP-40): x.vibe.<name>.d.ts beside x.vibe's
// sidecar, where <name> encodes the declared name as the compiler's output
// stem does. It is an output while x.vibe declares that body, as compiler
// discovery treats it; a file of that shape whose source declares no such
// body stays an input. sourceOf(path) maps the x.vibe path beside the file
// to the source file, or to undefined when there is none.
const bodyDeclarationName = /^(.+\.vibex?)\.((?:[a-z0-9_]|-[0-9a-f]+-)+)\.d\.ts$/
function isBodyDeclaration(path, sourceOf) {
  const match = bodyDeclarationName.exec(basename(path))
  if (!match) return false
  const source = sourceOf(join(dirname(path), match[1]))
  return source !== undefined && declaredBodies(source).has(match[2])
}

// The encoded names of the module declarations a .vibe file holds: module,
// a name on the same line, then {. The name's escapes are decoded first, as
// the compiler names a body by its decoded name.
const escape = String.raw`\\u[0-9a-fA-F]{4}|\\u\{[0-9a-fA-F]+\}`
const moduleDeclaration = new RegExp(String.raw`(?<![\p{ID_Continue}$.\\])module[^\S\r\n  ]+` +
  String.raw`((?:[\p{ID_Start}$_]|${escape})(?:[\p{ID_Continue}$‌‍]|${escape})*)\s*\{`, "gu")
function declaredBodies(source) {
  let text
  try {
    text = readFileSync(source, "utf8")
  } catch {
    return new Set()
  }
  const names = new Set()
  for (const [, written] of text.matchAll(moduleDeclaration)) {
    const name = written.replace(/\\u\{([0-9a-fA-F]+)\}|\\u([0-9a-fA-F]{4})/g, (_, long, short) => String.fromCodePoint(parseInt(long ?? short, 16)))
    names.add([...name].map((character) => /[a-z0-9_]/.test(character) ? character : `-${character.codePointAt(0).toString(16)}-`).join(""))
  }
  return names
}

// What a directory holds that could become part of a program: its source
// files and subdirectories, without the dotted names TypeScript's globs skip
// unless a pattern writes the dot (hidden).
const sourceName = /\.(?:[cm]?[jt]sx?|vibex?|json)$/i
// omitted names excluded child directories, such as outDir, so creating
// or removing one is no change.
function listing(path, omitted = [], hidden = false) {
  let entries
  try {
    entries = readdirSync(path, { withFileTypes: true })
  } catch {
    return { names: null, directories: [] }
  }
  const names = []
  const directories = []
  // A declaration sidecar beside its .vibe source is an output (VIP-27),
  // excluded from the program just as it is by the compiler's resolver, and
  // so are the source's native declaration and its bodies' declarations.
  // An orphan sidecar remains a TypeScript input.
  const sources = new Set(entries.filter((entry) => /\.vibex?$/.test(entry.name) &&
    (entry.isFile() || entry.isSymbolicLink() && statOf(join(path, entry.name))?.isFile())).map((entry) => entry.name))
  for (const entry of entries) {
    if (entry.name.startsWith(".") && !hidden) continue
    let directory = entry.isDirectory()
    if (entry.isSymbolicLink()) directory = statOf(join(path, entry.name))?.isDirectory() ?? false
    if (directory) {
      if (omitted.includes(entry.name)) continue
      names.push(`${entry.name}/`)
      directories.push(join(path, entry.name))
    } else if (sourceName.test(entry.name)) {
      if (/\.d\.vibex?\.ts$/.test(entry.name) && sources.has(entry.name.replace(/\.d\.(vibex?)\.ts$/, ".$1"))) continue
      if (nativeDeclarationOf(join(path, entry.name), (stem, extension) => sources.has(basename(stem) + extension))) continue
      if (isBodyDeclaration(join(path, entry.name), (source) => sources.has(basename(source)) ? source : undefined)) continue
      names.push(entry.name)
    }
  }
  return { names: digest(names.sort().join("\n")), directories: directories.sort() }
}

const ignoredDirectories = new Set(["node_modules", "bower_components", "jspm_packages"])

// An opt-in output tree can overlap inputs. Fingerprint genuine file names
// throughout each scanned root, omitting paired outputs and empty directories.
// This sees a new source even in a previously output-only directory, while
// creating a nested sidecar directory does not invalidate a successful compile.
function sidecarInputNames(root, { recursive, excluded, sidecarDir, home, hidden = false }) {
  if (!statOf(root)?.isDirectory()) return null
  const names = []
  const ancestors = new Set()
  let unreadable = false
  const mirroredSource = (stem, extension) => {
    if (statOf(stem + extension)?.isFile()) return true
    const mirrored = relative(sidecarDir, stem)
    if (mirrored === ".." || mirrored.startsWith(".." + sep) || isAbsolute(mirrored)) return false
    return statOf(join(home, mirrored + extension))?.isFile() ?? false
  }
  const sourceOf = (path) => {
    if (statOf(path)?.isFile()) return path
    const mirrored = relative(sidecarDir, path)
    if (mirrored === ".." || mirrored.startsWith(".." + sep) || isAbsolute(mirrored)) return undefined
    return statOf(join(home, mirrored))?.isFile() ? join(home, mirrored) : undefined
  }
  const paired = (path) => {
    if (nativeDeclarationOf(path, mirroredSource)) return true
    if (isBodyDeclaration(path, sourceOf)) return true
    const suffix = /\.d\.(vibex?)\.ts$/.exec(path)?.[0]
    if (!suffix) return false
    const extension = suffix.slice(2, -3)
    if (statOf(path.slice(0, -suffix.length) + extension)?.isFile()) return true
    const mirrored = relative(sidecarDir, path)
    if (mirrored === ".." || mirrored.startsWith(".." + sep) || isAbsolute(mirrored)) return false
    return statOf(join(home, mirrored.slice(0, -suffix.length) + extension))?.isFile() ?? false
  }
  const walk = (path, depth) => {
    if (excluded.includes(path)) return
    let canonical, entries
    try {
      canonical = realpathSync(path)
      if (ancestors.has(canonical)) return
      entries = readdirSync(path, { withFileTypes: true })
    } catch { unreadable = true; return }
    ancestors.add(canonical)
    for (const entry of entries) {
      if (entry.name.startsWith(".") && !hidden) continue
      const child = join(path, entry.name)
      const directory = entry.isDirectory() || entry.isSymbolicLink() && statOf(child)?.isDirectory()
      if (directory) {
        if (recursive && depth < 64 && !ignoredDirectories.has(entry.name)) walk(child, depth + 1)
      } else if (sourceName.test(entry.name) && (entry.isFile() || statOf(child)?.isFile()) && !paired(child)) names.push(child)
    }
    ancestors.delete(canonical)
  }
  walk(root, 0)
  return unreadable ? null : digest(names.sort().join("\n"))
}

// Records each scanned directory's stamp and listing before the compile, so a
// file added or removed while the compiler runs shows up as a change.
function snapshotDirectories(main) {
  const { roots, skip, home, hidden, sidecarDir } = scannedDirectories(main)
  if (sidecarDir !== undefined) return roots.map(({ path, recursive }) => {
    const options = { recursive, excluded: [...skip], sidecarDir, home, hidden }
    return [path, null, sidecarInputNames(path, options), [], options]
  })
  const records = new Map()
  const visit = (path, recursive, depth) => {
    if (records.has(path) || skip.has(path)) return
    const stat = statOf(path)
    const omitted = [...skip].filter((skipped) => dirname(skipped) === path).map((skipped) => basename(skipped))
    const { names, directories } = listing(path, omitted, hidden)
    records.set(path, [path, stat === undefined ? null : [stat.mtimeMs, stat.ino], names, omitted, undefined, hidden])
    if (!recursive || depth > 64) return
    for (const child of directories) if (!ignoredDirectories.has(basename(child))) visit(child, true, depth + 1)
  }
  for (const root of roots) visit(root.path, root.recursive, 0)
  return [...records.values()]
}

function directoryHolds([path, stamp, names, omitted = [], sidecarOptions, hidden = false]) {
  if (sidecarOptions) return sidecarInputNames(path, sidecarOptions) === names
  const stat = statOf(path)
  if (stat !== undefined && stamp !== null && stat.mtimeMs === stamp[0] && stat.ino === stamp[1]) return true
  return listing(path, omitted, hidden).names === names
}

const installFiles = [
  "pnpm-lock.yaml", "package-lock.json", "npm-shrinkwrap.json", "yarn.lock", "bun.lock", "bun.lockb",
  "node_modules/.modules.yaml", "node_modules/.pnpm/lock.yaml", "node_modules/.package-lock.json",
  "node_modules/.yarn-state.yml", "node_modules/.yarn-integrity"
]

// Lockfiles and package-manager state in the project's directory and above:
// an install, an upgrade, or a relinked workspace package rewrites one.
function snapshotInstalls(project) {
  const records = []
  for (let directory = dirname(project); ; directory = dirname(directory)) {
    for (const name of installFiles) {
      const path = join(directory, name)
      const stat = statOf(path)
      records.push({ path, stamp: stat === undefined ? null : stampOf(stat) })
    }
    if (dirname(directory) === directory) return records
  }
}

const installHolds = (record) => {
  const stat = statOf(record.path)
  if (stat === undefined || record.stamp === null) return stat === undefined && record.stamp === null
  return sameStamp(stampOf(stat), record.stamp, true)
}

// The nearest file called name at or above directory, or null. found memoizes
// one name's answers by directory.
function nearestFile(directory, name, found, missing) {
  if (found.has(directory)) return found.get(directory)
  const names = name === "tsconfig.json" ? ["vibe.config.json", "tsconfig.json", "jsconfig.json"] : [name]
  // Stop at the first match. Only missing candidates before it can change
  // which config wins, including those in a nearer directory.
  const candidate = names.map((name) => join(directory, name)).find((path) => {
    if (existsSync(path)) return true
    missing?.push({ path, stamp: null })
    return false
  })
  const result = candidate !== undefined ? candidate : dirname(directory) === directory ? null : nearestFile(dirname(directory), name, found, missing)
  found.set(directory, result)
  return result
}

/**
 * Opens the cache for one project's compile. Returns undefined when caching is
 * off; otherwise { file, lookup, begin, store }:
 *   lookup()                       { result } on a hit, else { miss: reason }
 *   begin()                        a snapshot of the inputs known before the compile
 *   store(snapshot, result, files) caches a successful compile and the files it read
 */
// The Node module format the nearest package.json above directory sets.
function packageModuleFormat(directory) {
  const manifest = nearestFile(directory, "package.json", new Map())
  if (manifest === null) return "commonjs"
  try {
    return JSON.parse(readFileSync(manifest, "utf8").replace(/^\uFEFF/, ""))?.type === "module" ? "module" : "commonjs"
  } catch {
    return "commonjs"
  }
}

// Records every package.json lookup from directory upward through the first
// existing manifest, including absent intermediate files so creating a closer
// package.json (for example with "type": "module") invalidates the entry.
function collectPackageChain(directory, packages, boundary) {
  const inside = (path) => {
    if (boundary === undefined) return true
    const rel = relative(boundary, path)
    return rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel)
  }
  for (let current = directory; ; current = dirname(current)) {
    const candidate = join(current, "package.json")
    if (existsSync(candidate)) {
      if (!packages.has(candidate)) packages.set(candidate, true)
      return
    }
    if (inside(candidate) && !packages.has(candidate)) packages.set(candidate, false)
    const parent = dirname(current)
    if (parent === current) return
  }
}

// Cross-process single-flight compile lock beside each cache entry. When
// multiple processes miss the same project cache at once (e.g. concurrent test
// workers on a cold cache), one process acquires `<entry>.lock`, compiles once,
// writes the cache atomically, and releases the lock; waiters sleep with short
// backoff, clean up stale locks from dead PIDs or >120s age, and read the
// freshly written cache entry instead of recompiling.
const lockStaleMs = 120_000
const lockMaxWaitMs = 180_000
const lockEmptyGraceMs = 500
const sleepView = new Int32Array(new SharedArrayBuffer(4))
const heldLocks = new Set()

function sleepSync(ms) {
  Atomics.wait(sleepView, 0, 0, ms)
}

function sleepAsync(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code === "EPERM"
  }
}

function isStaleLock(lockPath, now) {
  const stat = statOf(lockPath)
  if (stat === undefined) return { gone: true }
  let info
  try {
    const text = readFileSync(lockPath, "utf8").trim()
    if (text.length === 0) {
      return { stale: now - stat.mtimeMs > lockEmptyGraceMs, stat }
    }
    info = JSON.parse(text)
  } catch (error) {
    if (error?.code === "ENOENT") return { gone: true }
    return { stale: now - stat.mtimeMs > lockEmptyGraceMs, stat }
  }
  const ts = typeof info?.ts === "number" ? info.ts : stat.mtimeMs
  if (now - ts > lockStaleMs) return { stale: true, stat }
  if (typeof info?.pid === "number" && !isProcessAlive(info.pid)) return { stale: true, stat }
  return { stale: false, stat }
}

function clearStaleLock(lockPath, expectedStat) {
  const current = statOf(lockPath)
  if (current === undefined) return
  if (expectedStat !== undefined && (current.ino !== expectedStat.ino || current.mtimeMs !== expectedStat.mtimeMs)) return
  const displaced = `${lockPath}.stale.${process.pid}.${randomBytes(4).toString("hex")}`
  try {
    renameSync(lockPath, displaced)
  } catch {
    return
  }
  rmSync(displaced, { force: true })
}

export function projectCache({ project, root, compiler, cache, debug = () => {}, scope = "loader" }) {
  const location = cacheDirectory(cache)
  if (location === undefined) return undefined
  const moduleFormat = packageModuleFormat(dirname(project))
  const key = { project, root, scope, moduleFormat }
  const file = entryFile(location, key)
  const lockFile = `${file}.lock`

  function lookup() {
    const reason = unsafe(location)
    if (reason !== undefined) return { miss: reason }
    let entry
    try {
      entry = JSON.parse(readFileSync(file, "utf8"))
    } catch (error) {
      return { miss: error?.code === "ENOENT" ? "no entry" : "unreadable entry" }
    }
    try {
      return validate(entry)
    } catch {
      return { miss: "unreadable entry" }
    }
  }

  function validate(entry) {
    if (entry.format !== format || entry.version !== version || entry.project !== project || entry.root !== root || entry.scope !== scope || entry.moduleFormat !== moduleFormat) {
      return { miss: "entry for another version" }
    }
    const identity = compilerIdentity(compiler)
    const restamped = JSON.stringify(entry.compiler) !== JSON.stringify(identity)
    if (restamped) {
      const same = entry.compilerDigests !== undefined && entry.compiler.length === identity.length &&
        entry.compiler.every(([path], i) => path === identity[i][0]) &&
        JSON.stringify(entry.compilerDigests) === JSON.stringify(compilerDigests(identity))
      if (!same) return { miss: "compiler changed" }
    }
    const config = entry.configs.find((record) => !fileHolds(record))
    if (config) return { miss: `${config.path} changed` }
    const directory = entry.directories.find((record) => !directoryHolds(record))
    if (directory) return { miss: `${directory[0]} gained or lost a file` }
    const install = entry.installs.find((record) => !installHolds(record))
    if (install) return { miss: `${install.path} changed` }
    for (const list of [entry.packages, entry.files]) {
      const changed = list.find((record) => !fileHolds(record))
      if (changed) return { miss: `${changed.path} changed` }
    }
    if (restamped) restamp(entry, identity)
    const outputs = new Map()
    for (const { paths, code, map } of entry.outputs) {
      const output = { code, map }
      for (const path of paths) outputs.set(path, output)
    }
    return { result: { outputs, inputs: entry.inputs, files: entry.files.map((record) => record.path), errors: [], warnings: entry.warnings } }
  }

  // A hit whose compiler kept its bytes under a new stamp (a hard link from
  // another install, a chmod) records that stamp, so a later process checks
  // the compiler by stat instead of reading and hashing it again. A stamp too
  // recent to trust stays unrecorded, as in entryOf.
  function restamp(entry, identity) {
    const now = Date.now()
    if (identity.some(([, stamp]) => stamp !== null && racy({ mtimeMs: stamp[1], ctimeMs: stamp[2] }, now, false))) return
    const temporary = `${file}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`
    try {
      writeFileSync(temporary, JSON.stringify({ ...entry, compiler: identity }), { mode: 0o600 })
      renameSync(temporary, file)
    } catch (error) {
      rmSync(temporary, { force: true })
      debug(`not restamping ${project}: ${error.message}`)
    }
  }

  function begin() {
    const started = Date.now()
    try {
      const configs = readConfigs(project)
      const identity = compilerIdentity(compiler)
      return {
        started,
        compiler: identity,
        compilerDigests: compilerDigests(identity),
        configs: configs.files.map(snapshotFile),
        directories: snapshotDirectories(configs.main),
        installs: snapshotInstalls(project)
      }
    } catch (error) {
      debug(`not caching ${project}: ${error.message}`)
      return undefined
    }
  }

  function store(snapshot, result, files) {
    if (snapshot === undefined || result.errors.length) return
    try {
      write(snapshot, result, files)
    } catch (error) {
      debug(`not caching ${project}: ${error.message}`)
    }
  }

  function write(snapshot, result, files) {
    const built = entryOf({ project, root, snapshot, result, files, moduleFormat })
    if (built.reason !== undefined) return debug(`not caching ${project}: ${built.reason}`)
    const entry = { ...built.entry, scope }
    const temporary = `${file}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`
    try {
      prepare(location)
      writeFileSync(temporary, JSON.stringify(entry), { mode: 0o600 })
      renameSync(temporary, file)
    } catch (error) {
      rmSync(temporary, { force: true })
      debug(`not caching ${project}: ${error.message}`)
    }
  }

  function tryAcquireLock() {
    if (unsafe(location) !== undefined) return { bypass: true }
    try {
      prepare(location)
    } catch (error) {
      debug(`not locking ${project}: ${error.message}`)
      return { bypass: true }
    }
    try {
      const fd = openSync(lockFile, "wx", 0o600)
      try {
        writeFileSync(fd, JSON.stringify({ pid: process.pid, ts: Date.now() }))
      } finally {
        closeSync(fd)
      }
      heldLocks.add(lockFile)
      let released = false
      const release = () => {
        if (released) return
        released = true
        heldLocks.delete(lockFile)
        try { rmSync(lockFile, { force: true }) } catch {}
      }
      return { acquired: true, release }
    } catch (error) {
      if (error?.code === "EEXIST") return { busy: true }
      debug(`not locking ${project}: ${error.message}`)
      return { bypass: true }
    }
  }

  function acquireLock() {
    if (heldLocks.has(lockFile)) return { bypass: true, waited: false, release: () => {} }
    const deadline = Date.now() + lockMaxWaitMs
    let attempts = 0
    let waited = false
    for (;;) {
      const attempt = tryAcquireLock()
      if (attempt.acquired) return { acquired: true, waited, release: attempt.release }
      if (attempt.bypass) return { bypass: true, waited, release: () => {} }
      const now = Date.now()
      if (now >= deadline) {
        debug(`lock wait timed out for ${project}; compiling directly`)
        return { bypass: true, waited, release: () => {} }
      }
      const status = isStaleLock(lockFile, now)
      if (status.gone) {
        const hit = lookup()
        if (hit?.result) return { hit: hit.result, waited, release: () => {} }
        continue
      }
      if (status.stale) {
        clearStaleLock(lockFile, status.stat)
        continue
      }
      waited = true
      const delay = Math.min(250, Math.round(50 * Math.pow(1.5, attempts++)))
      sleepSync(delay)
      if (!existsSync(lockFile)) {
        const hit = lookup()
        if (hit?.result) return { hit: hit.result, waited, release: () => {} }
      }
    }
  }

  async function acquireLockAsync() {
    const deadline = Date.now() + lockMaxWaitMs
    let attempts = 0
    let waited = false
    for (;;) {
      const attempt = tryAcquireLock()
      if (attempt.acquired) return { acquired: true, waited, release: attempt.release }
      if (attempt.bypass) return { bypass: true, waited, release: () => {} }
      const now = Date.now()
      if (now >= deadline) {
        debug(`lock wait timed out for ${project}; compiling directly`)
        return { bypass: true, waited, release: () => {} }
      }
      const status = isStaleLock(lockFile, now)
      if (status.gone) {
        const hit = lookup()
        if (hit?.result) return { hit: hit.result, waited, release: () => {} }
        continue
      }
      if (status.stale) {
        clearStaleLock(lockFile, status.stat)
        continue
      }
      waited = true
      const delay = Math.min(250, Math.round(50 * Math.pow(1.5, attempts++)))
      await sleepAsync(delay)
      if (!existsSync(lockFile)) {
        const hit = lookup()
        if (hit?.result) return { hit: hit.result, waited, release: () => {} }
      }
    }
  }

  return { file, lockFile, lookup, begin, store, acquireLock, acquireLockAsync }
}

// A cache entry for a compile's result: the snapshot taken before the compile,
// and a record of each file it read, the package.json nearest each, and the
// tsconfigs that decide another package's .vibe source. Returns { entry }, or
// { reason } when a file changed during or too close to the compile.
function entryOf({ project, root, snapshot, result, files, hashDependencies = false, moduleFormat = packageModuleFormat(dirname(project)), packageBoundary = undefined }) {
  const changed = (path) => ({ reason: `${path} changed during or too close to the compile` })
  const records = []
  const packages = new Map()
  const checkedPackageDirs = new Set()
  const walkPackages = (dir) => {
    if (checkedPackageDirs.has(dir)) return
    checkedPackageDirs.add(dir)
    collectPackageChain(dir, packages, packageBoundary)
  }
  walkPackages(dirname(project))
  for (const path of files) {
    const record = recordFile(path, snapshot.started, hashDependencies)
    if (record === undefined) return changed(path)
    records.push(record)
    walkPackages(dirname(path))
  }
  for (const [path, present] of packages) {
    if (!present) {
      packages.set(path, { path, stamp: null })
      continue
    }
    const record = recordFile(path, snapshot.started, hashDependencies)
    if (record === undefined) return changed(path)
    packages.set(path, record)
  }
  // The checker gives a .vibe file of another package the settings of the
  // nearest tsconfig.json above it and what that extends (D297), so those
  // configs decide this compile too.
  const settings = new Map()
  const missingConfigs = []
  const nearestConfigs = new Map()
  for (const path of files) {
    if (!/\.vibex?$/.test(path)) continue
    const config = nearestFile(dirname(path), "tsconfig.json", nearestConfigs, missingConfigs)
    if (config === null || config === project || settings.has(config)) continue
    for (const file of readConfigs(config).files) if (!settings.has(file) && existsSync(file)) settings.set(file, undefined)
  }
  for (const path of settings.keys()) {
    const record = recordFile(path, snapshot.started, hashDependencies)
    if (record === undefined) return changed(path)
    settings.set(path, record)
  }
  const outputs = new Map()
  for (const [path, output] of result.outputs) {
    const existing = outputs.get(output)
    if (existing) existing.paths.push(path)
    else outputs.set(output, { paths: [path], code: output.code, map: output.map })
  }
  return {
    entry: {
      format, version, project, root, moduleFormat,
      compiler: snapshot.compiler,
      compilerDigests: snapshot.compilerDigests,
      configs: [...snapshot.configs, ...settings.values(), ...missingConfigs],
      directories: snapshot.directories,
      installs: snapshot.installs,
      packages: [...packages.values()],
      files: records,
      inputs: result.inputs,
      warnings: result.warnings,
      outputs: [...outputs.values()]
    }
  }
}

// Loader records (opencode cold start). A migrated package commits its
// emitted JavaScript under .vibelang/js/ for tools that load no VibeLang
// plugin, but a loader cannot run that JavaScript in place of the source:
// nothing proves it is what the current sources, configs, dependencies and
// compiler emit, and emit is type-directed. So every cold process compiled
// each workspace package it reached (opencode's CLI child: schema, server,
// protocol, ai and codemode, 7 to 13 s each on a 4-vCPU box).
//
// A loader record is a cache entry made portable and committed beside the
// project, at <project dir>/.vibelang/js/.loader/<tsconfig name>.json: the
// loader's own compile result, with every input known by its content alone.
// Paths are relative to the workspace (the nearest directory above the project
// with a lockfile), file stamps give way to digests (dependencies included),
// the compiler is the digest of the native binary, the installs are the
// workspace's lockfiles, and source maps leave out the source text, which the
// reader takes from the files it has just checked. On a cache miss a loader
// checks the record input by input; when every one holds it uses the recorded
// result and caches it as its own compile. A record that fails any check
// costs only the compile it would have saved.
// 2: relocate structured path fields only; format 1 rewrote program data.
// 3: preserve whether a directory listing includes hidden names.
const recordFormat = 3

// The text the compiler read from `path`, which is what a map's sourcesContent
// holds: its reader removes a BOM and decodes UTF-16.
function compilerText(path) {
  const bytes = readFileSync(path)
  if (bytes[0] === 0xFF && bytes[1] === 0xFE) return bytes.toString("utf16le", 2)
  if (bytes[0] === 0xFE && bytes[1] === 0xFF) return bytes.subarray(2, 2 + (bytes.length - 2 & ~1)).swap16().toString("utf16le")
  return bytes.toString("utf8").replace(/^\uFEFF/, "")
}
const lockfiles = installFiles.filter((name) => !name.includes("/"))

/** The loader record of a project. */
export const loaderRecordFile = (project) => join(dirname(project), ".vibelang", "js", ".loader", `${basename(project)}.json`)

// The directory a record's paths are relative to: the nearest one at or above
// the project's that holds a lockfile, else the project's own.
function workspaceOf(project) {
  for (let directory = dirname(project); ; directory = dirname(directory)) {
    if (lockfiles.some((name) => existsSync(join(directory, name)))) return directory
    if (dirname(directory) === directory) return dirname(project)
  }
}

// The file whose bytes decide what a compiler emits: the native binary that a
// launcher runs, else the compiler itself. Digests are kept per process.
const binaryDigests = new Map()
function binaryDigest(compiler) {
  let path = compiler
  try { path = realpathSync(compiler) } catch { /* a missing compiler has no digest */ }
  path = launcherBinary(path) ?? path
  const stat = statOf(path)
  if (stat === undefined) return null
  const known = binaryDigests.get(path)
  if (known !== undefined && sameStamp(known.stamp, stampOf(stat), false)) return known.digest
  const value = digest(readFileSync(path))
  binaryDigests.set(path, { stamp: stampOf(stat), digest: value })
  return value
}

const contentHolds = (record) => {
  const stat = statOf(record.path)
  if (record.hash === null) return stat === undefined
  if (stat === undefined || stat.size !== record.size) return false
  try {
    return digest(readFileSync(record.path)) === record.hash
  } catch {
    return false
  }
}

// Only these fields belong to the record's path schema. Program text,
// diagnostic messages, source-map names and other payloads stay byte-for-byte
// as emitted, even when they contain a checkout path or the old placeholder.
function recordPaths(entry, path) {
  const files = (records) => records.map((record) => ({ ...record, path: path(record.path) }))
  return {
    ...entry,
    project: path(entry.project),
    root: path(entry.root),
    configs: files(entry.configs),
    directories: entry.directories.map(([directory, stamp, names, omitted, options, hidden]) => [
      path(directory), stamp, names, omitted,
      options == null ? null : {
        ...options, excluded: options.excluded.map(path),
        sidecarDir: path(options.sidecarDir), home: path(options.home)
      },
      hidden
    ]),
    installs: files(entry.installs),
    packages: files(entry.packages),
    files: files(entry.files),
    inputs: entry.inputs.map(path),
    warnings: entry.warnings.map((warning) => warning.file === undefined ? warning : { ...warning, file: path(warning.file) }),
    outputs: entry.outputs.map((output) => ({
      ...output,
      paths: output.paths.map(path),
      map: output.map && {
        ...output.map,
        ...(output.map.file === undefined ? {} : { file: path(output.map.file) }),
        sources: output.map.sources.map(path)
      }
    }))
  }
}

/**
 * The loader record of one project's compile: { file, begin, write, lookup }.
 * `file` moves it from the committed location (loader-refresh.mjs).
 *   begin()                        a snapshot of the inputs known before the compile
 *   write(snapshot, result, files) writes the record of a compile with no error
 *   lookup()                       { result, files } when every input holds, else { miss: reason }
 */
export function loaderRecord({ project, root, compiler, file = loaderRecordFile(project) }) {

  function begin() {
    const configs = readConfigs(project)
    return {
      started: Date.now(),
      compiler: binaryDigest(compiler),
      configs: configs.files.map(snapshotFile),
      directories: snapshotDirectories(configs.main)
    }
  }

  function write(snapshot, result, files) {
    if (result.errors.length) throw new Error(`${project} did not compile; a record holds only a compile with no error`)
    const base = workspaceOf(project)
    const built = entryOf({ project, root, snapshot: { ...snapshot, compilerDigests: undefined, installs: [] }, result, files, hashDependencies: true, packageBoundary: base })
    if (built.reason !== undefined) throw new Error(`cannot record ${project}: ${built.reason}`)
    const content = (record) => record.stamp === null || record.hash === undefined
      ? { path: record.path, hash: null }
      : { path: record.path, size: record.stamp[0], hash: record.hash }
    const installs = []
    for (let directory = dirname(project); ; directory = dirname(directory)) {
      for (const name of lockfiles) installs.push(content(snapshotFile(join(directory, name))))
      if (directory === base || dirname(directory) === directory) break
    }
    const entry = {
      ...built.entry,
      compiler: snapshot.compiler,
      compilerDigests: undefined,
      configs: built.entry.configs.map(content),
      directories: built.entry.directories.map(([path, , ...listed]) => [path, null, ...listed]),
      installs,
      packages: built.entry.packages.map(content),
      files: built.entry.files.map(content),
      outputs: built.entry.outputs.map(({ paths, code, map }) =>
        ({ paths, code, map: map && { ...map, sourcesContent: undefined } }))
    }
    // A tagged relative path cannot collide with any string in user data.
    // Paths outside the workspace (for example a shared dependency install)
    // remain absolute and continue to refer to that same external input.
    const portable = recordPaths(entry, (path) => {
      if (!isAbsolute(path)) return path
      const local = relative(base, path)
      return local === ".." || local.startsWith(".." + sep) || isAbsolute(local)
        ? path : { relative: local.split(sep).join("/") }
    })
    const record = { format: recordFormat, base: relative(dirname(file), base).split(sep).join("/") || ".", entry: portable }
    mkdirSync(dirname(file), { recursive: true })
    const temporary = `${file}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`
    try {
      writeFileSync(temporary, JSON.stringify(record, null, 1) + "\n")
      renameSync(temporary, file)
    } catch (error) {
      rmSync(temporary, { force: true })
      throw error
    }
    return file
  }

  function lookup() {
    let record
    try {
      record = JSON.parse(readFileSync(file, "utf8"))
    } catch (error) {
      return { miss: error?.code === "ENOENT" ? "no record" : "unreadable record" }
    }
    try {
      return validate(record)
    } catch {
      return { miss: "unreadable record" }
    }
  }

  function validate(record) {
    if (record.format !== recordFormat || typeof record.base !== "string") return { miss: "record of another format" }
    const base = resolve(dirname(file), record.base)
    const entry = recordPaths(record.entry, (path) => typeof path === "string" ? path : resolve(base, path.relative))
    if (entry.format !== format || entry.version !== version) return { miss: "record of another version" }
    if (entry.project !== project || entry.root !== root || entry.moduleFormat !== packageModuleFormat(dirname(project))) return { miss: "record of another project" }
    if (entry.compiler !== binaryDigest(compiler)) return { miss: "record of another compiler" }
    const directory = entry.directories.find((record) => !directoryHolds(record))
    if (directory) return { miss: `${directory[0]} gained or lost a file` }
    for (const list of [entry.configs, entry.installs, entry.packages, entry.files]) {
      const changed = list.find((record) => !contentHolds(record))
      if (changed) return { miss: `${changed.path} changed` }
    }
    const outputs = new Map()
    for (const { paths, code, map } of entry.outputs) {
      if (map) map.sourcesContent = map.sources.map(compilerText)
      const output = { code, map }
      for (const path of paths) outputs.set(path, output)
    }
    const files = entry.files.map((record) => record.path)
    return { result: { outputs, inputs: entry.inputs, files, errors: [], warnings: entry.warnings }, files }
  }

  return { file, begin, write, lookup }
}
