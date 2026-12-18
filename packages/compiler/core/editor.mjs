// Each editor project uses the compiler's virtual files, transforms, source maps,
// and project-wide plugin checks. Open buffers shadow disk through ts.System.
import { realpathSync, statSync } from "node:fs"
import { registerHooks } from "node:module"
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path"
import { pathToFileURL, fileURLToPath } from "node:url"
import ts from "typescript"
import { TextDocument } from "vscode-languageserver-textdocument"
import { CompletionItemKind, DiagnosticSeverity, FileChangeType } from "vscode-languageserver/node"
import { loadPlugins } from "./index.mjs"
import { createProject, findProject } from "./project.mjs"

const uri = (path) => pathToFileURL(path).href
const contains = (parent, path) => {
  const diff = relative(parent, path)
  return !isAbsolute(diff) && diff !== ".." && !diff.startsWith(".." + sep)
}
const severity = [
  DiagnosticSeverity.Warning,
  DiagnosticSeverity.Error,
  DiagnosticSeverity.Hint,
  DiagnosticSeverity.Information
]
const completionKinds = new Map([
  ["method", CompletionItemKind.Method],
  ["function", CompletionItemKind.Function],
  ["constructor", CompletionItemKind.Constructor],
  ["property", CompletionItemKind.Property],
  ["getter", CompletionItemKind.Property],
  ["setter", CompletionItemKind.Property],
  ["class", CompletionItemKind.Class],
  ["interface", CompletionItemKind.Interface],
  ["type", CompletionItemKind.Interface],
  ["primitive type", CompletionItemKind.Keyword],
  ["type parameter", CompletionItemKind.TypeParameter],
  ["module", CompletionItemKind.Module],
  ["enum", CompletionItemKind.Enum],
  ["enum member", CompletionItemKind.EnumMember],
  ["keyword", CompletionItemKind.Keyword],
  ["const", CompletionItemKind.Constant],
  ["let", CompletionItemKind.Variable],
  ["var", CompletionItemKind.Variable],
  ["parameter", CompletionItemKind.Variable],
  ["alias", CompletionItemKind.Reference],
  ["directory", CompletionItemKind.Folder],
  ["script", CompletionItemKind.File],
  ["JSX attribute", CompletionItemKind.Property]
])
function range(document, start, length) {
  return { start: document.positionAt(start), end: document.positionAt(start + length) }
}

function canonicalPath(filePath) {
  try {
    return realpathSync(filePath)
  } catch {
    return resolve(filePath)
  }
}

// Node caches ESM by URL. Give the local import graph a fresh identity
// only when its files change, not for every ordinary editor notification.
let generation = 0
function revision(filePath) {
  const stat = statSync(filePath, { bigint: true, throwIfNoEntry: false })
  return stat && [stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join("/")
}

async function importEditorPlugin(cache, entry) {
  const previous = cache.get(entry)
  if (previous && [...previous.files].every(([filePath, stamp]) => revision(filePath) === stamp)) {
    return previous.module
  }
  const files = new Map()
  const tag = String(++generation)
  function fresh(url) {
    const filePath = canonicalPath(fileURLToPath(url))
    files.set(filePath, revision(filePath))
    const target = new URL(url)
    target.searchParams.set("vibelangEditor", tag)
    return target.href
  }
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      const result = next(specifier, context)
      if (context.parentURL?.startsWith("file:") &&
          new URL(context.parentURL).searchParams.get("vibelangEditor") === tag &&
          /^(?:\.\.?\/|file:)/.test(specifier) && result.url.startsWith("file:")) {
        return { ...result, url: fresh(result.url) }
      }
      return result
    }
  })
  try {
    const module = await import(fresh(entry))
    cache.set(entry, { files, module })
    return module
  } finally {
    hooks.deregister()
  }
}

