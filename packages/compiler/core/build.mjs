// Use TypeScript's solution builder for reference ordering, --clean, incremental
// state, and watch scheduling. Only the compiler host for an opted-in project
// reads projected sources or reports plugin diagnostics.
import { dirname, resolve } from "node:path"
import { registerHooks } from "node:module"
import { fileURLToPath } from "node:url"
import ts from "typescript"
import { loadPlugins } from "./index.mjs"
import { createProject, findProject, toVirtual, usesVibeFiles } from "./project.mjs"
import { remapOutput } from "./source-maps.mjs"

const configPath = path => ts.sys.directoryExists(path) ? resolve(path, "tsconfig.json") : resolve(path)
const alias = createProject([])
const parseHost = {...alias.host, onUnRecoverableConfigFileDiagnostic() {}}

export function inspectBuild(args) {
  const parsed = ts.parseBuildCommand(args.slice(1))
  const projects = new Map()
  function visit(path) {
    const file = configPath(path)
    if (projects.has(file)) return
    const settings = ts.getParsedCommandLineOfConfigFile(file, {}, parseHost)
    const language = ts.findConfigFile(dirname(file), ts.sys.fileExists, "vibe.config.json")
    const managed = !!language || settings?.fileNames.some(name => name.endsWith(".vibe") || alias.physical(name) !== name)
    projects.set(file, {file, settings, language, managed})
    for (const ref of settings?.projectReferences ?? []) visit(ts.resolveProjectReferencePath(ref))
  }
  for (const path of parsed.projects) visit(path)
  return {parsed, projects, managed: [...projects.values()].some(p => p.managed)}
}

function watchingSystem(base, physical) {
  return {
    ...base,
    getModifiedTime: path => ts.sys.getModifiedTime(physical(path)),
    watchFile(path, callback, ...args) {
      return ts.sys.watchFile(physical(path), (_path, ...rest) => callback(path, ...rest), ...args)
    },
    watchDirectory(path, callback, ...args) {
      return ts.sys.watchDirectory(path, name => callback(toVirtual(name)), ...args)
    }
  }
}

function verifiedBuilder(create, project, rootNames, options, host, old, diagnostics, refs) {
  const builder = create(rootNames.map(toVirtual), options, host, old, diagnostics, refs)
  const issues = project.pluginDiagnostics(builder.getProgram())
  const emit = builder.emit
  builder.emit = (source, write, ...rest) => {
    if (issues.length) return {emitSkipped:true, diagnostics:issues}
    const output = write ?? host.writeFile
    return emit(source, (name, text, ...args) => output(name, remapOutput(name, text, project.files), ...args), ...rest)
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
    if (path === language || dirname(dir) === dir) break
    dir = dirname(dir)
  }
}

async function readPlugins(path, observe) {
  if (!path) return []
  if (!observe) return loadPlugins(path)
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      const result = next(specifier, context)
      if (result.url.startsWith("file:")) observe(fileURLToPath(result.url))
      return result
    }
  })
  try { return await loadPlugins(path) } finally { hooks.deregister() }
}

export async function buildSolution(args, watch, observe) {
  const {parsed, projects} = inspectBuild(args)
  const {buildOptions, watchOptions} = parsed
  const report = ts.createDiagnosticReporter(ts.sys, !!buildOptions.pretty)
  if (parsed.errors.length) { parsed.errors.forEach(report); return 1 }
  const contexts = new Map()
  const coldBuildInfo = new Set()
  for (const {file, settings, language, managed} of projects.values()) {
    watchConfigInputs(file, language, observe)
    for (const config of settings?.options.configFile?.extendedSourceFiles ?? []) observe?.(config)
    if (!managed || !settings) continue
    const context = {configFileName:file, compilerOptions:settings.options}
    const project = createProject(await readPlugins(language, observe), ts.sys, context)
    contexts.set(file, {project, context})
    // Build metadata from tsc or a previous plugin implementation cannot
    // certify this configuration. Native watch reuses metadata from this run.
    const info = ts.getTsBuildInfoEmitOutputFilePath({...settings.options, tscBuild:true})
    if (info) coldBuildInfo.add(resolve(info))
  }

  const system = watchingSystem(alias.host, alias.physical)
  const hostFactory = watch ? ts.createSolutionBuilderWithWatchHost : ts.createSolutionBuilderHost
  let active
  const host = hostFactory(system, (roots, options, compilerHost, old, diagnostics, refs) => {
    active = contexts.get(resolve(options.configFilePath))
    if (!active) return ts.createEmitAndSemanticDiagnosticsBuilderProgram(roots, options, compilerHost, old, diagnostics, refs)
    const {project, context} = active
    context.compilerOptions = options
    const overlay = ts.createIncrementalCompilerHost(options, project.host)
    const originalGet = overlay.getSourceFile
    overlay.getSourceFile = (name, ...args) => {
      const source = originalGet(name, ...args)
      const authored = project.files.get(resolve(name))
      if (source && authored) source.version = ts.sys.createHash(authored.original + "\0" + source.text)
      return source
    }
    const perProject = {...compilerHost, readFile:overlay.readFile, fileExists:overlay.fileExists,
      realpath:overlay.realpath, getSourceFile:overlay.getSourceFile}
    return verifiedBuilder(ts.createEmitAndSemanticDiagnosticsBuilderProgram, project, roots, options, perProject, old, diagnostics, refs)
  }, issue => report(active?.project.remap(issue) ?? issue))
  const getTime = host.getModifiedTime, read = host.readFile, write = host.writeFile
  host.getModifiedTime = path => coldBuildInfo.has(resolve(path)) ? undefined : getTime(path)
  host.readFile = path => coldBuildInfo.has(resolve(path)) ? undefined : read(path)
  host.writeFile = (path,...args) => { coldBuildInfo.delete(resolve(path)); return write(path,...args) }
  // Keep native config parsing and option merging. Only literal .vibe files
  // in "files" need adjusting; directory enumeration already returns aliases.
  const factory = watch ? ts.createSolutionBuilderWithWatch : ts.createSolutionBuilder
  const builder = factory(host, parsed.projects, buildOptions, watchOptions)
  return buildOptions.clean ? builder.clean() : builder.build()
}

export async function watchSingle(args, observe) {
  const {parsed, tsconfig, language} = findProject(args, process.cwd())
  const report = ts.createDiagnosticReporter(ts.sys, !!parsed.options.pretty)
  if (parsed.errors.length) { parsed.errors.forEach(report); return 1 }
  if (parsed.options.project && parsed.fileNames.length) throw Error("Project and source files cannot be passed together")
  const context = {configFileName:tsconfig, compilerOptions:parsed.options}
  watchConfigInputs(tsconfig, language, observe)
  const project = createProject(await readPlugins(language, observe), ts.sys, context)
  const system = watchingSystem(project.host, project.physical)
  const host = ts.createWatchCompilerHost(
    parsed.fileNames.length ? parsed.fileNames.map(toVirtual) : tsconfig, parsed.options, system,
    (roots, options, compilerHost, old, diagnostics, refs) => {
      context.compilerOptions = options
      return verifiedBuilder(ts.createEmitAndSemanticDiagnosticsBuilderProgram, project, roots, options, compilerHost, old, diagnostics, refs)
    },
    issue => report(project.remap(issue)), undefined, parsed.watchOptions
  )
  ts.createWatchProgram(host)
  return 0
}
