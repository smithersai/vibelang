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

// Match TypeScript's path identity while retaining the original spelling for I/O.
const canonicalFileName = ts.createGetCanonicalFileName(ts.sys.useCaseSensitiveFileNames)
export const pathKey = path => canonicalFileName(resolve(path))

// A solution config, such as the one Vite scaffolds, only lists references. A
// file then belongs to the referenced project that includes it, with that
// project's options and plugins. "inputs" caches what each config lists.
export function owningConfig(tsconfig, file, inputs) {
  const target = pathKey(toVirtual(file))
  const configs = new Set([tsconfig])
  for (const config of configs) {
    const key = pathKey(config)
    let project = inputs.get(key)
    if (!project) {
      const listed = ts.readConfigFile(config, ts.sys.readFile).config?.references
      const references = (Array.isArray(listed) ? listed : []).filter(ref => typeof ref?.path === "string")
        .map(ref => resolve(ts.resolveProjectReferencePath({ path: resolve(dirname(config), ref.path) })))
      project = { references }
      inputs.set(key, project)
    }
    // Listing files can walk a large tree, and most configs have nowhere else to look.
    if (config === tsconfig && !project.references.length) break
    project.files ??= new Set(parseReference(config, createProject([]).host)?.fileNames.map(pathKey))
    if (project.files.has(target)) return config
    for (const reference of project.references) configs.add(reference)
  }
  return tsconfig
}

