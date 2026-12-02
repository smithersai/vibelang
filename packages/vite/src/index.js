import { clientUrls, moduleUrls } from "./url-output.js"
import { relativeOutput } from "./relative-output.js"
import { checkPlatform, compilerParser, hasWorkerImports, workerEntryCode, workerEntryId, workerEntryPlatform, workerOutput } from "./worker-output.js"
import { aliasImport, forgetPaths } from "./paths-imports.js"
import { extensionlessImport, namesExistingFile } from "./relative-imports.js"
import { existsSync, readFileSync, realpathSync } from "node:fs"
import { createRequire } from "node:module"
import { isVibeLangFile } from "./vibe-directive.js"
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

// Vite's default resolve.extensions, which a config that sets none uses.
const viteExtensions = [".mjs", ".js", ".mts", ".ts", ".jsx", ".tsx", ".json"]

// Preserve the host's native defaults when the user supplied no conditions.
// Vite concatenates arrays returned by config hooks with the user's arrays.
// Vitest's defaults leave out `module` (its getDefaultServerConditions): it
// passes its server conditions to the Node processes that run tests as
// --conditions, and a package's `module` export is often bundler-only ESM.
// Vite's own, `module` included, made Node load @opentelemetry/api's build/esm
// in integration tests. Vitest sets VITEST before it loads the config.
function sourceConditionConfig(config) {
  const condition = "vibelang-source"
  const conditions = (current, defaults) => current?.includes(condition) ? {} : { conditions: [...(current ? [] : defaults), condition] }
  const vitest = process.env.VITEST === "true" && !config.test?.browser?.enabled
  return {
    resolve: conditions(config.resolve?.conditions, vitest ? ["node", "development|production"] : ["module", "browser", "development|production"]),
    ssr: { resolve: conditions(config.ssr?.resolve?.conditions, vitest ? ["node", "development|production"] : ["module", "node", "development|production"]) }
  }
}

const cleanId = (id) => id.split("?")[0]

// VIP-59: an eval file (*.eval.vibe, *.eval.vibex) is run by `vibelang eval`
// and never bundled into an application. An eval file may be an entry, and
// may import another eval file; any other importer is refused. The pattern
// also matches a served .vibex.jsx id and a module declaration's output.
const isEvalId = (id) => /\.eval\.vibex?(?:\.[^/\\]*)?$/.test(cleanId(id))
function refuseEvalImport(resolved, source, importer) {
  if (!importer || isEvalId(importer)) return resolved
  const original = cleanId(source)
  const id = typeof resolved === "string" ? resolved : resolved?.id ??
    // An import the host resolves itself, such as ./greet.eval.vibe by its full name.
    (isAbsolute(original) ? original : original.startsWith(".") ? resolve(dirname(cleanId(importer)), original) : undefined)
  if (id === undefined || !isEvalId(id)) return resolved
  throw new Error(`vibelang: ${cleanId(importer)} imports the eval file ${cleanId(id)}. ` +
    "An eval file (*.eval.vibe, *.eval.vibex) is run by `vibelang eval` and is never bundled into an application (VIP-59). " +
    "Move the code both files need into a module that is not an eval file, and import that.")
}

// Emitted relative imports are URLs; bundler hooks resolve filesystem names.
// Decode once so a literal percent sequence retains its filename spelling.
function outputPath(source, importer, written) {
  if (!importer || !isCompiled(cleanId(importer)) || !source.startsWith(".") || !/\.jsx?$/.test(source)) return source
  let decoded
  try { decoded = decodeURIComponent(source) } catch { return source }
  if (decoded === source) return source
  // Authored .js imports retain TypeScript's literal filename spelling,
  // including when only a declaration file exists for the runtime module.
  if (written(source, importer)) return source
  return decoded
}

const isSource = isVibeLangFile
// A JSX-shaped id lets the framework's ordinary JSX filter see compiler output.
function jsxSource(file) {
  if (file.endsWith(".vibex.jsx") && !existsSync(file) && existsSync(file.slice(0, -4))) return file.slice(0, -4)
}
const sourceFile = (file) => jsxSource(file) ?? file
// The file a served id stands for. A bare import resolves from its importer's
// directory only when the importer exists on disk; otherwise Vite resolves it
// from its root, which may be another package (as for a .tsx twin, it must not).
function importerOnDisk(importer) {
  const file = cleanId(importer)
  if (existsSync(file)) return importer
  const source = jsxSource(file) ?? (isModuleOutput(file) ? moduleOutputSource.exec(file)[1] : undefined)
  return source === undefined ? importer : source + importer.slice(file.length)
}
const servedId = (file) => file.endsWith(".vibex") ? file + ".jsx" : file

