import { dirname, resolve } from "node:path"
import { remapOutput } from "./source-maps.mjs"
import ts from "typescript"
import { transformSource } from "./index.mjs"

export function findProject(args, cwd) {
  const parsed = ts.parseCommandLine(args)
  const target = parsed.options.project
  const config = target ? resolve(cwd, target) : ts.findConfigFile(cwd, ts.sys.fileExists)
  const tsconfig = config && ts.sys.directoryExists(config) ? resolve(config, "tsconfig.json") : config
  const start = tsconfig ? dirname(tsconfig) : cwd
  const language = ts.findConfigFile(start, ts.sys.fileExists, "vibe.config.json")
  return { parsed, tsconfig, language }
}

export function usesVibeFiles({ parsed, tsconfig }) {
  if (parsed.fileNames.length) return parsed.fileNames.some(path => path.endsWith(".vibe"))
  if (!tsconfig) return false
  let found = false
  const host = {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic() {},
    readDirectory(path, extensions, exclude, include, depth) {
      const files = ts.sys.readDirectory(path, [".vibe"], exclude, include, depth)
      found ||= files.length > 0
      return files.map(toVirtual)
    }
  }
  const config = ts.getParsedCommandLineOfConfigFile(tsconfig, parsed.options, host)
  return found || !!config?.fileNames.some(path => path.endsWith(".vibe"))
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
    const transformed = transformSource(real, original, plugins, context)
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
      for (const d of plugin.checkProject({program, typescript: ts, sources, sourcePath, options})) {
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
  const { host, files, remap, pluginDiagnostics } = createProject(plugins, ts.sys, context)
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
  const issues = pluginDiagnostics(program)
  const diagnostics = ts.getPreEmitDiagnostics(program).map(remap)
  if (!issues.length) diagnostics.push(...program.emit().diagnostics.map(remap))
  report([...issues, ...diagnostics])
  return issues.length || diagnostics.some(d => d.category === ts.DiagnosticCategory.Error) ? 1 : 0
}