// A TypeScript root can transitively import a .vibe file outside the
// configured globs. Probe resolution without adding roots or checking types.
export function needsVirtualHost(settings) {
  if (!settings) return false
  if (settings.fileNames.some(name => name.endsWith(".vibe"))) return true
  const options = { ...settings.options, noLib: true, types: [], skipLibCheck: true, skipDefaultLibCheck: true }
  const host = ts.createCompilerHost(options)
  let found = false
  const exists = host.fileExists
  const getSourceFile = host.getSourceFile
  function virtual(path) {
    if (path.endsWith(".vibe.ts") && exists(path.slice(0, -3))) found = true
  }
  for (const path of settings.fileNames) virtual(path)
  if (found) return true
  host.fileExists = path => {
    if (found) return false
    virtual(path)
    return found ? false : exists(path)
  }
  host.getSourceFile = (path, ...rest) => {
    if (found) return undefined
    if (/(?:^|[\\/])node_modules[\\/]/.test(path) && isDeclaration(path)) return undefined
    return getSourceFile(path, ...rest)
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
const isDeclaration = path => /\.d\.(?:[mc]?ts|[^/\\.]+\.ts)$/i.test(path)
const isSource = path => /\.(?:tsx?|[mc]ts)$/i.test(path) && !isDeclaration(path)

// Literal "files" entries bypass readDirectory. Give a referenced project's
// inputs the same virtual names its imports resolve to, or TypeScript treats
// them as sources of the importing project instead of using their declarations.
export function parseReference(path, host) {
  const settings = ts.getParsedCommandLineOfConfigFile(path, {}, { ...host, onUnRecoverableConfigFileDiagnostic() {} })
  if (settings) settings.fileNames = settings.fileNames.map(toVirtual)
  return settings
}

export function configureCompilerHost(options, host) {
  const compilerHost = ts.createCompilerHost(options)
  Object.assign(compilerHost, {
    fileExists: host.fileExists,
    readFile: host.readFile,
    readDirectory: host.readDirectory,
    realpath: host.realpath,
    getParsedCommandLine: path => parseReference(path, host)
  })
  compilerHost.getSourceFile = (path, languageVersionOrOptions) => {
    const text = host.readFile(path)
    return text === undefined ? undefined : ts.createSourceFile(path, text, languageVersionOrOptions)
  }
  return compilerHost
}

const conflict = path => new Error("Conflicting source names: " + path + " and " + path.slice(0, -3))
// Contract errors already start with the plugin's name, as diagnostics do.
function failureMessage(name, error) {
  const message = String(error?.message || error)
  return message.startsWith(name + ": ") ? message.slice(name.length + 2) : message
}

// Build and watch hosts pass onFailure to get a diagnostic that blocks emit.
// An exception would make TypeScript compile the file as empty text, or end
// the watch. Hosts without onFailure keep receiving the exception.
export function createProject(plugins, system = ts.sys, context = {}, onFailure, ownerOf = () => undefined) {
  const files = new Map()
  function physical(path) {
    if (path.endsWith(".vibe.ts") && system.fileExists(path.slice(0, -3))) {
      if (!onFailure && system.fileExists(path)) throw conflict(path)
      return path.slice(0, -3)
    }
    return path
  }
  function transformReference(real, original, owner) {
    try {
      return transformSource(real, original, owner.plugins, { ...owner.context, projectCheck: true })
    } catch {
      // The owner reports its failing plugin. Keep the importing project usable.
      return { ...transformSource(real, original, []), failed: true }
    }
  }
  function readFile(path) {
    const real = physical(path)
    const original = system.readFile(real)
    if (original === undefined) {
      files.delete(resolve(path))
      return undefined
    }
    if (!isSource(path) || /(?:^|[\\/])node_modules[\\/]/.test(real)) return original
    const key = resolve(path)
    const owner = ownerOf(key)
    const cached = files.get(key)
    // A plugin can read other files, so try a failed transform again.
    if (cached?.original === original && cached.owner === owner && !cached.failed) return cached.source
    let transformed, stage
    try {
      transformed = owner ? transformReference(real, original, owner) : transformSource(real, original, plugins, { ...context, projectCheck: true }, name => { stage = name })
    } catch (error) {
      if (!onFailure) throw error
      onFailure(error)
      // Authored text keeps this file's imports resolved and watched.
      transformed = { ...transformSource(real, original, []), failed: true,
        diagnostics: [{ plugin: stage, start: 0, length: 0, message: failureMessage(stage, error) }] }
    }
    files.set(key, { ...transformed, original, fileName: resolve(real), owner })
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

  const canonicalName = ts.createGetCanonicalFileName(system.useCaseSensitiveFileNames)
  function authored(file) {
    if (file.authored) return file.authored
    const kind = file.fileName.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
    const source = ts.createSourceFile(file.fileName, file.original, ts.ScriptTarget.Latest, false, kind)
    // TypeScript sorts and deduplicates diagnostics by "path", which only a
    // program assigns. Without it, equal errors in two files are duplicates.
    source.path = ts.toPath(file.fileName, "", canonicalName)
    return file.authored = source
  }
  function remap(diagnostic) {
    const related = diagnostic.relatedInformation?.map(remap)
    const file = diagnostic.file && files.get(resolve(diagnostic.file.fileName))
    if (!file || file.authored === diagnostic.file || diagnostic.start === undefined) {
      return related ? { ...diagnostic, relatedInformation: related } : diagnostic
    }
    const start = file.originalPosition(diagnostic.start)
    const end = file.originalPosition(diagnostic.start + (diagnostic.length ?? 0), true)
    return { ...diagnostic, file: authored(file), start, length: Math.max(0, end - start),
      relatedInformation: related }
  }
  // TypeScript computes a code fix against generated text. Return the same fix
  // for the authored text, or undefined unless transforming the fixed source
  // gives the text TypeScript intended. Numbers may differ, because a plugin can
  // put a source offset in a generated name.
  function authoredChanges(path, changes) {
    const file = files.get(resolve(path))
    if (!file) return changes
    if (changes.some(({ span }) => span.length && !file.isEditableSpan(span.start, span.length))) return undefined
    const owner = file.owner ?? { plugins, context }
    const apply = (text, edits) => edits.reduceRight((after, { span, newText }) =>
      after.slice(0, span.start) + newText + after.slice(span.start + span.length), text)
    const comparable = text => text.replace(/\d+/g, "0")
    const intended = apply(file.source, changes)
    // A fix that prints such a name goes stale when the offset moves.
    const printed = changes.flatMap(({ newText }) => newText.match(/[\w$]*\d[\w$]*/g) ?? [])
    const stale = printed.some(word => file.source.includes(word) && !file.original.includes(word))
    // An insertion beside deleted text can go on either side of that text.
    const after = changes.map(({ span }) => file.originalPosition(span.start))
    const before = after.map((start, i) => (changes[i].span.length ? undefined : file.replacedFrom(start - 1)) ?? start)
    for (const starts of before.some((start, i) => start !== after[i]) ? [after, before] : [after]) {
      const result = changes.map(({ span, newText }, i) => ({ span: { start: starts[i], length: span.length }, newText }))
      try {
        const fixed = transformSource(file.fileName, apply(file.original, result), owner.plugins, { ...owner.context, projectCheck: true })
        if (comparable(fixed.source) !== comparable(intended)) continue
        if (!stale || fixed.source === intended) return result
      } catch {
        // The plugin rejects this edit.
      }
    }
    return undefined
  }
  const transformFailed = program => program.getSourceFiles().some(source => files.get(resolve(source.fileName))?.failed)
  function pluginDiagnostics(program, observe) {
    const result = []
    const sources = new Map()
    const byPath = new Map()
    const own = path => {
      const file = files.get(resolve(path))
      return file?.owner ? undefined : file
    }
    const sourcePath = path => own(path)?.fileName
    function addIssue(file, name, d) {
      if (!d || !Number.isInteger(d.start) || !Number.isInteger(d.length) || d.start < 0 || d.length < 0 ||
          d.start + d.length > file.original.length || typeof d.message !== "string") {
        throw new Error(name + ": invalid diagnostic in " + file.fileName)
      }
      result.push({
        category: ts.DiagnosticCategory.Error, code: typeof d.code === "number" ? d.code : 95001,
        file: authored(file), start: d.start, length: d.length,
        messageText: name + (typeof d.code === "string" ? " " + d.code : "") + ": " + d.message
      })
    }
    let localTransformFailed = false
    for (const generated of program.getSourceFiles()) {
      const file = own(generated.fileName)
      if (!file) continue
      if (file.failed) localTransformFailed = true
      sources.set(file.fileName, file.original)
      byPath.set(file.fileName, file)
      for (const d of file.diagnostics) addIssue(file, d.plugin, d)
      const twin = file.fileName + ".ts"
      if (onFailure && twin.endsWith(".vibe.ts")) {
        // A twin can appear or disappear without a write to the watched source.
        observe?.(twin)
        if (!system.fileExists(twin)) continue
        const error = conflict(twin)
        onFailure(error)
        addIssue(file, "vibe", { start: 0, length: 0, message: error.message })
      }
    }
    // Only local files supply stage inputs. A failed reference is checked by its owner.
    if (localTransformFailed) return result
    function checkPlugin({plugin, options}) {
      if (!plugin.checkProject) return
      const stageInput = path => {
        const real = resolve(path)
        const file = byPath.get(real) ?? byPath.get(sourcePath(real))
        return file?.inputs.get(plugin.name)
      }
      const reported = plugin.checkProject({program, typescript: ts, sources, sourcePath, stageInput, options})
      if (!Array.isArray(reported)) {
        throw new Error(plugin.name + ": checkProject must return an array of diagnostics")
      }
      for (const d of reported) {
        if (!d || typeof d.fileName !== "string") throw new Error(plugin.name + ": invalid diagnostic")
        const file = byPath.get(resolve(d.fileName))
        if (!file && files.get(toVirtual(resolve(d.fileName)))?.owner) continue
        if (!file) throw new Error(plugin.name + ": diagnostic refers to a file outside the project: " + d.fileName)
        addIssue(file, plugin.name, d)
      }
    }
    for (const entry of plugins) {
      try {
        checkPlugin(entry)
      } catch (error) {
        if (!onFailure) throw error
        onFailure(error)
        const { name } = entry.plugin
        result.push({
          category: ts.DiagnosticCategory.Error, code: 95001, file: undefined, start: undefined, length: undefined,
          messageText: name + ": " + failureMessage(name, error)
        })
      }
    }
    return result
  }
  return { host, files, remap, authoredChanges, pluginDiagnostics, transformFailed, physical }
}

export function compile(project, plugins, write = ts.sys.write) {
  const { parsed, tsconfig } = project
  const context = { configFileName: tsconfig, compilerOptions: parsed.options }
  const { host, files, remap, pluginDiagnostics, physical } = createProject(plugins, ts.sys, context)
  let pretty = parsed.options.pretty
  const formatHost = {
    getCurrentDirectory: host.getCurrentDirectory, getCanonicalFileName: name => name, getNewLine: () => host.newLine
  }
  const report = diagnostics => {
    if (!diagnostics.length) return
    const usePretty = pretty ?? (write === ts.sys.write && !!ts.sys.writeOutputIsTTY?.() && !process.env.NO_COLOR)
    write(usePretty
      ? ts.formatDiagnosticsWithColorAndContext(diagnostics, formatHost)
      : ts.formatDiagnostics(diagnostics, formatHost))
  }
  let settings = parsed
  if (parsed.errors.length) { report(parsed.errors); return 1 }
  if (parsed.options.project && parsed.fileNames.length) throw new Error("Project and source files cannot be passed together")
  if (tsconfig && !parsed.fileNames.length) {
    settings = ts.getParsedCommandLineOfConfigFile(tsconfig, parsed.options, { ...host, onUnRecoverableConfigFileDiagnostic: d => report([d]) })
    if (!settings) return 1
  }
  pretty = settings.options.pretty
  if (settings.errors.length) { report(settings.errors); return 1 }
  const options = settings.options
  if (options.showConfig) {
    const input = {...settings, fileNames:settings.fileNames.map(physical)}
    const configFile = (!parsed.fileNames.length && tsconfig) || resolve("tsconfig.json")
    write(JSON.stringify(ts.convertToTSConfig(input, configFile, ts.sys), null, 4) + ts.sys.newLine)
    return 0
  }
  context.compilerOptions = options
  const compilerHost = configureCompilerHost(options, host)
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
  if (!diagnostics.some(d => d.category === ts.DiagnosticCategory.Error)) return 0
  return !emitted || emitted.emitSkipped
    ? ts.ExitStatus.DiagnosticsPresent_OutputsSkipped
    : ts.ExitStatus.DiagnosticsPresent_OutputsGenerated
}
