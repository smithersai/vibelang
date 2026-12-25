import { dirname, isAbsolute, parse, relative, resolve, sep } from "node:path"
import { pathToFileURL } from "node:url"
import ts from "typescript"
import { configureCompilerHost, createProject, toVirtual } from "./project.mjs"
import { remapOutput } from "./source-maps.mjs"

export const isRunnableSource = (path) => /\.(?:vibe|[cm]?ts|tsx)$/i.test(path) && !/\.d\.(?:[cm]?ts|[^/\\.]+\.ts)$/i.test(path)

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

function contains(directory, path) {
  const diff = relative(directory, path)
  return diff !== ".." && !diff.startsWith(".." + sep) && !isAbsolute(diff)
}

// Compile the graph before returning any executable code. Outputs stay in
// memory even when the project's build normally writes declarations or JS.
export function compileRuntime(tsconfig, plugins, entries) {
  const extraRoots = [...entries]
  const context = { configFileName: tsconfig }
  const { host, files, remap, pluginDiagnostics, physical } = createProject(plugins, ts.sys, context)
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
  if (!settings) throw new Error("Cannot read TypeScript project: " + tsconfig)
  // An explicit entry is an input even when the config's own globs match none.
  const isEmpty = (d) => d.code === 18002 || d.code === 18003
  check(settings.errors.filter((d) => !extraRoots.length || !isEmpty(d)))
  const { rootDir, rewriteRelativeImportExtensions } = settings.options
  const outsideBuild = extraRoots.length > 0 && (settings.errors.some(isEmpty) ||
    (!!rootDir && extraRoots.some((path) => !contains(rootDir, resolve(path)))))
  const ignored = new Set([
    // The loader forces import rewriting and resolves every edge from the
    // checked graph, so imports the rewriter cannot handle are safe here.
    ...(rewriteRelativeImportExtensions ? [] : [2876, 2877, 2878]),
    // rootDir lays out build output. Nothing is written for a test or script
    // that sits beside it, including a JS input whose output path is itself.
    ...(outsideBuild ? [5011, 5055, 6059] : [])
  ])
  const relevant = (diagnostics) => diagnostics.filter((d) => !ignored.has(d.code))
  context.compilerOptions = settings.options
  const options = {
    ...settings.options,
    rootDir: settings.options.rootDir ?? parse(tsconfig ?? resolve(".")).root,
    noEmit: false,
    // Errors are checked below. TypeScript would also count the ignored ones.
    noEmitOnError: false,
    emitDeclarationOnly: false,
    declaration: false,
    declarationMap: false,
    declarationDir: undefined,
    isolatedDeclarations: false,
    // Keep configured output paths for package import resolution. A JS input
    // without an outDir must never be its own in-memory emit target.
    outDir: settings.options.outDir ?? (settings.options.allowJs
      ? resolve(dirname(tsconfig ?? resolve("tsconfig.json")), ".vibe-runtime") : undefined),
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
  // Both programs share parse settings. Only the runtime program checks and
  // emits the graph. Keep the cache local to this compile and preserve the
  // authored program for package mappings that depend on its output layout.
  const compiler = configureCompilerHost(options, host, { reuseParses: true })
  const rootNames = [...new Set([...settings.fileNames, ...extraRoots].map(toVirtual))]
  // Validate authored options before changing declaration and emit settings.
  const authored = ts.createProgram({ rootNames, options: settings.options, host: compiler,
    projectReferences: settings.projectReferences })
  check(relevant(authored.getOptionsDiagnostics()).map(remap))
  // Even when no declarations are emitted, package imports may name a
  // declaration output. Keep the authored mapping back to its source.
  const resolutionOptions = settings.options.declarationDir ? settings.options : options
  const resolutions = ts.createModuleResolutionCache(
    host.getCurrentDirectory(), ts.createGetCanonicalFileName(ts.sys.useCaseSensitiveFileNames), resolutionOptions
  )
  if (settings.options.declarationDir) {
    compiler.resolveModuleNameLiterals = (literals, file, reference, _options, source) =>
      literals.map(literal => ts.resolveModuleName(
        literal.text, file, resolutionOptions, compiler, resolutions, reference,
        authored.getModeForUsageLocation(source, literal)
      ))
  }
  const program = ts.createProgram({
    oldProgram: authored,
    rootNames,
    options,
    host: compiler,
    projectReferences: settings.projectReferences
  })
  check([...pluginDiagnostics(program), ...relevant(ts.getPreEmitDiagnostics(program)).map(remap)])
  const maps = new Map(),
    outputs = new Map()
  function projectFile(module) {
    if (!module || module.isExternalLibraryImport) return
    const path = resolve(module.resolvedFileName)
    // A source outside the graph is compiled when the program loads it.
    return files.get(path)?.fileName ?? (isRunnableSource(path) ? resolve(physical(path)) : undefined)
  }
  // Conditional exports can give import and require different targets for one
  // specifier, so each syntax has its own edges.
  function resolvedImports(source) {
    // Keep import edges from the checked graph. Runtime resolution must not
    // replace this source with adjacent output from a previous build.
    const imports = { import: new Map(), require: new Map() }
    for (const literal of source.imports ?? []) {
      const specifier = literal.text
      const module = program.getResolvedModuleFromModuleSpecifier(literal, source)?.resolvedModule
      if (!module) continue
      const relative = specifier.startsWith(".")
      const emitted = relative
        ? specifier.replace(/\.[cm]?tsx?$/, () => ts.getOutputExtension(module.resolvedFileName, options))
        : specifier
      const checked = program.getModeForUsageLocation(source, literal)
      for (const [syntax, mode] of [["import", ts.ModuleKind.ESNext], ["require", ts.ModuleKind.CommonJS]]) {
        // createRequire() and a computed import() can reach this specifier with
        // the syntax the checker did not see. Resolve it as TypeScript would.
        const target = projectFile(checked === undefined || checked === mode || relative ? module
          : ts.resolveModuleName(specifier, source.fileName, resolutionOptions, compiler, resolutions, undefined, mode).resolvedModule)
        if (!target) continue
        imports[syntax].set(specifier, target)
        if (emitted !== specifier) imports[syntax].set(emitted, target)
      }
    }
    return imports
  }
  // Node 22's CommonJS translator resolves require() against disk before
  // calling the registered hooks. Give it the checked paths at emit time.
  function resolveRequires(context) {
    return (source) => {
      const original = ts.getOriginalNode(source)
      if (program.getEmitModuleFormatOfFile(original) !== ts.ModuleKind.CommonJS) return source
      const imports = resolvedImports(original)
      function visit(node) {
        if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) &&
          node.expression.text === "require" && node.arguments.length === 1 &&
          ts.isStringLiteral(node.arguments[0])) {
          const target = imports.require.get(node.arguments[0].text)
          if (target) return context.factory.updateCallExpression(node, node.expression, node.typeArguments,
            [context.factory.createStringLiteral(resolve(target))])
        }
        return ts.visitEachChild(node, visit, context)
      }
      return ts.visitNode(source, visit)
    }
  }
  const transforms = process.versions.node.startsWith("22.") ? { after: [resolveRequires] } : undefined
  const result = program.emit(undefined, (name, text, _bom, _error, sources) => {
    if (name.endsWith(".map")) {
      const map = JSON.parse(remapOutput(name, text, files, sources))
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
      // Only a module that executes needs Node-compatible output. A script can
      // share its project with JSX that another tool compiles.
      outputs.set(file.fileName, {
        error: "vibelang/register: " + file.fileName + " must emit Node-compatible JavaScript"
      })
      return
    }
    outputs.set(file.fileName, {
      imports: resolvedImports(source),
      name,
      source: text,
      format: kind === ts.ModuleKind.CommonJS ? "commonjs" : "module"
    })
  }, undefined, undefined, transforms)
  check(relevant(result.diagnostics).map(remap))
  for (const output of outputs.values()) {
    if (output.error) continue
    const map = maps.get(output.name)
    if (map)
      output.source = output.source.replace(
        /\/\/# sourceMappingURL=[^\r\n]*\s*$/,
        "//# sourceMappingURL=data:application/json;base64," + map + "\n"
      )
  }
  return outputs
}