export class EditorWorkspace {
  constructor(roots = [process.cwd()]) {
    this.roots = roots.map((root) => resolve(root)).sort((a, b) => b.length - a.length)
    this.documents = new Map()
    this.revisions = new Map()
    this.projects = new Map()
    this.plugins = new Map()
    this.specs = new Map()
    this.configs = new Set()
    this.version = 0
    this.watchingFiles = false
  }
  update(document) {
    const path = resolve(fileURLToPath(document.uri))
    this.documents.set(path, document)
    this.revisions.set(path, ++this.version)
  }
  close(fileName) {
    const path = resolve(fileName)
    this.documents.delete(path)
    this.revisions.delete(path)
    this.version++
  }
  reload() {
    this.version++
    for (const pending of this.projects.values())
      pending.then(
        (project) => project.dispose(),
        () => {}
      )
    this.projects.clear()
    this.specs.clear()
    this.configs.clear()
  }
  handleWatchedFiles(changes) {
    if (!changes?.length) {
      this.reload()
      return true
    }
    const needsReload = changes.some(({ uri: changedUri, type }) => {
      if (type !== FileChangeType.Changed) return true
      if (!changedUri?.startsWith("file:")) return false
      const path = resolve(fileURLToPath(changedUri))
      const real = canonicalPath(path)
      if (path.endsWith(".json") || this.configs.has(path) || this.configs.has(real)) return true
      const name = basename(path)
      if (name === "tsconfig.json" || name === "vibe.config.json" || name === "package.json") return true
      for (const entry of this.plugins.values()) {
        if (entry.files.has(real) || entry.files.has(path)) return true
      }
      return false
    })
    if (needsReload) {
      this.reload()
      return true
    }
    this.version++
    return false
  }
  describe(path) {
    const directory = dirname(path)
    const cached = this.specs.get(directory)
    if (cached) return cached
    const { tsconfig, language } = findProject([], directory)
    const root = tsconfig
      ? dirname(tsconfig)
      : language
        ? dirname(language)
        : (this.roots.find((parent) => contains(parent, path)) ?? directory)
    const spec = { root, tsconfig, language, key: JSON.stringify([root, tsconfig, language]) }
    this.specs.set(directory, spec)
    return spec
  }
  async project(fileName) {
    const spec = this.describe(resolve(fileName))
    if (!this.projects.has(spec.key)) {
      const pending = (async () => {
        const plugins = spec.language
          ? await loadPlugins(
              spec.language,
              (path) => this.configs.add(resolve(path)),
              (url) => importEditorPlugin(this.plugins, url)
            )
          : []
        return new EditorProject(this, spec, plugins)
      })()
      this.projects.set(spec.key, pending)
      pending.catch(() => {
        if (this.projects.get(spec.key) === pending) this.projects.delete(spec.key)
      })
    }
    return this.projects.get(spec.key)
  }
}

