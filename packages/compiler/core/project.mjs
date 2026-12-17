import { dirname, resolve } from "node:path"
import { remapOutput } from "./source-maps.mjs"
import ts from "typescript"
import { transformSource } from "./index.mjs"

export function languageConfig(tsconfig, cwd) {
  let directory = tsconfig ? dirname(tsconfig) : cwd
  for (;;) {
    const candidate = resolve(directory, "vibe.config.json")
    if (ts.sys.fileExists(candidate)) return candidate
    if (tsconfig || ts.sys.fileExists(resolve(directory, "package.json")) || dirname(directory) === directory) return
    directory = dirname(directory)
  }
}

export function findProject(args, cwd) {
  const parsed = ts.parseCommandLine(args)
  const target = parsed.options.project
  const config = target ? resolve(cwd, target) : ts.findConfigFile(cwd, ts.sys.fileExists)
  const tsconfig = config && ts.sys.directoryExists(config) ? resolve(config, "tsconfig.json") : config
  const language = languageConfig(tsconfig, cwd)
  return { parsed, tsconfig, language }
}

// A TypeScript root can transitively import a .vibe file outside the
// configured globs. Probe resolution without adding roots or checking types.
export function needsVirtualHost(settings) {
  if (!settings) return false
  if (settings.fileNames.some(name => name.endsWith(".vibe"))) return true
  const options = { ...settings.options, noLib: true, types: [] }
  const host = ts.createCompilerHost(options)
  let found = false
  const exists = host.fileExists
  function virtual(path) {
    if (path.endsWith(".vibe.ts") && exists(path.slice(0, -3))) found = true
  }
  for (const path of settings.fileNames) virtual(path)
  if (found) return true
  host.fileExists = path => {
    virtual(path)
    return exists(path)
  }
  ts.createProgram({ rootNames: settings.fileNames, options, host })
  return found
}

export function usesVibeFiles({ parsed, tsconfig }) {
  if (parsed.fileNames.length) return needsVirtualHost(parsed)
  if (!tsconfig) return false
  return needsVirtualHost(ts.getParsedCommandLineOfConfigFile(tsconfig, parsed.options, {
    ...createProject([]).host, onUnRecoverableConfigFileDiagnostic() {}
  }))
}

export const toVirtual = path => path.endsWith(".vibe") ? path + ".ts" : path
const isSource = path => /\.(?:tsx?|[mc]ts)$/.test(path) && !/\.d\.(?:[mc]?ts)$/.test(path)

export function createProject(plugins, system = ts.sys, context = {}) {
  const files = new Map()
  function physical(path) {
    if (path.endsWith(".vibe.ts") && system.fileExists(path.slice(0, -3))) {
      if (system.fileExists(path)) throw new Error("Conflicting source names: " + path + " and " + path.slice(0, -3))
      return path.slice(0, -3)
    }
    return path
  }
  function readFile(path) {
    const real = physical(path)
    const original = system.readFile(real)
    if (original === undefined || !isSource(path) || /(?:^|[\\/])node_modules[\\/]/.test(real)) return original
    const key = resolve(path)
    if (files.get(key)?.original === original) return files.get(key).source
    const transformed = transformSource(real, original, plugins, { ...context, projectCheck: true })
    files.set(key, { ...transformed, original, fileName: resolve(real) })
    return transformed.source
  }
  const host = {
    ...system,
    readFile,
    fileExists: path => system.fileExists(physical(path)),
    readDirectory(path, extensions, exclude, include, depth) {
      const supported = extensions && [...new Set([...extensions, ".vibe"])]
      return system.readDirectory(path, supported, exclude, include, depth).map(toVirtual)
    },
    realpath(path) {
      const real = physical(path)
      const absolute = system.realpath?.(real) ?? real
      return real === path ? absolute : toVirtual(absolute)
    }
  }

  function authored(file) {
    return file.authored ??= ts.createSourceFile(file.fileName, file.original, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS)
  }
  function remap(diagnostic) {
    const file = diagnostic.file && files.get(resolve(diagnostic.file.fileName))
    if (!file || file.authored === diagnostic.file || diagnostic.start === undefined) return diagnostic
    const start = file.originalPosition(diagnostic.start)
    const end = file.originalPosition(diagnostic.start + (diagnostic.length ?? 0), true)
    return { ...diagnostic, file: authored(file), start, length: Math.max(0, end - start),
      relatedInformation: diagnostic.relatedInformation?.map(remap) }
  }
  function pluginDiagnostics(program) {
    const result = []
    const sources = new Map()
    const byPath = new Map()
    const sourcePath = path => files.get(resolve(path))?.fileName
    function addIssue(file, name, d) {
      if (!Number.isInteger(d.start) || !Number.isInteger(d.length) || d.start < 0 || d.length < 0 ||
          d.start + d.length > file.original.length || typeof d.message !== "string") {
        throw new Error(name + ": invalid diagnostic in " + file.fileName)
      }
      result.push({
        category: ts.DiagnosticCategory.Error, code: typeof d.code === "number" ? d.code : 95001,
        file: authored(file), start: d.start, length: d.length,
        messageText: name + (typeof d.code === "string" ? " " + d.code : "") + ": " + d.message
      })
    }
    for (const generated of program.getSourceFiles()) {
      const file = files.get(resolve(generated.fileName))
      if (!file) continue
      sources.set(file.fileName, file.original)
      byPath.set(file.fileName, file)
      for (const d of file.diagnostics) addIssue(file, d.plugin, d)
    }
    for (const {plugin, options} of plugins) {
      if (!plugin.checkProject) continue
      const stageInput = path => {
        const real = resolve(path)
        const file = byPath.get(real) ?? byPath.get(sourcePath(real))
        return file?.inputs.get(plugin.name)
      }
      for (const d of plugin.checkProject({program, typescript: ts, sources, sourcePath, stageInput, options})) {
        const file = byPath.get(resolve(d.fileName))
        if (!file) throw new Error(plugin.name + ": diagnostic refers to a file outside the project: " + d.fileName)
        addIssue(file, plugin.name, d)
      }
    }
    return result
  }
  return { host, files, remap, pluginDiagnostics, physical }
}

