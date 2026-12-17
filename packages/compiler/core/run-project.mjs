import { dirname, parse, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import ts from "typescript"
import { createProject } from "./project.mjs"
import { remapOutput } from "./source-maps.mjs"

const virtual = (path) => (path.endsWith(".vibe") ? path + ".ts" : path)
export const isRunnableSource = (path) => /\.(?:vibe|[cm]?ts|tsx)$/.test(path) && !/\.d\.[cm]?ts$/.test(path)

function check(diagnostics) {
  const errors = diagnostics.filter((d) => d.category === ts.DiagnosticCategory.Error)
  if (!errors.length) return
  const text = ts.formatDiagnostics(errors, {
    getCurrentDirectory: ts.sys.getCurrentDirectory,
    getCanonicalFileName: (path) => path,
    getNewLine: () => "\n"
  })
  throw Object.assign(new Error("VibeLang project did not compile\n" + text.trimEnd()), {
    code: "ERR_VIBELANG_COMPILE"
  })
}

// Compile the graph before returning any executable code. Outputs stay in
// memory even when the project's build normally writes declarations or JS.
export function compileRuntime(tsconfig, plugins, extraRoots) {
  const context = { configFileName: tsconfig }
  const { host, files, remap, pluginDiagnostics } = createProject(plugins, ts.sys, context)
  const settings = tsconfig
    ? ts.getParsedCommandLineOfConfigFile(
        tsconfig,
        {},
        { ...host, onUnRecoverableConfigFileDiagnostic: (d) => check([d]) }
      )
    : {
        options: { module: ts.ModuleKind.NodeNext, target: ts.ScriptTarget.ES2022, strict: true },
        fileNames: [],
        errors: []
      }
  check(settings.errors)
  context.compilerOptions = settings.options
  const options = {
    ...settings.options,
    rootDir: settings.options.rootDir ?? parse(tsconfig ?? resolve(".")).root,
    noEmit: false,
    emitDeclarationOnly: false,
    declaration: false,
    declarationMap: false,
    declarationDir: undefined,
    isolatedDeclarations: false,
    // Keep configured output paths for package import resolution. A JS input
    // without an outDir must never be its own in-memory emit target.
    outDir: settings.options.outDir ?? (settings.options.allowJs
      ? resolve(dirname(tsconfig), ".vibe-runtime") : undefined),
    composite: false,
    incremental: false,
    tsBuildInfoFile: undefined,
    rewriteRelativeImportExtensions: true,
    sourceMap: true,
    inlineSources: true,
    inlineSourceMap: false,
    sourceRoot: undefined,
    mapRoot: undefined
  }
  const compiler = ts.createCompilerHost(options)
  Object.assign(compiler, {
    fileExists: host.fileExists,
    readFile: host.readFile,
    realpath: host.realpath,
    readDirectory: host.readDirectory
  })
  compiler.getSourceFile = (path, language) => {
    const text = host.readFile(path)
    return text === undefined ? undefined : ts.createSourceFile(path, text, language)
  }
  const rootNames = [...new Set([...settings.fileNames, ...extraRoots].map(virtual))]
  // Validate authored options before changing declaration and emit settings.
  const authored = ts.createProgram({ rootNames, options: settings.options, host: compiler,
    projectReferences: settings.projectReferences })
  check(authored.getOptionsDiagnostics().map(remap))
  const program = ts.createProgram({
    oldProgram: authored,
    rootNames,
    options,
    host: compiler,
    projectReferences: settings.projectReferences
  })
  check([...pluginDiagnostics(program), ...ts.getPreEmitDiagnostics(program).map(remap)])
  const maps = new Map(),
    outputs = new Map()
  const result = program.emit(undefined, (name, text, _bom, _error, sources) => {
    if (name.endsWith(".map")) {
      const map = JSON.parse(remapOutput(name, text, files))
      map.sources = map.sources.map((source) => pathToFileURL(resolve(dirname(name), source)).href)
      delete map.sourceRoot
      maps.set(name.slice(0, -4), Buffer.from(JSON.stringify(map)).toString("base64"))
      return
    }
    if (!sources?.length || !/\.[cm]?jsx?$/.test(name)) return
    const source = sources[0]
    const file = files.get(resolve(source.fileName))
    if (!file) return
    const kind = program.getEmitModuleFormatOfFile(source)
    if (
      [ts.ModuleKind.AMD, ts.ModuleKind.UMD, ts.ModuleKind.System].includes(kind) ||
      name.endsWith(".jsx")
    ) {
      throw new Error("vibelang/register: " + file.fileName + " must emit Node-compatible JavaScript")
    }
    // Keep import edges from the checked graph. Runtime resolution must not
    // replace this source with adjacent output from a previous build.
    const imports = new Map()
    for (const literal of source.imports ?? []) {
      const specifier = literal.text
      if (!/^(?:\.\.?\/|#)/.test(specifier)) continue
      const module = program.getResolvedModuleFromModuleSpecifier(literal, source)?.resolvedModule
      const target = module && files.get(resolve(module.resolvedFileName))
      if (!target) continue
      imports.set(specifier, target.fileName)
      const emitted = specifier.startsWith(".")
        ? specifier.replace(/\.[cm]?tsx?$/, () => ts.getOutputExtension(module.resolvedFileName, options))
        : specifier
      if (emitted !== specifier) imports.set(emitted, target.fileName)
    }
    outputs.set(file.fileName, {
      imports,
      name,
      source: text,
      format: kind === ts.ModuleKind.CommonJS ? "commonjs" : "module"
    })
  })
  check(result.diagnostics.map(remap))
  for (const output of outputs.values()) {
    const map = maps.get(output.name)
    if (map)
      output.source = output.source.replace(
        /\/\/# sourceMappingURL=[^\r\n]*\s*$/,
        "//# sourceMappingURL=data:application/json;base64," + map + "\n"
      )
  }
  return outputs
}
