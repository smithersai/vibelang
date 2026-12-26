// Use TypeScript's solution builder for reference ordering, --clean, incremental
// state, and watch scheduling. Only the compiler host for an opted-in project
// reads projected sources or reports plugin diagnostics.
import { statSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { registerHooks } from "node:module"
import { fileURLToPath } from "node:url"
import ts from "typescript"
import { hasConfiguredPlugins, loadPlugins } from "./index.mjs"
import { createProject, findProject, languageConfig, needsVirtualHost, parseReference, toVirtual } from "./project.mjs"
import { remapOutput } from "./source-maps.mjs"

const configPath = (path) => (ts.sys.directoryExists(path) ? resolve(path, "tsconfig.json") : resolve(path))
const alias = createProject([])
// Watchers need the authored path even while two files claim one name. The
// project's compiler host reports that conflict.
const { physical } = createProject([], ts.sys, {}, () => {})
function trace(text) {
  if (process.env.VIBELANG_WATCH_TRACE === "1") ts.sys.write("[vibe:watch] " + text + "\n")
}
const failureHandler = (observe) => (error, conflict) => {
  trace("plugin failure: " + (error?.stack ?? error))
  // Removing the conflicting file touches no compiled source.
  if (conflict) observe?.(conflict)
}
const parseHost = { ...alias.host, onUnRecoverableConfigFileDiagnostic() {} }

export function inspectBuild(args, observe) {
  const parsed = ts.parseBuildCommand(args.slice(1))
  const projects = new Map()
  function visit(path) {
    const file = configPath(path)
    if (projects.has(file)) return
    const settings = ts.getParsedCommandLineOfConfigFile(file, {}, parseHost)
    const language = languageConfig(file, dirname(file))
    watchConfigInputs(file, language, observe)
    const info = settings && ts.getTsBuildInfoEmitOutputFilePath({ ...settings.options, tscBuild: true })
    const managed = hasConfiguredPlugins(language, observe) || needsVirtualHost(settings)
    // Carry provenance in the build info itself so --clean removes it and
    // deleting the entire language config still forces a stock rebuild.
    const stale = !managed && info && ts.sys.readFile(info)?.startsWith('{"vibelang":true,')
    projects.set(file, { file, settings, language, managed, stale, info })
    for (const ref of settings?.projectReferences ?? []) visit(ts.resolveProjectReferencePath(ref))
  }
  for (const path of parsed.projects) visit(path)
  return { parsed, projects, managed: [...projects.values()].some((p) => p.managed || p.stale) }
}

function watchConfig(settings) {
  // Watch's directory cache stores virtual names. A physical glob ending in
  // .vibe must match that same file after an incremental directory refresh.
  const specs = settings?.options.configFile?.configFileSpecs
  if (specs) {
    for (const key of ["validatedIncludeSpecs", "validatedExcludeSpecs", "validatedFilesSpec"]) {
      if (specs[key]) specs[key] = specs[key].map(toVirtual)
    }
  }
  return settings
}
function watchingSystem(base, physical) {
  return {
    ...base,
    getModifiedTime: (path) => ts.sys.getModifiedTime(physical(path)),
    watchFile(path, callback, interval, options) {
      return ts.sys.watchFile(
        physical(path),
        (file, event, ...rest) => {
          trace("input " + file + ": " + ts.FileWatcherEventKind[event])
          callback(path, event, ...rest)
        },
        interval,
        {
          watchFile: ts.WatchFileKind.FixedPollingInterval,
          ...options
        }
      )
    },
    readDirectory(path, extensions, exclude, include, depth) {
      const physicalGlobs = (specs) =>
        specs?.flatMap((spec) => (spec.endsWith(".vibe.ts") ? [spec, spec.slice(0, -3)] : [spec]))
      return base.readDirectory(path, extensions, physicalGlobs(exclude), physicalGlobs(include), depth)
    },
    watchDirectory(path, callback, recursive, options) {
      return ts.sys.watchDirectory(path, (name) => callback(toVirtual(name)), recursive, {
        watchDirectory: ts.WatchDirectoryKind.FixedPollingInterval,
        ...options
      })
    }
  }
}

// The solution builder installs its input watchers *after* emitting the first
// graph. Seed each managed file watcher from the bytes the plugin checked,
// including edits saved while a different referenced project was compiling.
// Sharing one timer gives every watcher an explicit, synchronous baseline.
function watchCompiledSources(system, contexts) {
  const nativeWatch = system.watchFile
  const subscriptions = new Set()
  let timer
  function signature(path) {
    const stat = statSync(path, { bigint: true, throwIfNoEntry: false })
    return stat && [stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join("/")
  }
  function poll() {
    for (const item of subscriptions) {
      const next = signature(item.file)
      if (next === item.seen && !item.missed) continue
      const event = !next
        ? ts.FileWatcherEventKind.Deleted
        : !item.seen
          ? ts.FileWatcherEventKind.Created
          : ts.FileWatcherEventKind.Changed
      item.seen = next
      item.missed = false
      trace("input " + item.file + ": " + ts.FileWatcherEventKind[event])
      item.callback(item.path, event, ts.sys.getModifiedTime(item.file))
    }
  }
  system.watchFile = (path, callback, ...options) => {
    const key = resolve(path)
    const snapshots = []
    for (const { project } of contexts.values()) {
      const source = project.files.get(key)
      if (source) snapshots.push(source)
    }
    if (!snapshots.length) return nativeWatch(path, callback, ...options)
    const file = snapshots[0].fileName
    const seen = signature(file)
    const current = ts.sys.readFile(file)
    const missed = snapshots.some((source) => source.original !== current)
    const item = { file, path, callback, seen, missed }
    subscriptions.add(item)
    if (missed) trace("reconciling input changed before watcher registration: " + file)
    timer ??= setInterval(poll, 250)
    return {
      close() {
        subscriptions.delete(item)
        if (!subscriptions.size) {
          clearInterval(timer)
          timer = undefined
        }
      }
    }
  }
}

function verifiedBuilder(create, project, rootNames, options, host, old, diagnostics, refs) {
  const builder = create(rootNames.map(toVirtual), options, host, old, diagnostics, refs)
  const issues = project.pluginDiagnostics(builder.getProgram())
  trace(
    (options.configFilePath ?? "inferred project") +
      ": verified " +
      rootNames.length +
      " inputs, " +
      issues.length +
      " plugin diagnostics"
  )
  if (issues.length) {
    // After an emit the solution builder refreshes output timestamps in build
    // info. Nothing is emitted here, so take its noEmitOnError path.
    const compilerOptions = { ...builder.getCompilerOptions(), noEmitOnError: true }
    builder.getCompilerOptions = () => compilerOptions
    // Errors in text a plugin never lowered would bury the actual failure.
    if (project.transformFailed(builder.getProgram())) builder.getSyntacticDiagnostics = () => issues
  }
  const emit = builder.emit
  builder.emit = (source, write, ...rest) => {
    if (issues.length) return { emitSkipped: true, diagnostics: issues }
    const output = write ?? host.writeFile
    return emit(
      source,
      (name, text, ...args) => output(name, remapOutput(name, text, project.files, args[2]), ...args),
      ...rest
    )
  }
  return builder
}

function watchConfigInputs(config, language, observe) {
  if (!observe) return
  if (config) observe(config)
  let dir = config ? dirname(config) : process.cwd()
  while (true) {
    const path = resolve(dir, "vibe.config.json")
    observe(path)
    if (config || path === language || ts.sys.fileExists(resolve(dir, "package.json")) || dirname(dir) === dir) break
    dir = dirname(dir)
  }
}

// Native TS wildcard events use the projected filename, which may no longer
// match an authored pattern such as "*.vibe". Re-evaluate physical membership
// for these events, retaining the hot builder for ordinary content changes.
export function watchSourceSet(config, settings, notify, watchDirectory = ts.sys.watchDirectory) {
  if (!notify || !config || !settings) return
  const roots = (parsed) =>
    JSON.stringify(
      (parsed?.fileNames ?? []).filter((name) => name.endsWith(".vibe") || physical(name) !== name).sort()
    )
  const initial = roots(settings)
  trace(config + ": watching " + Object.keys(settings.wildcardDirectories ?? {}).length + " include directories")
  const directories = Object.entries(settings.wildcardDirectories ?? {})
  if (!directories.length) return
  let notified = false
  const sourceSetHost = {
    ...parseHost,
    readDirectory(path, extensions, exclude, include, depth) {
      return ts.sys.readDirectory(path, [".vibe"], exclude, include, depth).map(toVirtual)
    }
  }
  function reconcile() {
    if (notified) return
    if (roots(ts.getParsedCommandLineOfConfigFile(config, {}, sourceSetHost)) !== initial) {
      notified = true
      trace(config + ": authored wildcard membership changed")
      notify()
    }
  }
  // A directory watcher can coalesce saves with the creation of the output
  // directory or start from a snapshot taken after a file was added. Compare
  // actual .vibe membership periodically so a lost event always converges.
  // The worker owns this timer; ordinary TypeScript sources use the TS watcher.
  const interval = setInterval(reconcile, 2000).unref()
  let timer
  const watchers = directories.map(([directory, flags]) =>
    watchDirectory(
      directory,
      (name) => {
        if (!name.endsWith(".vibe") && /\.[^/\\]+$/.test(name)) return
        clearTimeout(timer)
        timer = setTimeout(reconcile, 75)
      },
      !!(flags & ts.WatchDirectoryFlags.Recursive),
      { watchDirectory: ts.WatchDirectoryKind.FixedPollingInterval, ...settings.watchOptions }
    )
  )
  return () => {
    clearInterval(interval)
    clearTimeout(timer)
    for (const watcher of watchers) watcher.close()
  }
}

async function readPlugins(path, observe) {
  if (!path) return []
  if (!observe) return loadPlugins(path)
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier.startsWith("file:")) observe(fileURLToPath(specifier))
      const result = next(specifier, context)
      if (result.url.startsWith("file:")) observe(fileURLToPath(result.url))
      return result
    }
  })
  try {
    return await loadPlugins(path, observe)
  } finally {
    hooks.deregister()
  }
}