export function compile(project, plugins, write = ts.sys.write) {
  const { parsed, tsconfig } = project
  const context = { configFileName: tsconfig, compilerOptions: parsed.options }
  const { host, files, remap, pluginDiagnostics, physical } = createProject(plugins, ts.sys, context)
  const report = diagnostics => {
    if (diagnostics.length) write(ts.formatDiagnostics(diagnostics, {
      getCurrentDirectory: host.getCurrentDirectory, getCanonicalFileName: name => name, getNewLine: () => host.newLine
    }))
  }
  let settings = parsed
  if (parsed.errors.length) { report(parsed.errors); return 1 }
  if (parsed.options.project && parsed.fileNames.length) throw new Error("Project and source files cannot be passed together")
  if (tsconfig && !parsed.fileNames.length) {
    settings = ts.getParsedCommandLineOfConfigFile(tsconfig, parsed.options, { ...host, onUnRecoverableConfigFileDiagnostic: d => report([d]) })
    if (!settings) return 1
  }
  if (settings.errors.length) { report(settings.errors); return 1 }
  const options = settings.options
  if (options.showConfig) {
    const input = {...settings, fileNames:settings.fileNames.map(physical)}
    const configFile = (!parsed.fileNames.length && tsconfig) || resolve("tsconfig.json")
    write(JSON.stringify(ts.convertToTSConfig(input, configFile, ts.sys), null, 4) + ts.sys.newLine)
    return 0
  }
  context.compilerOptions = options
  const compilerHost = ts.createCompilerHost(options)
  Object.assign(compilerHost, { fileExists: host.fileExists, readFile: host.readFile, readDirectory: host.readDirectory, realpath: host.realpath })
  compilerHost.getSourceFile = (path, languageVersionOrOptions) => {
    const text = host.readFile(path)
    return text === undefined ? undefined : ts.createSourceFile(path, text, languageVersionOrOptions)
  }
  const writeOutput = compilerHost.writeFile
  compilerHost.writeFile = (path, text, ...rest) => writeOutput(path, remapOutput(path, text, files, rest[2]), ...rest)
  const program = ts.createProgram({ rootNames: settings.fileNames.map(toVirtual), options, host: compilerHost, projectReferences: settings.projectReferences })
  const diagnostics = []
  let emitted
  if (options.listFilesOnly) {
    diagnostics.push(...program.getConfigFileParsingDiagnostics(), ...program.getSyntacticDiagnostics())
    if (!diagnostics.length) diagnostics.push(...program.getOptionsDiagnostics())
  } else {
    const issues = pluginDiagnostics(program)
    diagnostics.push(...issues, ...ts.getPreEmitDiagnostics(program))
    if (!issues.length) {
      emitted = program.emit()
      diagnostics.push(...emitted.diagnostics)
    }
  }
  report(ts.sortAndDeduplicateDiagnostics(diagnostics.map(remap)))
  if (options.listEmittedFiles) {
    for (const file of emitted?.emittedFiles ?? []) write("TSFILE: " + resolve(file) + ts.sys.newLine)
  }
  if (options.explainFiles) ts.explainFiles(program, line => write(line + ts.sys.newLine))
  else if (options.listFiles || options.listFilesOnly) {
    for (const source of program.getSourceFiles()) write(physical(source.fileName) + ts.sys.newLine)
  }
  return diagnostics.some(d => d.category === ts.DiagnosticCategory.Error) ? 1 : 0
}
