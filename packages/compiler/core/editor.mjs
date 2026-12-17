// Each editor project uses the compiler's virtual files, transforms, source maps,
// and project-wide plugin checks. Open buffers shadow disk through ts.System.
import { statSync } from "node:fs"
import { registerHooks } from "node:module"
import { dirname, isAbsolute, relative, resolve, sep } from "node:path"
import { pathToFileURL, fileURLToPath } from "node:url"
import ts from "typescript"
import { TextDocument } from "vscode-languageserver-textdocument"
import { CompletionItemKind, DiagnosticSeverity } from "vscode-languageserver/node"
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
  ["property", CompletionItemKind.Property],
  ["class", CompletionItemKind.Class],
  ["interface", CompletionItemKind.Interface],
  ["module", CompletionItemKind.Module],
  ["enum", CompletionItemKind.Enum],
  ["keyword", CompletionItemKind.Keyword],
  ["const", CompletionItemKind.Constant],
  ["let", CompletionItemKind.Variable],
  ["var", CompletionItemKind.Variable],
  ["parameter", CompletionItemKind.Variable],
  ["alias", CompletionItemKind.Reference]
])
function range(document, start, length) {
  return { start: document.positionAt(start), end: document.positionAt(start + length) }
}

// Node caches ESM by URL. Give the local import graph a fresh identity
// only when its files change, not for every ordinary editor notification.
let generation = 0
function revision(url) {
  const stat = statSync(new URL(url), { bigint: true, throwIfNoEntry: false })
  return stat && [stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join("/")
}

async function importEditorPlugin(cache, entry) {
  const previous = cache.get(entry)
  if (previous && [...previous.files].every(([url, stamp]) => revision(url) === stamp)) {
    return previous.module
  }
  const files = new Map()
  const tag = String(++generation)
  function fresh(url) {
    files.set(url, revision(url))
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
    this.version = 0
    this.watchingFiles = false
  }
  update(document) {
    const path = fileURLToPath(document.uri)
    this.documents.set(path, document)
    this.revisions.set(path, ++this.version)
  }
  close(fileName) {
    this.documents.delete(resolve(fileName))
    this.revisions.delete(resolve(fileName))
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
  }
  describe(path) {
    const directory = dirname(path)
    const { tsconfig, language } = findProject([], directory)
    const root = tsconfig
      ? dirname(tsconfig)
      : language
        ? dirname(language)
        : (this.roots.find((parent) => contains(parent, path)) ?? directory)
    return { root, tsconfig, language, key: JSON.stringify([root, tsconfig, language]) }
  }
  async project(fileName) {
    const spec = this.describe(resolve(fileName))
    if (!this.projects.has(spec.key)) {
      const pending = (async () =>
        new EditorProject(this, spec, spec.language ? await loadPlugins(spec.language, undefined, url => importEditorPlugin(this.plugins, url)) : []))()
      this.projects.set(spec.key, pending)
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
      // Let TypeScript consult each script version until registration succeeds.
      getProjectVersion: workspace.watchingFiles ? () => String(workspace.version) : undefined,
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
    const physical = resolve(file)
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
        source: plugin.includes(issue) ? "vibelang" : "typescript",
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