class EditorProject {
  constructor(workspace, spec, plugins) {
    this.workspace = workspace
    this.spec = spec
    this.cache = new WeakMap()
    this.diskDocuments = new Map()
    this.pollVersion = 0
    if (spec.tsconfig) workspace.configs.add(resolve(spec.tsconfig))
    if (spec.language) workspace.configs.add(resolve(spec.language))
    const system = {
      ...ts.sys,
      readFile: (path) => workspace.documents.get(resolve(path))?.getText() ?? ts.sys.readFile(path),
      fileExists: (path) => workspace.documents.has(resolve(path)) || ts.sys.fileExists(path)
    }
    const context = { configFileName: spec.tsconfig, compilerOptions: {} }
    this.project = createProject(plugins, system, context)
    this.host = this.project.host
    const settings = spec.tsconfig
      ? ts.getParsedCommandLineOfConfigFile(
          spec.tsconfig,
          {},
          {
            ...this.host,
            onUnRecoverableConfigFileDiagnostic(d) {
              throw new Error(ts.flattenDiagnosticMessageText(d.messageText, "\n"))
            }
          }
        )
      : { options: ts.getDefaultCompilerOptions(), fileNames: [], errors: [] }
    if (!settings) throw new Error("Cannot read TypeScript project in " + spec.root)
    this.settings = settings
    for (const extended of settings.options.configFile?.extendedSourceFiles ?? []) {
      workspace.configs.add(resolve(extended))
    }
    context.compilerOptions = settings.options
    const projectFiles = settings.fileNames.map((path) => this.virtual(path))
    this.service = ts.createLanguageService({
      getCompilationSettings: () => settings.options,
      getScriptFileNames: () => [
        ...new Set([
          ...projectFiles,
          ...[...workspace.documents.keys()]
            .filter((path) => workspace.describe(path).key === spec.key)
            .map((path) => this.virtual(path))
        ])
      ],
      getProjectReferences: () => settings.projectReferences,
      getScriptVersion: (path) => {
        const real = this.physical(path)
        const document = workspace.documents.get(real)
        return document
          ? "buffer:" + workspace.revisions.get(real)
          : "disk:" + (ts.sys.getModifiedTime?.(real)?.getTime() ?? 0)
      },
      // Without a watcher, unchanged buffers say nothing about imports on disk.
      // Let TypeScript consult each script version until registration succeeds,
      // then immediately switch to the workspace version without reloading.
      getProjectVersion: () => (workspace.watchingFiles ? "w:" + workspace.version : "p:" + ++this.pollVersion),
      getScriptSnapshot: (path) => {
        const text = this.host.readFile(path)
        return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text)
      },
      getCurrentDirectory: () => spec.root,
      getDefaultLibFileName: (options) => ts.getDefaultLibFilePath(options),
      fileExists: this.host.fileExists,
      readFile: this.host.readFile,
      readDirectory: this.host.readDirectory,
      realpath: this.host.realpath,
      directoryExists: this.host.directoryExists,
      getDirectories: this.host.getDirectories,
      useCaseSensitiveFileNames: () => ts.sys.useCaseSensitiveFileNames
    })
  }
  virtual(path) {
    return this.project && path.endsWith(".vibe") ? path + ".ts" : path
  }
  physical(path) {
    path = resolve(path)
    if (this.project && path.endsWith(".vibe.ts")) {
      const real = path.slice(0, -3)
      if (this.workspace.documents.has(real) || ts.sys.fileExists(real)) return real
    }
    return path
  }
  document(path) {
    path = this.physical(path)
    const open = this.workspace.documents.get(path)
    if (open) return open
    const text = ts.sys.readFile(path)
    if (text === undefined) return undefined
    let doc = this.diskDocuments.get(path)
    if (doc?.getText() !== text) {
      doc = TextDocument.create(uri(path), "typescript", 0, text)
      this.diskDocuments.set(path, doc)
    }
    return doc
  }
  projected(path) {
    return this.project?.files.get(resolve(path))
  }

  // Input/output coordinates are UTF-16 positions in authored documents. An
  // opaque replacement may anchor a diagnostic but cannot receive a rename.
  position(file, pos) {
    const path = this.virtual(resolve(file))
    const program = this.service.getProgram()
    if (!program?.getSourceFile(path)) return undefined
    const doc = this.document(file)
    if (!doc) return undefined
    const offset = doc.offsetAt(pos)
    const projection = this.projected(path)
    if (!projection) return { path, offset }
    const generated = projection.generatedPosition(offset)
    if (
      !projection.isEditableSpan(generated, 0) ||
      (projection.originalPosition(generated) !== offset &&
        projection.originalPosition(generated, true) !== offset)
    )
      return undefined
    return { path, offset: generated }
  }
  location(path, span, editable = false) {
    const doc = this.document(path)
    if (!doc) return undefined
    const projection = this.projected(path)
    if (!projection) return { uri: doc.uri, range: range(doc, span.start, span.length) }
    if (editable && !projection.isEditableSpan(span.start, span.length)) return undefined
    const start = projection.originalPosition(span.start)
    const end = projection.originalPosition(span.start + span.length, true)
    return { uri: doc.uri, range: range(doc, start, Math.max(0, end - start)) }
  }
  diagnostics(file) {
    const path = this.virtual(resolve(file)),
      doc = this.document(file)
    const program = this.service.getProgram()
    if (!doc || !program?.getSourceFile(path)) return []
    let plugin = this.cache.get(program)
    if (!plugin) {
      plugin = this.project?.pluginDiagnostics(program) ?? []
      this.cache.set(program, plugin)
    }
    const pluginSet = new Set(plugin)
    const physical = this.physical(file)
    const native = [...this.service.getSyntacticDiagnostics(path), ...this.service.getSemanticDiagnostics(path)]
    const diagnostics = [
      ...this.settings.errors.filter((issue) => issue.code !== 18003),
      ...native.map((issue) => this.project?.remap(issue) ?? issue),
      ...plugin.filter((issue) => issue.file && resolve(issue.file.fileName) === physical)
    ]
    return ts.sortAndDeduplicateDiagnostics(diagnostics).map((issue) => {
      const inDocument = issue.file && resolve(issue.file.fileName) === physical
      const start = inDocument ? (issue.start ?? 0) : 0
      const result = {
        range: range(doc, start, inDocument ? (issue.length ?? 0) : 0),
        severity: severity[issue.category],
        code: issue.code,
        source: pluginSet.has(issue) ? "vibelang" : "typescript",
        message: ts.flattenDiagnosticMessageText(issue.messageText, "\n")
      }
      if (issue.relatedInformation)
        result.relatedInformation = issue.relatedInformation.flatMap((related) => {
          const target = related.file && this.document(related.file.fileName)
          return target
            ? [
                {
                  location: { uri: target.uri, range: range(target, related.start ?? 0, related.length ?? 0) },
                  message: ts.flattenDiagnosticMessageText(related.messageText, "\n")
                }
              ]
            : []
        })
      return result
    })
  }
  completions(file, pos) {
    const cursor = this.position(file, pos)
    if (!cursor) return []
    const info = this.service.getCompletionsAtPosition(cursor.path, cursor.offset, {
      includeCompletionsForModuleExports: false
    })
    return (info?.entries ?? []).flatMap((entry) => {
      const item = {
        label: entry.name,
        sortText: entry.sortText,
        kind: completionKinds.get(entry.kind) ?? CompletionItemKind.Text
      }
      const span = entry.replacementSpan ?? info.optionalReplacementSpan
      if (span) {
        const target = this.location(cursor.path, span, true)
        if (!target) return []
        item.textEdit = { range: target.range, newText: entry.insertText ?? entry.name }
      }
      return [item]
    })
  }
  hover(file, pos) {
    const cursor = this.position(file, pos)
    if (!cursor) return null
    const info = this.service.getQuickInfoAtPosition(cursor.path, cursor.offset)
    const target = info && this.location(cursor.path, info.textSpan, true)
    if (!target) return null
    const value = ts.displayPartsToString(info.displayParts)
    const docs = ts.displayPartsToString(info.documentation)
    return { contents: [{ language: "typescript", value }, ...(docs ? [docs] : [])], range: target.range }
  }
  definitions(file, pos) {
    const cursor = this.position(file, pos)
    if (!cursor) return []
    const result = this.service.getDefinitionAtPosition(cursor.path, cursor.offset) ?? []
    return result.flatMap((d) => this.location(d.fileName, d.textSpan) ?? [])
  }
  typeDefinitions(file, pos) {
    const cursor = this.position(file, pos)
    if (!cursor) return []
    const result = this.service.getTypeDefinitionAtPosition(cursor.path, cursor.offset) ?? []
    return result.flatMap((d) => this.location(d.fileName, d.textSpan) ?? [])
  }
  references(file, pos, includeDeclaration = true) {
    const cursor = this.position(file, pos)
    if (!cursor) return []
    const groups = this.service.findReferences(cursor.path, cursor.offset) ?? []
    const seen = new Set()
    const result = []
    for (const group of groups) {
      for (const ref of group.references) {
        if (!includeDeclaration && ref.isDefinition) continue
        const loc = this.location(ref.fileName, ref.textSpan)
        if (!loc) continue
        const key = `${loc.uri}:${loc.range.start.line}:${loc.range.start.character}:${loc.range.end.line}:${loc.range.end.character}`
        if (seen.has(key)) continue
        seen.add(key)
        result.push(loc)
      }
    }
    return result
  }
  signatureHelp(file, pos) {
    const cursor = this.position(file, pos)
    if (!cursor) return null
    const help = this.service.getSignatureHelpItems(cursor.path, cursor.offset, undefined)
    if (!help) return null
    return {
      activeSignature: help.selectedItemIndex,
      activeParameter: help.argumentIndex,
      signatures: help.items.map((item) => {
        const prefix = ts.displayPartsToString(item.prefixDisplayParts)
        const separator = ts.displayPartsToString(item.separatorDisplayParts)
        const suffix = ts.displayPartsToString(item.suffixDisplayParts)
        const parameters = item.parameters.map((param) => ({
          label: ts.displayPartsToString(param.displayParts),
          documentation: ts.displayPartsToString(param.documentation) || undefined
        }))
        return {
          label: prefix + parameters.map((p) => p.label).join(separator) + suffix,
          documentation: ts.displayPartsToString(item.documentation) || undefined,
          parameters
        }
      })
    }
  }
  prepareRename(file, pos) {
    const cursor = this.position(file, pos)
    if (!cursor) return null
    const info = this.service.getRenameInfo(cursor.path, cursor.offset, { allowRenameOfImportPath: false })
    if (!info.canRename) return null
    return this.location(cursor.path, info.triggerSpan, true)?.range ?? null
  }
  rename(file, pos, newName) {
    const cursor = this.position(file, pos)
    if (!cursor || !this.prepareRename(file, pos)) return null
    const locations = this.service.findRenameLocations(cursor.path, cursor.offset, false, false, {
      providePrefixAndSuffixTextForRename: true
    })
    if (!locations?.length) return null
    const changes = Object.create(null)
    for (const loc of locations) {
      const target = this.location(loc.fileName, loc.textSpan, true)
      if (!target) return null
      const edits = (changes[target.uri] ??= [])
      edits.push({ range: target.range, newText: (loc.prefixText ?? "") + newName + (loc.suffixText ?? "") })
    }
    return { changes }
  }
  dispose() {
    this.service.dispose()
  }
}
