// ReadRepo: acquire the repository into the run directory (after the guard), inventory its exported types, schemas,
// services and entry points, digest its test and source files, install its dependencies, and run its test command
// once as the baseline the PortSlice gate compares against. `.vibe` files are read with the compiler's own parser (`vibelang --estree`); `.ts` files
// with a line-oriented pass over `export` declarations.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, extname, join, relative, resolve, sep } from "node:path"
import { pathToFileURL } from "node:url"
import { isRepositoryUrl, refusal } from "./payload.mjs"
import { inSlice, KIT, plural, quote, sh, sha256, tail, writeJson, writeText } from "./run.mjs"

const SKIP = new Set(["node_modules", "dist", "build", "out", "coverage", "generated", "target", "vendor"])
export const SOURCE = /\.(?:[cm]?[jt]sx?|vibe)$/
export const TEST = /(?:\.(?:test|spec)\.(?:[cm]?[jt]sx?|vibe)$)|(?:(?:^|\/)(?:test|tests|__tests__)\/.+\.(?:[cm]?[jt]sx?|vibe)$)/
const slash = (path) => path.split(sep).join("/")

/** Repository-relative paths of every file outside dependency, build and dot directories, sorted. */
export function listFiles(root) {
  const out = []
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".") || SKIP.has(entry.name)) continue
      const path = join(dir, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (entry.isFile()) out.push(slash(relative(root, path)))
    }
  }
  walk(root)
  return out.sort()
}

/** Every package.json of the repository (dependency directories excluded), parsed, for the guard. */
export function manifests(root, files = listFiles(root)) {
  return files.filter((f) => f === "package.json" || f.endsWith("/package.json")).map((path) => {
    try {
      return { path, manifest: JSON.parse(readFileSync(join(root, path), "utf8")) }
    } catch {
      return { path, manifest: undefined }
    }
  })
}

const DECLARATION = /^export\s+(?:declare\s+)?(?:default\s+)?(?:abstract\s+)?(?:async\s+)?(interface|type|class|enum|const|let|var|function\*?|namespace)\s+([A-Za-z_$][\w$]*)(.*)$/

