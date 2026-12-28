// Each editor project uses the compiler's virtual files, transforms, source maps,
// and project-wide plugin checks. Open buffers shadow disk through ts.System.
import { statSync } from "node:fs"
import { registerHooks } from "node:module"
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path"
import { pathToFileURL, fileURLToPath } from "node:url"
import ts from "typescript"
import { TextDocument } from "vscode-languageserver-textdocument"
import { CodeActionKind, CompletionItemKind, FileChangeType, MarkupKind } from "vscode-languageserver/node"
import {
  canonicalPath,
  completionKinds,
  formatCompletionDetails,
  formatHover,
  formatSettings,
  formatSignatureHelp,
  highlightKind,
  mapNavigationTree,
  range,
  samePosition,
  severity
} from "./editor-protocol.mjs"
import { loadPlugins, pluginKeywords } from "./index.mjs"
import { createProject, findProject, languageConfig, owningConfig, pathKey } from "./project.mjs"

const uri = (path) => pathToFileURL(path).href
const contains = (parent, path) => {
  const diff = relative(parent, path)
  return !isAbsolute(diff) && diff !== ".." && !diff.startsWith(".." + sep)
}

// Node caches ESM by URL. Give the local import graph a fresh identity
// only when its files change, not for every ordinary editor notification.
let generation = 0
function revision(filePath) {
  const stat = statSync(filePath, { bigint: true, throwIfNoEntry: false })
  return stat && [stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join("/")
}

async function importEditorPlugin(cache, entry, observe) {
  const previous = cache.get(entry)
  if (previous && [...previous.files].every(([filePath, stamp]) => revision(filePath) === stamp)) {
    return previous.module
  }
  const files = new Map()
  const tag = String(++generation)
  function fresh(url) {
    const filePath = canonicalPath(fileURLToPath(url))
    // Watch even a dependency which throws before the module can be cached.
    observe(filePath)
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
    this.owners = new Map()
    this.inputs = new Map()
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
    this.owners.clear()
    this.inputs.clear()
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
    let spec = this.specs.get(directory)
    if (!spec) {
      spec = this.specify(findProject([], directory), path)
      this.specs.set(directory, spec)
    }
    if (!spec.tsconfig) return spec
    let owner = this.owners.get(path)
    if (!owner) {
      const tsconfig = owningConfig(spec.tsconfig, path, this.inputs)
      owner = tsconfig === spec.tsconfig
        ? spec
        : this.specify({ tsconfig, language: languageConfig(tsconfig, dirname(tsconfig)) }, path)
      this.owners.set(path, owner)
    }
    return owner
  }
  specify({ tsconfig, language }, path) {
    const root = tsconfig
      ? dirname(tsconfig)
      : language
        ? dirname(language)
        : (this.roots.find((parent) => contains(parent, path)) ?? dirname(path))
    return { root, tsconfig, language, key: JSON.stringify([root, tsconfig, language]) }
  }
  async loadPlugins(language) {
    if (!language) return []
    return loadPlugins(
      language,
      (path) => this.configs.add(resolve(path)),
      (url) => importEditorPlugin(this.plugins, url, (path) => this.configs.add(path))
    )
  }
  async project(fileName) {
    const spec = this.describe(resolve(fileName))
    if (!this.projects.has(spec.key)) {
      const pending = (async () => {
        const project = new EditorProject(this, spec, await this.loadPlugins(spec.language))
        await project.loadReferences()
        return project
      })()
      this.projects.set(spec.key, pending)
      pending.catch(() => {
        if (this.projects.get(spec.key) === pending) this.projects.delete(spec.key)
      })
    }
    return this.projects.get(spec.key)
  }
  async resolveCompletion(item) {
    const file = item?.data?.file
    if (!file) return item
    const project = await this.project(file)
    return project.resolveCompletion(item)
  }
}

class EditorProject {
  constructor(workspace, spec, plugins) {
    this.workspace = workspace
    this.spec = spec
    this.cache = new WeakMap()
    this.diskDocuments = new Map()
    this.pollVersion = 0
    this.referenced = new Map()
    this.referenceRoots = new Map()
    this.readsReferencedSource = false
    this.notices = []
    this.keywords = plugins.flatMap((configured) => {
      const { name } = configured.plugin
      try {
        return Object.entries(pluginKeywords(configured)).map(([word, value]) =>
          ({ word, plugin: name, documentation: { kind: MarkupKind.Markdown, value } }))
      } catch (error) {
        // The project still compiles, so keep its other editor features.
        this.notices.push({
          category: ts.DiagnosticCategory.Warning, code: 0, file: undefined, start: undefined, length: undefined,
          messageText: error.message.startsWith(name) ? error.message : name + ": " + error.message
        })
        return []
      }
    })
    if (spec.tsconfig) workspace.configs.add(resolve(spec.tsconfig))
    if (spec.language) workspace.configs.add(resolve(spec.language))
    const system = {
      ...ts.sys,
      readFile: (path) => workspace.documents.get(resolve(path))?.getText() ?? ts.sys.readFile(path),
      fileExists: (path) => workspace.documents.has(resolve(path)) || ts.sys.fileExists(path)
    }
    const context = { configFileName: spec.tsconfig, compilerOptions: {} }
    this.project = createProject(plugins, system, context, undefined, (path) => this.ownerOf(path))
    this.host = this.project.host
    const settings = spec.tsconfig
      ? this.parseConfig(spec.tsconfig, (d) => {
          throw new Error(ts.flattenDiagnosticMessageText(d.messageText, "\n"))
        })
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
      getParsedCommandLine: (path) => this.referencedSettings(path),
      useSourceOfProjectReferenceRedirect: () => this.readsReferencedSource,
      getScriptVersion: (path) => {
        // A referenced plugin may read a file outside the project. Retry its
        // failed projection on the next refresh even if this source did not change.
        if (this.projected(path)?.failed) return "retry:" + workspace.version + ":" + this.pollVersion
        const real = this.physical(path)
        const document = workspace.documents.get(real)
        return document
          ? "buffer:" + workspace.revisions.get(real)
          : "disk:" + (revision(real) ?? "missing")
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
      // Keep linked packages and their project references in the same path
      // space when the workspace itself was opened through a symlink.
      realpath: (path) => {
        const real = this.host.realpath(path)
        for (const [root, opened] of this.referenceRoots)
          if (contains(root, real)) return resolve(opened, relative(root, real))
        return real
      },
      directoryExists: this.host.directoryExists,
      getDirectories: this.host.getDirectories,
      useCaseSensitiveFileNames: () => ts.sys.useCaseSensitiveFileNames
    })
  }
  parseConfig(path, onUnRecoverableConfigFileDiagnostic) {
    const settings = ts.getParsedCommandLineOfConfigFile(
      path,
      {},
      { ...this.host, onUnRecoverableConfigFileDiagnostic }
    )
    for (const extended of settings?.options.configFile?.extendedSourceFiles ?? []) {
      this.workspace.configs.add(resolve(extended))
    }
    return settings
  }
  // Like TypeScript's own editor service, read a referenced project's source in
  // place of its declarations, so an API change reaches importers without a
  // build. Plugins load asynchronously, so load each project's own set first.
  async loadReferences() {
    const { options, projectReferences = [] } = this.settings
    const pending = [...projectReferences]
    for (const reference of pending) {
      const configFileName = ts.resolveProjectReferencePath(reference)
      const key = pathKey(configFileName)
      if (key === pathKey(this.spec.tsconfig) || this.referenced.has(key)) continue
      this.workspace.configs.add(resolve(configFileName))
      const settings = this.parseConfig(configFileName, () => {})
      if (!settings) continue
      const context = { configFileName, compilerOptions: settings.options }
      const opened = dirname(resolve(configFileName))
      const real = this.host.realpath(opened)
      if (real !== opened) this.referenceRoots.set(real, opened)
      this.referenced.set(key, { context, plugins: [], files: new Set() })
      pending.push(...(settings.projectReferences ?? []))
    }
    if (!this.referenced.size || options.disableSourceOfProjectReferenceRedirect) return
    try {
      for (const project of this.referenced.values()) {
        const key = project.context.configFileName
        project.plugins = await this.workspace.loadPlugins(languageConfig(key, dirname(key)))
      }
      this.readsReferencedSource = true
    } catch (error) {
      this.notices.push({
        category: ts.DiagnosticCategory.Warning,
        code: 95001,
        messageText:
          "Referenced projects use their built declarations until their plugins load: " +
          (error?.message ?? String(error))
      })
    }
  }
  ownerOf(path) {
    for (const project of this.referenced.values()) if (project.files.has(pathKey(path))) return project
  }
  // TypeScript asks again for every program. List the files afresh, but keep the
  // parsed config: a new one would stop TypeScript from reusing the last program.
  referencedSettings(configFileName) {
    const key = pathKey(configFileName)
    if (key === pathKey(this.spec.tsconfig)) return this.settings
    const project = this.referenced.get(key)
    const config = project?.context.compilerOptions.configFile
    // Changed settings can name other references and plugins. Start over next time.
    if (this.host.readFile(configFileName) !== config?.text) this.workspace.projects.delete(this.spec.key)
    if (!project) return undefined
    const settings = ts.parseJsonSourceFileConfigFileContent(
      config,
      this.host,
      dirname(configFileName),
      {},
      configFileName
    )
    settings.fileNames = settings.fileNames.map((path) => this.virtual(path))
    project.files = new Set(settings.fileNames.map(pathKey))
    return settings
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
    const editable = (generated) =>
      projection.isEditableSpan(generated, 0) &&
      (projection.originalPosition(generated) === offset || projection.originalPosition(generated, true) === offset)
    // Text inserted at the caret leaves a generated position on either side.
    // Stay with the word or expression being typed unless a word starts here.
    const next = doc.getText().codePointAt(offset)
    const startsWord = next !== undefined && ts.isIdentifierPart(next, ts.ScriptTarget.Latest)
    const before = projection.generatedPosition(offset, true)
    if (!startsWord && editable(before)) return { path, offset: before }
    const after = projection.generatedPosition(offset)
    return editable(after) ? { path, offset: after } : undefined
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
    const pluginSet = new Set([...plugin, ...this.notices])
    const physical = this.physical(file)
    const native = [...this.service.getSyntacticDiagnostics(path), ...this.service.getSemanticDiagnostics(path)]
    const diagnostics = [
      ...this.notices,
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
  // TypeScript's own fixes for the errors that touch a range.
  codeActions(file, { start, end }, { diagnostics = [] } = {}) {
    const path = this.virtual(resolve(file)),
      doc = this.document(file)
    if (!doc || !this.service.getProgram()?.getSourceFile(path)) return []
    const settings = formatSettings(doc.getText())
    const actions = new Map()
    for (const issue of [...this.service.getSyntacticDiagnostics(path), ...this.service.getSemanticDiagnostics(path)]) {
      if (issue.start === undefined) continue
      const { start: from, length } = this.project.remap(issue)
      if (from > doc.offsetAt(end) || from + length < doc.offsetAt(start)) continue
      const place = range(doc, from, length)
      const reported = diagnostics.filter(({ code, range }) =>
        code === issue.code && samePosition(range.start, place.start) && samePosition(range.end, place.end))
      const fixes = this.service.getCodeFixesAtPosition(path, issue.start, issue.start + issue.length, [issue.code], settings, {})
      for (const { description: title, changes } of fixes) {
        // Two errors can share one fix, such as a missing import.
        const key = JSON.stringify([title, changes])
        if (!actions.has(key)) {
          const edit = this.authoredEdit(changes)
          actions.set(key, edit && { title, kind: CodeActionKind.QuickFix, edit })
        }
        const action = actions.get(key)
        if (action && reported.length) action.diagnostics = [...(action.diagnostics ?? []), ...reported]
      }
    }
    return [...actions.values()].filter(Boolean)
  }
  authoredEdit(files) {
    if (!files.length || files.some(({ isNewFile }) => isNewFile)) return undefined
    const changes = Object.create(null)
    for (const { fileName, textChanges } of files) {
      const doc = this.document(fileName)
      const edits = doc && this.project.authoredChanges(fileName, textChanges)
      if (!edits) return undefined
      changes[doc.uri] = edits.map(({ span, newText }) => ({ range: range(doc, span.start, span.length), newText }))
    }
    return { changes }
  }
  // Offer a plugin's keywords wherever TypeScript offers `class`:
  // where a declaration or an expression can start.
  keywordCompletions(file, pos, entries) {
    if (!this.keywords.length || !entries.some(({ name, kind }) => name === "class" && kind === "keyword")) return []
    const doc = this.document(file), end = doc.offsetAt(pos)
    const line = doc.getText().slice(doc.offsetAt({ line: pos.line, character: 0 }), end)
    return this.keywords.flatMap(({ word, plugin, documentation }) => {
      let typed = Math.min(word.length, line.length)
      while (!line.endsWith(word.slice(0, typed))) typed--
      if (/[\w$]$/.test(line.slice(0, line.length - typed))) return []
      return [{
        label: word, kind: CompletionItemKind.Keyword, sortText: "15", detail: plugin, documentation,
        textEdit: { range: range(doc, end - typed, typed), newText: word }
      }]
    })
  }
  keywordHover(file, pos) {
    const projection = this.projected(this.virtual(resolve(file)))
    if (!projection) return null
    const doc = this.document(file), text = doc.getText(), offset = doc.offsetAt(pos)
    for (const { word, documentation } of this.keywords) {
      for (let start = Math.max(0, offset - word.length); start <= offset; start++) {
        const continues = /[\w$]$/.test(word) && /[\w$]/.test(text[start + word.length] ?? "")
        if (!text.startsWith(word, start) || continues) continue
        const from = projection.replacedFrom(start)
        // A plugin can replace a declaration from its modifiers on.
        if (from !== undefined && /^(?:(?:export|default|declare|abstract)\s+)*$/.test(text.slice(from, start)))
          return { contents: documentation, range: range(doc, start, word.length) }
      }
    }
    return null
  }
  completions(file, pos) {
    const cursor = this.position(file, pos)
    if (!cursor) return []
    const info = this.service.getCompletionsAtPosition(cursor.path, cursor.offset, {
      includeCompletionsForModuleExports: false
    })
    const authoredFile = this.physical(cursor.path)
    const entries = info?.entries ?? []
    const keywords = this.keywordCompletions(file, pos, entries)
    const documented = new Set(keywords.map(({ label }) => label))
    return keywords.concat(entries.flatMap((entry) => {
      if (entry.kind === "keyword" && documented.has(entry.name)) return []
      const item = {
        label: entry.name,
        sortText: entry.sortText,
        kind: completionKinds.get(entry.kind) ?? CompletionItemKind.Text,
        data: { file: authoredFile, offset: cursor.offset, name: entry.name, source: entry.source }
      }
      const span = entry.replacementSpan ?? info.optionalReplacementSpan
      if (span) {
        const target = this.location(cursor.path, span, true)
        if (!target) return []
        item.textEdit = { range: target.range, newText: entry.insertText ?? entry.name }
      }
      return [item]
    }))
  }
  resolveCompletion(item) {
    const meta = item?.data
    if (!meta || typeof meta.file !== "string" || !Number.isInteger(meta.offset)) return item
    const path = this.virtual(resolve(meta.file))
    const program = this.service.getProgram()
    if (!program?.getSourceFile(path)) return item
    const details = this.service.getCompletionEntryDetails(
      path,
      meta.offset,
      meta.name ?? item.label,
      undefined,
      meta.source,
      undefined,
      undefined
    )
    if (!details) return item
    const { detail, documentation } = formatCompletionDetails(details)
    return {
      ...item,
      ...(detail ? { detail } : {}),
      ...(documentation ? { documentation } : {})
    }
  }
  hover(file, pos) {
    const cursor = this.position(file, pos)
    const info = cursor && this.service.getQuickInfoAtPosition(cursor.path, cursor.offset)
    const target = info && this.location(cursor.path, info.textSpan, true)
    return target ? formatHover(info, target.range) : this.keywordHover(file, pos)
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
  implementations(file, pos) {
    const cursor = this.position(file, pos)
    if (!cursor) return []
    const result = this.service.getImplementationAtPosition(cursor.path, cursor.offset) ?? []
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
  documentHighlights(file, pos) {
    const cursor = this.position(file, pos)
    if (!cursor) return []
    const groups = this.service.getDocumentHighlights(cursor.path, cursor.offset, [cursor.path]) ?? []
    return groups.flatMap((group) =>
      group.highlightSpans.flatMap((span) => {
        const target = this.location(span.fileName ?? group.fileName, span.textSpan)
        return target ? [{ range: target.range, kind: highlightKind(span.kind) }] : []
      })
    )
  }
  documentSymbols(file) {
    const path = this.virtual(resolve(file))
    const program = this.service.getProgram()
    if (!program?.getSourceFile(path)) return []
    const tree = this.service.getNavigationTree(path)
    return mapNavigationTree(tree, (span) => this.location(path, span))
  }
  signatureHelp(file, pos) {
    const cursor = this.position(file, pos)
    if (!cursor) return null
    const help = this.service.getSignatureHelpItems(cursor.path, cursor.offset, undefined)
    return help ? formatSignatureHelp(help) : null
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