// Vite's own module queries: ?import on a JavaScript import of a non-JS
// extension, ?v= and ?t= for versioning and hot updates, and the worker
// entry's ?worker_file&type=. An id that carries only these is the module
// itself. Any other query, such as x.vibe?highlighted or ?raw, names a
// resource another plugin (or Vite) loads from the same source. Vite's
// TypeScript transform rewrites the code that loader supplied, so such a
// resource keeps its content; this plugin compiles the .vibe source itself,
// so it leaves those ids alone instead of replacing the loaded module.
const viteQueries = new Set(["import", "v", "t", "worker_file", "type"])
function isModuleId(id) {
  const query = id.indexOf("?")
  if (query < 0) return true
  for (const key of new URLSearchParams(id.slice(query + 1)).keys()) {
    if (!viteQueries.has(key)) return false
  }
  return true
}
const slash = (path) => path.replaceAll("\\", "/")

// A module declaration of main.vibe compiles to main.vibe.text.js beside it
// (D403), and one in a .vibex file to .jsx under preserved JSX. Neither is on
// disk: the project's compile serves it. The pattern is vibelang/project's
// moduleDeclarationSource.
const moduleOutputSource = /^(.+\.vibex?)\.[^./\\]+\.jsx?$/
function isModuleOutput(path) {
  const source = moduleOutputSource.exec(path)?.[1]
  return source !== undefined && !existsSync(path) && existsSync(source)
}
// A module whose JavaScript the plugin compiles: a .vibe module or one of its module declarations.
const isCompiled = (path) => isSource(sourceFile(path)) || isModuleOutput(path)

// A directory's config, in VIP-30's order: vibe.config.json, then
// tsconfig.json, then jsconfig.json.
const configNames = ["vibe.config.json", "tsconfig.json", "jsconfig.json"]
const directoryConfig = (directory) => configNames.map((name) => join(directory, name)).find((path) => existsSync(path))

// The config nearest above directory, whose paths apply to its modules.
const configs = new Map()
function nearestConfig(directory) {
  if (!configs.has(directory)) {
    const own = directoryConfig(directory)
    const parent = dirname(directory)
    configs.set(directory, own ?? (parent === directory ? undefined : nearestConfig(parent)))
  }
  return configs.get(directory)
}
function forgetConfigCaches() {
  configs.clear()
  forgetPaths()
}

// The compiler writes this declaration beside its owning source while serving
// JavaScript. It is output, not a new input that should invalidate that compile.
// A hand-written declaration without a companion remains a TypeScript input.
function isGeneratedDeclaration(path) {
  for (const extension of [".vibe", ".vibex"]) {
    const suffix = ".d" + extension + ".ts"
    if (path.endsWith(suffix) && existsSync(path.slice(0, -suffix.length) + extension)) return true
    // The module's native declaration x.d.ts, which re-exports its sidecar
    // (VIP-27); a hand-written x.d.ts stays an input.
    if (path.endsWith(".d.ts") && !/\.d\.[^./\\]+\.ts$/.test(path) && existsSync(path.slice(0, -".d.ts".length) + extension) &&
        isNativeDeclaration(path, "./" + basename(path.slice(0, -".d.ts".length)) + extension)) return true
  }
  return false
}

function isNativeDeclaration(path, specifier) {
  let text
  try { text = readFileSync(path, "utf8") } catch { return false }
  const quoted = `"${specifier}"`
  return text === `export * from ${quoted};\n` ||
    text === `export * from ${quoted};\nexport { default } from ${quoted};\n` ||
    text === `import vibe = require(${quoted});\nexport = vibe;\n`
}

// cache.mjs writes JSON entries named by 32 base64url characters in the configured
// cache directory. Those outputs can be inside Vite's watched root without
// becoming project inputs; invalidating them would discard live SSR maps.
function isCompilerCacheEntry(file) {
  const directory = process.env.VIBELANG_CACHE_DIR
  return Boolean(directory) && dirname(resolve(file)) === resolve(directory) &&
    /^[A-Za-z0-9_-]{32}\.json$/.test(basename(file))
}