function tsKind(keyword, rest) {
  if (keyword === "interface" || keyword === "type") return "type"
  if (keyword === "enum") return "enum"
  if (keyword.startsWith("function")) return "function"
  if (keyword === "class") {
    if (/extends\s+(?:Context\.(?:Tag|Service)|Effect\.Service|ServiceMap\.Service)\b/.test(rest)) return "service"
    if (/extends\s+(?:Schema\.TaggedError|Data\.TaggedError|Error)\b/.test(rest)) return "error"
    return "class"
  }
  if (keyword === "namespace") return "namespace"
  if (/=\s*(?:Schema\.|z\.object\(|t\.type\()/.test(rest)) return "schema"
  if (/=\s*Context\.(?:GenericTag|Tag|Service)\b/.test(rest)) return "service"
  return "value"
}

/** Exported declarations of a TypeScript or JavaScript file, by a pass over top-level `export` lines. */
export function tsExports(file, text) {
  const out = []
  text.split("\n").forEach((line, index) => {
    const m = DECLARATION.exec(line)
    if (m) out.push({ file, name: m[2], kind: tsKind(m[1], m[3]), line: index + 1 })
  })
  return out
}

/** The compiler binary through the kit's install (vibelang/binary from packages/lang-cli), or why it is missing. */
export async function compilerBinary() {
  try {
    const binary = createRequire(join(KIT.modules, "..", "package.json")).resolve("vibelang/binary")
    const { findBinary } = await import(pathToFileURL(binary).href)
    return { binary: process.env.VIBELANG_BINARY || findBinary() }
  } catch (error) {
    return { missing: error instanceof Error ? error.message.split("\n")[0] : String(error) }
  }
}

const VIBE_KIND = [[/^schema\b/, "schema"], [/^service\b/, "service"], [/^error\b/, "error"], [/^(?:interface|type)\b/, "type"],
  [/^(?:effect\s+)?(?:async\s+)?function\b/, "function"], [/^(?:const|let|var)\b/, "value"], [/^(?:abstract\s+)?class\b/, "class"], [/^enum\b/, "enum"]]

/** Exported declarations of a `.vibe` file, from the compiler's ESTree (`vibelang --estree`, source on stdin). */
export async function vibeExports(binary, root, file) {
  const text = readFileSync(join(root, file), "utf8")
  const result = await sh(`${quote(binary)} --estree ${quote(file)}`, { cwd: root, input: text })
  if (result.code !== 0) return { error: tail(result.stdout + result.stderr, 3) }
  const lineOf = (offset) => text.slice(0, offset).split("\n").length
  const out = []
  for (const node of JSON.parse(result.stdout).ast.body) {
    if (node.type !== "ExportNamedDeclaration" || !node.declaration) continue
    const declared = text.slice(node.range[0], node.range[1]).replace(/^export\s+(?:declare\s+)?(?:default\s+)?/, "")
    const kind = VIBE_KIND.find(([re]) => re.test(declared))?.[1] ?? "value"
    const d = node.declaration
    const names = d.id?.name ? [d.id.name] : (d.declarations ?? []).map((v) => v.id?.name).filter(Boolean)
    for (const name of names) out.push({ file, name, kind, line: lineOf(node.range[0]) })
  }
  return { exports: out }
}

/** Entry points named by a package.json: main, module, bin, exports (every string leaf) and the start script. */
export function entryPoints(path, manifest) {
  const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/") + 1) : ""
  const out = []
  const add = (kind, target) => typeof target === "string" && out.push({ manifest: path, kind, target: dir + target.replace(/^\.\//, "") })
  add("main", manifest.main)
  add("module", manifest.module)
  if (typeof manifest.bin === "string") add("bin", manifest.bin)
  else for (const target of Object.values(manifest.bin ?? {})) add("bin", target)
  const leaves = (value) => typeof value === "string" ? [value] : value && typeof value === "object" ? Object.values(value).flatMap(leaves) : []
  for (const target of leaves(manifest.exports)) add("exports", target)
  if (typeof manifest.scripts?.start === "string") out.push({ manifest: path, kind: "start", target: manifest.scripts.start })
  return out
}

/** Copies a local directory or clones a URL into `dest`. The URL guard runs before anything is fetched. */
async function acquire(repository, dest, log) {
  rmSync(dest, { recursive: true, force: true })
  if (!isRepositoryUrl(repository) && existsSync(repository)) {
    cpSync(resolve(repository), dest, { recursive: true, filter: (src) => !/(^|[/\\])(node_modules|\.git|\.jj)$/.test(src) })
    return "copied"
  }
  if (!isRepositoryUrl(repository)) throw new Error(`repository is neither a URL nor a directory: ${repository}`)
  const cloned = await sh(`git clone --depth 1 -- ${quote(repository)} ${quote(dest)}`, { env: { GIT_TERMINAL_PROMPT: "0" } })
  writeText(log, cloned.stdout + cloned.stderr)
  if (cloned.code !== 0) throw new Error(`git clone exited ${cloned.code}: ${tail(cloned.stderr, 3)}`)
  return "cloned"
}

/**
 * The command that installs a repository's dependencies, picked by its lockfile (bun, pnpm, yarn, npm ci; npm install
 * without one), or undefined when its root package.json declares no dependency. Lifecycle scripts are not run.
 */
export function installCommand(root) {
  let manifest
  try {
    manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
  } catch {
    return undefined
  }
  const declares = ["dependencies", "devDependencies", "optionalDependencies"].some((k) => Object.keys(manifest?.[k] ?? {}).length > 0) || manifest?.workspaces !== undefined
  if (!declares) return undefined
  const has = (file) => existsSync(join(root, file))
  if (has("bun.lock") || has("bun.lockb")) return "bun install --frozen-lockfile --ignore-scripts"
  if (has("pnpm-lock.yaml")) return "pnpm install --frozen-lockfile --ignore-scripts"
  if (has("yarn.lock")) return has(".yarnrc.yml") ? "yarn install --immutable --mode=skip-build" : "yarn install --frozen-lockfile --ignore-scripts"
  if (has("package-lock.json") || has("npm-shrinkwrap.json")) return "npm ci --ignore-scripts --no-audit --no-fund"
  return "npm install --ignore-scripts --no-audit --no-fund"
}

export async function readRepo(payload, options, p) {
  const refused = refusal({ repository: payload.repository }, options.sandbox)
  if (refused) throw new Error(refused)
  const how = await acquire(payload.repository, p.repo, p.log("clone"))
  const files = listFiles(p.repo)
  const found = manifests(p.repo, files)
  const refusedManifest = refusal({ repository: payload.repository, manifests: found }, options.sandbox)
  if (refusedManifest) {
    rmSync(p.repo, { recursive: true, force: true })
    throw new Error(refusedManifest)
  }

  const exports = [], unread = []
  const vibe = files.filter((f) => f.endsWith(".vibe") && !TEST.test(f))
  const compiler = vibe.length ? await compilerBinary() : { binary: undefined }
  for (const file of files.filter((f) => SOURCE.test(f) && !TEST.test(f) && !f.endsWith(".d.ts"))) {
    if (extname(file) === ".vibe") {
      if (!compiler.binary) {
        unread.push({ file, reason: `no compiler: ${compiler.missing}` })
        continue
      }
      const read = await vibeExports(compiler.binary, p.repo, file)
      if (read.error) unread.push({ file, reason: read.error })
      else exports.push(...read.exports)
    } else exports.push(...tsExports(file, readFileSync(join(p.repo, file), "utf8")))
  }
  const tests = files.filter((f) => TEST.test(f)).map((file) => ({ file, sha256: sha256(readFileSync(join(p.repo, file), "utf8")) }))
  const entries = found.filter((m) => m.manifest).flatMap((m) => entryPoints(m.path, m.manifest))

  const sources = files.filter((f) => SOURCE.test(f) && !TEST.test(f)).map((file) => ({ file, sha256: sha256(readFileSync(join(p.repo, file), "utf8")) }))

  // Every source file as it is before the port: the report shows the slice's from here, and diffs any source file
  // the port changed or removed (inside the slice or not) against its copy here.
  const sliceFiles = [...new Set(inSlice(payload.slice, exports).map((e) => e.file))].slice(0, 20)
  rmSync(p.before, { recursive: true, force: true })
  for (const { file } of sources) {
    mkdirSync(dirname(join(p.before, file)), { recursive: true })
    cpSync(join(p.repo, file), join(p.before, file))
  }

  // The dependencies, before the baseline: a repository's test command (vitest, jest, ...) needs them.
  const install = installCommand(p.repo)
  if (install) {
    const installed = await sh(install, { cwd: p.repo })
    writeText(p.log("install"), `$ ${install}\nexit ${installed.code}\n${installed.stdout}${installed.stderr}`)
    if (installed.code !== 0) {
      writeJson(p.inventory, { repository: payload.repository, acquired: how, files: files.length, install: { command: install, exit: installed.code } })
      throw new Error(`\`${install}\` exited ${installed.code}, so the test command cannot run: ${tail(installed.stdout + installed.stderr, 5)}`)
    }
  }

  const baseline = await sh(payload.testCommand, { cwd: p.repo })
  writeText(p.log("baseline-test"), `$ ${payload.testCommand}\nexit ${baseline.code}\n${baseline.stdout}${baseline.stderr}`)
  const count = (kind) => exports.filter((e) => e.kind === kind).length
  const inventory = {
    repository: payload.repository,
    acquired: how,
    files: files.length,
    exports,
    counts: Object.fromEntries(["type", "schema", "service", "error", "function", "class", "value", "enum"].map((k) => [k, count(k)])),
    entryPoints: entries,
    tests,
    sources,
    slice: { name: payload.slice, files: sliceFiles },
    unread,
    parsers: { vibe: vibe.length ? (compiler.binary ? "vibelang --estree" : "unavailable") : "no .vibe files", ts: "export-line pass" },
    install: install ? { command: install, exit: 0 } : { command: null, reason: "the root package.json declares no dependency" },
    baseline: { command: payload.testCommand, exit: baseline.code },
  }
  writeJson(p.inventory, inventory)
  if (baseline.code !== 0) throw new Error(`the test command fails before any change (exit ${baseline.code}); the PortSlice gate needs it green: ${tail(baseline.stdout + baseline.stderr, 5)}`)
  return {
    summary: `${how} ${files.length} files: ${plural(count("type"), "type")}, ${plural(count("schema"), "schema")}, ${plural(count("service"), "service")}, ${plural(entries.length, "entry point")}, ${plural(tests.length, "test file")}; ${install ? `\`${install}\` exit 0; ` : ""}baseline \`${payload.testCommand}\` exit 0`,
    files: files.length,
    exports: exports.length,
    tests: tests.length,
  }
}