export async function buildSolution(args, watch, observe, notify) {
  const { parsed, projects } = inspectBuild(args, observe)
  const { buildOptions, watchOptions } = parsed
  const report = ts.createDiagnosticReporter(ts.sys, !!buildOptions.pretty)
  if (parsed.errors.length) {
    parsed.errors.forEach(report)
    return 1
  }
  const contexts = new Map()
  const coldBuildInfo = new Set()
  const managedInfo = new Set()
  const stops = []
  try {
    for (const { file, settings, language, managed, stale, info } of projects.values()) {
      if (stale) coldBuildInfo.add(resolve(info))
      const stop = watchSourceSet(file, settings, notify)
      if (stop) stops.push(stop)
      for (const config of settings?.options.configFile?.extendedSourceFiles ?? []) observe?.(config)
      if (!managed || !settings || buildOptions.clean || buildOptions.dry) continue
      const context = { configFileName: file, compilerOptions: settings.options }
      const project = createProject(await readPlugins(language, observe), ts.sys, context, failureHandler(observe))
      contexts.set(file, { project, context })
      // Build metadata from tsc or a previous plugin implementation cannot
      // certify this configuration. Native watch reuses metadata from this run.
      if (info) {
        managedInfo.add(resolve(info))
        coldBuildInfo.add(resolve(info))
      }
    }
  } catch (error) {
    for (const stop of stops) stop()
    throw error
  }

  const system = watchingSystem(alias.host, physical)
  if (watch) watchCompiledSources(system, contexts)
  const hostFactory = watch ? ts.createSolutionBuilderWithWatchHost : ts.createSolutionBuilderHost
  let active
  function remapIssue(issue) {
    let owner = active?.project
    if (issue.file) {
      const key = resolve(issue.file.fileName)
      if (!owner?.files.has(key)) {
        owner = undefined
        for (const candidate of contexts.values()) {
          if (candidate.project.files.has(key)) {
            owner = candidate.project
            break
          }
        }
      }
    }
    const remapped = owner ? owner.remap(issue) : issue
    if (!remapped.relatedInformation?.length) return remapped
    return { ...remapped, relatedInformation: remapped.relatedInformation.map(remapIssue) }
  }
  const host = hostFactory(
    system,
    (roots, options, compilerHost, old, diagnostics, refs) => {
      active = options.configFilePath ? contexts.get(resolve(options.configFilePath)) : undefined
      if (!active)
        return ts.createEmitAndSemanticDiagnosticsBuilderProgram(
          roots,
          options,
          compilerHost,
          old,
          diagnostics,
          refs
        )
      const { project, context } = active
      context.compilerOptions = options
      const overlay = ts.createIncrementalCompilerHost(options, project.host)
      const originalGet = overlay.getSourceFile
      overlay.getSourceFile = (name, ...args) => {
        const source = originalGet(name, ...args)
        const authored = project.files.get(resolve(name))
        if (source && authored) source.version = ts.sys.createHash(authored.original + "\0" + source.text)
        return source
      }
      const perProject = {
        ...compilerHost,
        readFile: overlay.readFile,
        fileExists: overlay.fileExists,
        realpath: overlay.realpath,
        getSourceFile: overlay.getSourceFile
      }
      const builder = verifiedBuilder(
        ts.createEmitAndSemanticDiagnosticsBuilderProgram,
        project,
        roots,
        options,
        perProject,
        old ?? active.previous,
        diagnostics,
        refs
      )
      if (watch) active.previous = builder
      return builder
    },
    (issue) => report(remapIssue(issue))
  )
  const getTime = host.getModifiedTime,
    read = host.readFile,
    write = host.writeFile
  host.getModifiedTime = (path) => (coldBuildInfo.has(resolve(path)) ? undefined : getTime(path))
  host.readFile = (path) => (coldBuildInfo.has(resolve(path)) ? undefined : read(path))
  host.writeFile = (path, ...args) => {
    if (managedInfo.has(resolve(path))) args[0] = args[0].replace(/^\{/, '{"vibelang":true,')
    coldBuildInfo.delete(resolve(path))
    return write(path, ...args)
  }
  // TypeScript maps wildcard inputs through readDirectory. Normalize literal
  // "files" too, before the solution builder calculates outputs and --clean.
  const overrides = { tscBuild: true }
  for (const { name } of ts.commonOptionsWithBuild) {
    if (Object.hasOwn(buildOptions, name)) overrides[name] = buildOptions[name]
  }
  host.getParsedCommandLine = (path) => {
    const settings = ts.getParsedCommandLineOfConfigFile(path, overrides, parseHost, undefined, watchOptions)
    if (settings) settings.fileNames = settings.fileNames.map(toVirtual)
    return watch ? watchConfig(settings) : settings
  }
  const factory = watch ? ts.createSolutionBuilderWithWatch : ts.createSolutionBuilder
  // An edit can finish while a dependency is emitting. The output timestamp
  // alone cannot prove that the current authored source passed plugin checks.
  // Recheck each queued watch project and reuse its incremental builder.
  const builder = factory(
    host,
    parsed.projects,
    watch ? { ...buildOptions, force: true } : buildOptions,
    watchOptions
  )
  return buildOptions.clean ? builder.clean() : builder.build()
}

export async function watchSingle(args, observe, notify) {
  const { parsed, tsconfig, language } = findProject(args, process.cwd())
  const report = ts.createDiagnosticReporter(ts.sys, !!parsed.options.pretty)
  if (parsed.errors.length) {
    parsed.errors.forEach(report)
    return 1
  }
  if (parsed.options.project && parsed.fileNames.length)
    throw Error("Project and source files cannot be passed together")
  const context = { configFileName: tsconfig, compilerOptions: parsed.options }
  watchConfigInputs(tsconfig, language, observe)
  const project = createProject(await readPlugins(language, observe), ts.sys, context, failureHandler(observe))
  const system = watchingSystem(project.host, project.physical)
  const settings = tsconfig && ts.getParsedCommandLineOfConfigFile(tsconfig, parsed.options, parseHost)
  const stopSourceSet = watchSourceSet(tsconfig, settings, notify)
  try {
    const previousInfo = ts.getTsBuildInfoEmitOutputFilePath(settings?.options ?? parsed.options)
    for (const file of settings?.options.configFile?.extendedSourceFiles ?? []) observe?.(file)
    let cold = true
    // Native watch compares snapshots before asking for a new program. Watching
    // lowered text would skip a changed proof whenever its JS stayed the same.
    system.readFile = (path) =>
      cold && previousInfo && resolve(path) === resolve(previousInfo)
        ? undefined
        : ts.sys.readFile(project.physical(path))
    const projections = new WeakMap()
    const originals = new WeakMap()
    function projected(raw, language) {
      if (!raw) return raw
      if (projections.has(raw)) return projections.get(raw)
      const text = project.host.readFile(raw.fileName)
      if (text === undefined) return raw
      if (text === raw.text) {
        projections.set(raw, raw)
        return raw
      }
      const generated = ts.createSourceFile(raw.fileName, text, language)
      generated.version = raw.version
      projections.set(raw, generated)
      originals.set(generated, raw)
      return generated
    }
    const host = ts.createWatchCompilerHost(
      parsed.fileNames.length ? parsed.fileNames.map(toVirtual) : tsconfig,
      parsed.options,
      system,
      (roots, options, compilerHost, old, diagnostics, refs) => {
        context.compilerOptions = options
        const overlay = {
          ...compilerHost,
          getSourceFile: (file, language, ...rest) =>
            projected(compilerHost.getSourceFile(file, language, ...rest), language),
          getSourceFileByPath: (file, path, language, ...rest) =>
            projected(compilerHost.getSourceFileByPath(file, path, language, ...rest), language),
          onReleaseOldSourceFile: (file, ...rest) =>
            compilerHost.onReleaseOldSourceFile(originals.get(file) ?? file, ...rest)
        }
        const builder = verifiedBuilder(
          ts.createEmitAndSemanticDiagnosticsBuilderProgram,
          project,
          roots,
          options,
          overlay,
          old,
          diagnostics,
          refs
        )
        cold = false
        return builder
      },
      (issue) => report(project.remap(issue)),
      undefined,
      parsed.watchOptions
    )
    host.getParsedCommandLine = (path) => watchConfig(parseReference(path, parseHost))
    if (tsconfig && settings && !parsed.fileNames.length) {
      settings.fileNames = settings.fileNames.map(toVirtual)
      host.configFileParsingResult = watchConfig(settings)
    }
    ts.createWatchProgram(host)
    return 0
  } catch (error) {
    stopSourceSet?.()
    throw error
  }
}