// Keep TypeScript's source priority when the bundler cannot find .vibe.
function extensionlessVibe(directory, specifier) {
  const source = extensionlessImport(directory, specifier)
  return source && isSource(source) ? source : undefined
}

// The compile backend is the vibelang package's own: the project's install
// first, so it matches the compiler that runs, else the one beside this plugin.
async function loadBackend(root) {
  for (const base of [join(root, "package.json"), fileURLToPath(import.meta.url)]) {
    let path
    try {
      path = createRequire(base).resolve("vibelang/project")
    } catch {
      continue
    }
    return { ...(await import(pathToFileURL(path).href)), backendPath: path }
  }
  throw new Error("vibelang-vite needs the vibelang package: npm install --save-dev vibelang")
}

// The absolute path of a vibelang module, so a process started in any
// directory finds it.
function vibelangModule(root, name) {
  for (const base of [join(root, "package.json"), fileURLToPath(import.meta.url)]) {
    try {
      return createRequire(base).resolve(name)
    } catch {
      continue
    }
  }
  throw new Error("vibelang-vite's register option needs the vibelang package: npm install --save-dev vibelang")
}

// Adds flag to the variable name of the tests' environment, keeping what the
// config or the environment already sets; undefined when it is already there.
function withOption(env, name, flag) {
  const inherited = env?.[name] ?? process.env[name] ?? ""
  return inherited.includes(flag) ? undefined : [inherited, flag].filter(Boolean).join(" ")
}

// VIBELANG_VITE_DEBUG=1 traces whole-project compiles and invalidations.
const debug = process.env.VIBELANG_VITE_DEBUG ? (text) => console.error(`vibelang-vite: ${text}`) : () => {}

// Vite pre-bundles the bare imports its dependency scan finds before the first
// request. An import found later, on a request, makes Vite optimize again and
// reload the page, which can fail a browser test running on it. The scan
// (Vite's src/node/optimizer/scan.ts: esbuild on Vite 7, Rolldown on Vite 8)
// resolves through the plugins' resolveId but runs no plugin's load or
// transform, and it follows only a module that is JavaScript, HTML or has an
// extension in optimizeDeps.extensions. The plugins in
// optimizeDeps.esbuildOptions (Vite 7) or optimizeDeps.rolldownOptions (Vite 8,
// whose plugin context has meta.rolldownVersion) run before the scanner's own.
// A .vibe module's source names none of the imports its JavaScript adds, such
// as effect/Schema for a schema, so the scan reads that JavaScript.
// A module declaration of a .vibex file outputs .jsx under preserved JSX, as in
// isModuleOutput; without it the scanner reads the absent file and fails.
const scannedId = /\.(?:vibex?(?:\.jsx|\.[^./\\]+\.jsx?)?|tsx?|[cm]ts)$/
function scanConfig(config, meta, load) {
  const extensions = [".vibe", ".vibex"].filter(extension => !config.optimizeDeps?.extensions?.includes(extension))
  const scan = async (file) => isCompiled(file) ? load(file) : undefined
  if (meta?.rolldownVersion) {
    return { extensions, rolldownOptions: { plugins: [{ name: "vibelang:scan", load: { filter: { id: scannedId },
      async handler(id) { const code = await scan(cleanId(id)); return code === undefined ? undefined : { code, moduleType: /\.(?:vibex|tsx)/.test(cleanId(id)) ? "jsx" : "js" } } } }] } }
  }
  return { extensions, esbuildOptions: { plugins: [{ name: "vibelang:scan", setup(build) {
    build.onLoad({ filter: scannedId }, async ({ path }) => {
      const contents = await scan(path)
      return contents === undefined ? undefined : { contents, loader: /\.(?:vibex|tsx)/.test(path) ? "jsx" : "js" }
    })
  } }] } }
}

// Main and worker bundles create separate plugin instances in one Vite
// process. Share their whole-project compiles while any instance uses them.
// Backend identity keeps different installed compiler packages independent.
const sharedProjects = new WeakMap()
let nextManager = 0
async function acquireProjects(backend, options) {
  let managers = sharedProjects.get(backend)
  if (!managers) sharedProjects.set(backend, managers = new Map())
  const key = JSON.stringify([options.root, options.project, options.compiler])
  let entry
  while ((entry = managers.get(key))?.closing) await entry.closing
  if (!entry) {
    const id = ++nextManager
    entry = { id, users: 0, projects: backend.projects({ preserveJsx: "react",
      ...options, debug: text => debug(`manager ${id}: ${text}`)
    }) }
    managers.set(key, entry)
  }
  entry.users++
  debug(`manager ${entry.id}: acquire, ${entry.users} consumers`)
  let released = false, closing
  return {
    ...entry.projects,
    close() {
      if (released) return closing
      released = true
      entry.users--
      debug(`manager ${entry.id}: release, ${entry.users} consumers`)
      if (entry.users === 0) {
        closing = entry.closing = Promise.resolve().then(() => entry.projects.close()).finally(() => {
          if (managers.get(key) === entry) managers.delete(key)
        })
      }
      return closing
    }
  }
}

/** @param {import('./index.d.ts').VibeLangOptions} options */
export default function vibelang(options = {}) {
  checkPlatform(options.workerPlatform, "vibelang-vite")
  let root, project, logger, backend, modules, current, closing, serving, clientGraph
  let urlBase = "/"
  const urlVersions = new Map()
  // Worker entry chunks a server build emitted; resolveFileUrl places them.
  const serverWorkers = new Set()
  const rewrittenUrls = new WeakSet()

  // One compile per tsconfig: the project for root's modules, and each
  // workspace package's own for modules outside root.
  function loaded() {
    modules ??= Promise.resolve(closing).then(() => loadBackend(root)).then(async (value) => {
      backend = value
      current = await acquireProjects(backend, { root, project, compiler: compilerPath(), debug })
      return current
    })
    return modules
  }

  // The compiler: the compiler option, VIBELANG_BINARY, or root's vibelang
  // install; else the vibelang package whose backend loaded, beside this
  // plugin, as vibelang-unplugin does. A root without its own install, such
  // as an app in a monorepo, still compiles.
  function compilerPath() {
    try {
      return backend.findCompiler(root, options.compiler)
    } catch {
      return join(dirname(backend.backendPath), "bin/vibelang")
    }
  }

  const contractFiles = new Map()
  function contractPaths(file) {
    const paths = [slash(resolve(file))]
    try { paths.push(slash(realpathSync(file))) } catch {}
    return paths
  }
  function rememberContracts(result) {
    const previous = contractFiles.get(result.project)
    const failed = Boolean(result.errors?.length || result.error)
    if (previous && previous.inputs === result.inputs) {
      previous.failed ||= failed
      return
    }
    contractFiles.set(result.project, {
      inputs: result.inputs,
      paths: new Set((result.inputs ?? []).flatMap(contractPaths)),
      failed
    })
  }

  const writtenImports = new Map()
  function writtenOutput(source, importer) {
    const file = sourceFile(cleanId(importer))
    const selected = current?.projectOf?.(file) ?? backend.nearestProject(file) ?? project
    const canonical = path => { try { return realpathSync(path) } catch { return resolve(path) } }
    const from = canonical(file)
    const text = readFileSync(file, "utf8")
    let entry = writtenImports.get(from)
    if (entry?.project !== selected || entry.text !== text) {
      const result = backend.projectImports({ root: backend.packageRoot(selected), project: selected, compiler: compilerPath() })
      entry = { project: selected, text, imports: new Set(result.imports.filter(item => canonical(item.importer) === from).map(item => cleanId(item.specifier))) }
      writtenImports.set(from, entry)
    }
    const written = entry.imports.has(source)
    debug(`relative output name from ${file}: ${written ? "written import" : "rewritten import"}`)
    return written
  }

  function projectConfig(importerFile) {
    const selected = current?.projectOf?.(importerFile)
    if (selected) return selected
    if (project && root) {
      const path = relative(root, importerFile)
      if (!path.startsWith("..") && !isAbsolute(path)) {
        for (let directory = dirname(importerFile); directory !== root && dirname(directory) !== directory; directory = dirname(directory)) {
          const own = directoryConfig(directory)
          if (own !== undefined) return own
          if (existsSync(join(directory, "package.json"))) return project
        }
        return project
      }
    }
    return backend?.nearestProject?.(importerFile) ?? nearestConfig(dirname(importerFile)) ?? project
  }

  function close() {
    forgetConfigCaches()
    writtenImports.clear()
    urlVersions.clear()
    contractFiles.clear()
    const pending = modules
    modules = undefined
    current = undefined
    const work = Promise.resolve(closing).then(async () => {
      // A backend that failed to load failed its build already; it has nothing to close.
      const projects = await pending?.catch(() => undefined)
      await projects?.close()
    })
    closing = work
    return work
  }

  // The JavaScript the scan reads. A module that does not compile scans as
  // empty, as Vite's scanner treats a file it cannot read; its request reports
  // the diagnostics.
  async function scanned(file) {
    try {
      const { code } = await loadModule(sourceFile(file))
      return code ?? ""
    } catch {
      return ""
    }
  }

  // The names compiled modules wrote for TypeScript modules they emit as .js:
  // file -> Map(./dep.js -> ./dep.ts). Filled as each module loads.
  const writtenNames = new Map()
  async function loadModule(file) {
    const result = await (await loaded()).load(file, { projectWarnings: "once" })
    rememberContracts(result)
    const output = relativeOutput(result, file, backend, compilerPath, debug)
    if (output.writtenImports?.size) writtenNames.set(file, output.writtenImports)
    else writtenNames.delete(file)
    return output
  }

  // VIP-57: the platform whose worker runner a worker entry starts. A server
  // environment (SSR, Vitest's Node tests) runs on Node; any other on a browser.
  function workerPlatform(context, loadOptions) {
    if (options.workerPlatform) return options.workerPlatform
    const consumer = context.environment?.config.consumer ?? (loadOptions?.ssr ? "server" : "client")
    return consumer === "server" ? "node" : "browser"
  }

  // A worker import's new URL argument. A build emits the worker entry as its
  // own chunk of this build, so it needs no worker.plugins; the dev server
  // serves the entry by its URL. Vite's module runner executes server modules
  // without serving them to threads, so there the runtime's own entry starts
  // the worker module from its source file, which needs a .vibe loader in the
  // thread, such as NODE_OPTIONS=--import=vibelang/register.
  function workerUrl(context, loadOptions, module) {
    const platform = workerPlatform(context, loadOptions)
    const consumer = context.environment?.config.consumer ?? (loadOptions?.ssr ? "server" : "client")
    if (!serving) {
      const name = basename(module).replace(/\.vibex?$/, "") + ".worker"
      const reference = context.emitFile({ type: "chunk", id: workerEntryId(slash(module), platform), name })
      if (consumer === "server") serverWorkers.add(reference)
      // Vite renders the file URL under its base, such as /assets/x.js, which
      // the importing module's URL resolves.
      return { code: `new URL(import.meta.ROLLUP_FILE_URL_${reference}, import.meta.url)` }
    }
    if (consumer === "server") return { code: `new URL(${JSON.stringify(pathToFileURL(module).href)})`, entry: false }
    const inRoot = relative(root, module)
    const path = !inRoot.startsWith("..") && !isAbsolute(inRoot) ? urlBase + slash(inRoot) : urlBase + "@fs/" + slash(module).replace(/^\//, "")
    const url = encodeURI(path).replace(/[?#]/g, encodeURIComponent) + "?vibelang-worker=" + platform
    return { code: `new URL(${JSON.stringify(url)}, import.meta.url)` }
  }

  function diagnostics(errors, file) {
    const first = errors.find((diagnostic) => diagnostic.file) || {}
    return {
      message: errors.map(backend.formatDiagnostic).join("\n"),
      id: first.file || file,
      loc: first.file && { file: first.file, line: first.line, column: first.column - 1 }
    }
  }

  async function hotUpdate(context, environment) {
    if (isCompilerCacheEntry(context.file)) { debug("ignore compiler cache " + context.file); return [] }
    if (context.file.includes("%")) {
      urlVersions.set(context.file, context.timestamp || Date.now())
      const graph = environment?.moduleGraph ?? context.server.moduleGraph
      // Vite's soft invalidation edits its cached raw URLs. Our escaped URLs
      // need a fresh post transform, including the dependency's update timestamp.
      for (const module of context.modules) for (const importer of module.importers) {
        if (rewrittenUrls.has(importer)) {
          graph.invalidateModule(importer)
          debug(`served URL importer invalidated: ${importer.id}`)
        }
      }
    }
    if (isGeneratedDeclaration(context.file)) { debug(`ignore generated declaration ${context.file}`); return [] }
    const javascript = /\.[cm]?jsx?$/.test(context.file)
    if (!javascript && !/\.(?:vibex?|[cm]?tsx?)$/.test(context.file) && !context.file.endsWith(".json")) return
    if (javascript) {
      const paths = contractPaths(context.file)
      const relevant = (context.type === "create" && contractFiles.size > 0) || [...contractFiles.values()].some(entry => entry.failed || paths.some(path => entry.paths.has(path)))
      if (!relevant) { debug(`ignore JavaScript outside loaded contracts: ${context.file}`); return }
      debug(`JavaScript contract invalidated: ${context.file}; projects=${contractFiles.size}`)
    }
    const graph = environment?.moduleGraph ?? context.server.moduleGraph
    const channel = environment?.hot ?? context.server.ws
    debug(`hot ${context.type ?? "update"} ${context.file}; environment=${environment?.name ?? "legacy"}, modules=${context.modules.length}`)
    if (context.file.endsWith(".json")) forgetConfigCaches()
    const projects = await loaded()
    projects.invalidate()
    // Any source can change the contracts used to compile a .vibe importer.
    const affected = new Set()
    const visit = (module) => {
      if (affected.has(module)) return
      affected.add(module)
      for (const importer of module.importers) visit(importer)
    }
    for (const module of context.modules) visit(module)
    for (const module of graph.idToModuleMap.values()) {
      if (module.file && isCompiled(module.file)) visit(module)
    }
    for (const module of affected) graph.invalidateModule(module)
    // Recompile the sources Vite has loaded. A watched JavaScript or TypeScript source
    // can change their contracts without making its own errors loader errors.
    const errors = []
    const sources = new Set([...affected].map((module) => module.file).filter((file) => file && isCompiled(file)))
    for (const file of sources) {
      const result = await projects.load(sourceFile(file))
      rememberContracts(result)
      errors.push(...result.errors)
    }
    if (errors.length) {
      const { message, id, loc } = diagnostics(errors, context.file)
      context.server.config.logger.error(message)
      channel.send({ type: "error", err: { message, stack: "", plugin: "vibelang", id, loc } })
      return []
    }
    // Recompile every affected contract, then let Vite propagate from the
    // changed modules and compiled outputs. Returning JavaScript ancestors
    // as changed roots would bypass their dependency accept boundaries.
    const updates = new Set(context.modules)
    for (const module of affected) if (module.file && isCompiled(module.file)) updates.add(module)
    debug(`hot roots: changed=${context.modules.length}, affected=${affected.size}, updates=${updates.size}`)
    return [...updates]
  }

  const seenWarnings = new Set()
  function reportViteWarnings(warnings, file) {
    const mode = process.env.VIBELANG_VITE_WARNINGS
    if (mode === "none" || !warnings?.length) return
    const cap = mode === "all" ? Infinity : 5
    let emitted = 0
    let suppressed = 0
    for (const warning of warnings) {
      const formatted = backend.formatDiagnostic(warning)
      if (seenWarnings.has(formatted)) continue
      seenWarnings.add(formatted)
      if (emitted < cap) {
        logger.warn(formatted)
        emitted++
      } else {
        suppressed++
      }
    }
    if (suppressed > 0) {
      logger.warn(`${file}: ${suppressed} more warning(s) suppressed; set VIBELANG_VITE_WARNINGS=all to show all.`)
    }
  }

  function resolveSource(source, importer, resolveOptions) {
    const original = cleanId(source)
    // A worker entry this plugin emitted, by its module's absolute path.
    if (workerEntryPlatform(source) && isAbsolute(original) && isCompiled(original) && existsSync(original)) return slash(source)
    const query = source.slice(original.length)
    const file = outputPath(original, importer, writtenOutput)
    const serve = target => slash(isModuleId(source) ? servedId(target) : target) + query
    if (isModuleId(source) && /\.vibex(?:\.jsx)?$/.test(file) && (isAbsolute(file) || file.startsWith("."))) {
      const candidates = isAbsolute(file) ? [file, ...(root ? [resolve(root, "." + file)] : [])] :
        importer ? [resolve(dirname(cleanId(importer)), file)] : []
      for (const target of candidates) {
        if (jsxSource(target)) return slash(target) + query
        if (target.endsWith(".vibex") && existsSync(target)) return serve(target)
      }
    }
    if (!importer) return
    if (!source.startsWith(".")) {
      if (isCompiled(cleanId(importer))) {
        const target = aliasImport(projectConfig(sourceFile(cleanId(importer))), file)
        if (target !== undefined) return serve(target)
      }
      // A package's exports can name JSX source even when its import is bare.
      if (this.resolve) return this.resolve(source, importerOnDisk(importer), { ...resolveOptions, skipSelf: true }).then(resolved => {
        // A \0 id is another plugin's virtual module, whatever its suffix.
        if (resolved && !resolved.id.startsWith("\0") && isModuleId(source) && cleanId(resolved.id).endsWith(".vibex")) return { ...resolved, id: servedId(cleanId(resolved.id)) + resolved.id.slice(cleanId(resolved.id).length) }
        return resolved
      })
      return
    }
    const relative = () => {
      // ./x.onto?raw is the file x.onto when it is there, not x.onto.vibe.
      if (namesExistingFile(dirname(cleanId(importer)), file, query)) return
      const vibe = extensionlessVibe(dirname(cleanId(importer)), file)
      if (vibe !== undefined) return serve(vibe)
      // Emitted imports keep the original source in Vite's module graph.
      if (!/\.jsx?$/.test(file)) return
      const target = resolve(dirname(cleanId(importer)), file)
      if (existsSync(target)) {
        if (isCompiled(cleanId(importer)) && /%[\da-f]{2}/i.test(original)) {
          debug(`relative existing file: original=${original}, selected=${file}, target=${target}`)
        }
        return file !== original ? this.resolve(file + query, importer, { ...resolveOptions, skipSelf: true }) : undefined
      }
      if (isModuleOutput(target)) return slash(target) + query
      const stem = target.replace(/\.jsx?$/, "")
      for (const extension of file.endsWith(".jsx") ? [".vibex"] : [".vibe", ".vibex"]) {
        const source = stem + extension
        if (existsSync(source)) return serve(source)
      }
      if (file !== original) return this.resolve(file + query, importer, { ...resolveOptions, skipSelf: true })
    }
    // Plugins after this one see a compiled module's written TypeScript
    // import, ./dep.ts rather than its emitted ./dep.js, as for a .ts twin.
    const written = writtenNames.get(sourceFile(cleanId(importer)))?.get(original)
    if (written === undefined || !this.resolve) return relative()
    return this.resolve(written + query, importer, { ...resolveOptions, skipSelf: true }).then(resolved => resolved ?? relative())
  }

  return {
    name: "vibelang",
    enforce: "pre",
    config(config) {
      // An extensionless import, or a directory's index (`./mount` for
      // mount/index.vibe), reaches a .vibe module as it reaches a .ts one.
      // Vite concatenates a plugin's arrays with the config's.
      const extensions = config.resolve?.extensions
      const added = sourceConditionConfig(config)
      added.optimizeDeps = scanConfig(config, this?.meta, scanned)
      const missing = [".vibe", ".vibex"].filter(extension => !extensions?.includes(extension))
      if (missing.length) added.resolve.extensions = extensions ? missing : [...viteExtensions, ...missing]
      if (!options.register) return added
      // Vitest copies test.env into process.env, which the processes a test
      // starts inherit: node reads NODE_OPTIONS, and bun, such as
      // process.execPath under bun x --bun vitest, reads BUN_OPTIONS, whose
      // --preload takes a path without spaces.
      const base = resolve(config.root || process.cwd())
      const preload = vibelangModule(base, "vibelang/bun")
      const env = {
        NODE_OPTIONS: withOption(config.test?.env, "NODE_OPTIONS", `--import=${pathToFileURL(vibelangModule(base, "vibelang/register")).href}`),
        BUN_OPTIONS: /\s/.test(preload) ? undefined : withOption(config.test?.env, "BUN_OPTIONS", `--preload=${preload}`)
      }
      for (const name of Object.keys(env)) if (env[name] === undefined) delete env[name]
      return Object.keys(env).length ? { ...added, test: { env } } : added
    },
    // Vitest's fsModuleCache keys a transform by the module's own text, but a
    // .vibe module's JavaScript also depends on the compiler and on the
    // contracts of the modules it imports, so a rerun would serve JavaScript
    // compiled against an earlier contract. The project compile has its own
    // cache (vibelang/cache), keyed by every input.
    configureVitest(context) {
      const define = context.defineCacheKeyGenerator ?? context.experimental_defineCacheKeyGenerator
      define?.(({ id }) => isCompiled(cleanId(id)) && isModuleId(id) ? false : undefined)
    },
    configResolved(config) {
      root = config.root
      serving = config.command === "serve"
      urlBase = config.base || "/"
      project = options.project ? resolve(root, options.project) : directoryConfig(root) ?? resolve(root, "tsconfig.json")
      logger = config.logger
    },
    configureServer(server) {
      clientGraph = server.environments?.client?.moduleGraph ?? server.moduleGraph
      // Vite otherwise treats an unknown extension as a static asset on HTTP.
      server.middlewares.use((request, _response, next) => {
        const url = new URL(request.url || "/", "http://localhost")
        if (isSource(url.pathname) && !url.searchParams.has("raw") && !url.searchParams.has("url")) {
          url.searchParams.set("import", "")
          request.url = url.pathname + url.search
        }
        next()
      })
    },
    resolveId(source, importer, resolveOptions) {
      const resolved = resolveSource.call(this, source, importer, resolveOptions)
      return typeof resolved?.then === "function"
        ? resolved.then(result => refuseEvalImport(result, source, importer))
        : refuseEvalImport(resolved, source, importer)
    },
    // Source modules and module declarations share the owning project compile.
    async load(id, loadOptions) {
      const file = cleanId(id)
      const entryPlatform = workerEntryPlatform(id)
      if (entryPlatform && isCompiled(file)) return { code: workerEntryCode(file, entryPlatform), map: null }
      if (!isCompiled(file) || !isModuleId(id)) return
      const { project, code, map, inputs, errors, warnings, error, first } = await loadModule(sourceFile(file))
      this.addWatchFile(project)
      // Handling load bypasses Vite's filesystem loader, which normally adds
      // watches for source files outside its root.
      this.addWatchFile(backend.moduleDeclarationSource?.(file) ?? sourceFile(file))
      // In build watch mode, register all project inputs (including type-only
      // imports not present in emitted JavaScript) so edits trigger rebuilds.
      if (!serving && this.meta?.watchMode && first !== false) {
        for (const input of inputs ?? []) {
          if (existsSync(input)) this.addWatchFile(input)
        }
      }
      if (errors.length) this.error(diagnostics(errors, file))
      reportViteWarnings(warnings, file)
      if (error) this.error(error)
      // Vite relativizes sources and annotates maps in place. The backend
      // caches these objects across requests, so each caller owns its copy.
      const output = { code, map: structuredClone(map) }
      if (!hasWorkerImports(code)) return output
      const parse = compilerParser(backend, compilerPath, debug)
      return workerOutput(output, file, { parse, replace: ({ module }) => workerUrl(this, loadOptions, module) })
    },
    // Import analysis runs after ordinary transforms. Compile in load so this
    // post transform can serialize the resolved module URLs without changing IDs.
    transform: {
      order: "post",
      async handler(code, id) {
        if (!serving || !isModuleId(id) || this.environment?.config.consumer === "server") return
        const client = clientUrls(code, cleanId(id))
        if (client) return client
        if (!code.includes("%")) return
        const graph = this.environment?.moduleGraph ?? clientGraph
        if (![...(graph?.getModuleById(id)?.importedModules ?? [])].some(module => module.file?.includes("%"))) return
        await loaded()
        return moduleUrls(code, id, {
          base: urlBase, graph, backend, compiler: compilerPath,
          debug, versions: urlVersions, rewritten: rewrittenUrls
        })
      }
    },
    watchChange(id) {
      if (isCompilerCacheEntry(id)) { debug("ignore compiler cache " + id); return }
      if (isGeneratedDeclaration(id)) { debug(`ignore generated declaration ${id}`); return }
      if (id.endsWith(".json")) forgetConfigCaches()
      if (/\.(?:vibex?|[cm]?[jt]sx?|json)$/.test(id)) current?.invalidate()
    },
    async hotUpdate(context) {
      return hotUpdate(context, this.environment)
    },
    async handleHotUpdate(context) {
      return hotUpdate(context)
    },
    // A server build's base names a URL path, not where Node finds the
    // chunk: place a worker entry beside the module that imports it.
    resolveFileUrl({ referenceId, chunkId, fileName, format }) {
      if (!serverWorkers.has(referenceId) || format !== "es") return
      const path = relative(dirname(chunkId), fileName).replaceAll("\\", "/")
      return `new URL(${JSON.stringify(path.startsWith(".") ? path : "./" + path)}, import.meta.url).href`
    },
    closeBundle: close,
    closeWatcher: close
  }
}
