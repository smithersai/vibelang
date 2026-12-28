import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import {
  CodeActionKind,
  createConnection,
  DiagnosticSeverity,
  DidChangeWatchedFilesNotification,
  MarkupKind,
  TextDocuments,
  TextDocumentSyncKind
} from "vscode-languageserver/node"
import { TextDocument } from "vscode-languageserver-textdocument"
import { EditorWorkspace } from "./editor.mjs"

const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"))

function filePath(uri) {
  return uri?.startsWith("file:") ? fileURLToPath(uri) : undefined
}

export function runStdio() {
  const connection = createConnection(process.stdin, process.stdout)
  const documents = new TextDocuments(TextDocument)
  let workspace, timer, canWatch, canChangeFolders, client
  let revision = 0

  connection.onInitialize((params) => {
    const roots = params.workspaceFolders?.map((folder) => filePath(folder.uri)).filter(Boolean)
    workspace = new EditorWorkspace(roots?.length ? roots : [filePath(params.rootUri) ?? process.cwd()])
    canWatch = params.capabilities.workspace?.didChangeWatchedFiles?.dynamicRegistration
    canChangeFolders = params.capabilities.workspace?.workspaceFolders
    client = params.capabilities.textDocument
    return {
      serverInfo: { name: manifest.name, version: manifest.version },
      capabilities: {
        textDocumentSync: TextDocumentSyncKind.Incremental,
        completionProvider: { triggerCharacters: ["."], resolveProvider: true },
        hoverProvider: true,
        definitionProvider: true,
        typeDefinitionProvider: true,
        implementationProvider: true,
        referencesProvider: true,
        documentHighlightProvider: true,
        documentSymbolProvider: true,
        signatureHelpProvider: { triggerCharacters: ["(", ","] },
        renameProvider: { prepareProvider: true },
        codeActionProvider: client?.codeAction?.codeActionLiteralSupport
          ? { codeActionKinds: [CodeActionKind.QuickFix] }
          : undefined,
        workspace: { workspaceFolders: { supported: true, changeNotifications: true } }
      }
    }
  })

  function refresh() {
    clearTimeout(timer)
    const latest = ++revision
    timer = setTimeout(async () => {
      if (!workspace) return
      for (const doc of documents.all()) {
        const path = filePath(doc.uri)
        if (!path || latest !== revision) continue
        let diagnostics
        try {
          diagnostics = (await workspace.project(path)).diagnostics(path)
        } catch (error) {
          diagnostics = [
            {
              severity: DiagnosticSeverity.Error,
              source: "vibelang",
              range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
              message: error?.message ?? String(error)
            }
          ]
        }
        if (latest === revision) connection.sendDiagnostics({ uri: doc.uri, version: doc.version, diagnostics })
      }
    }, 40)
  }

  connection.onInitialized(() => {
    if (canWatch)
      connection.client
        .register(DidChangeWatchedFilesNotification.type, {
          watchers: [{ globPattern: "**/*.{ts,tsx,cts,mts,vibe,json,mjs,cjs,js}" }]
        })
        .then(() => {
          workspace.watchingFiles = true
        })
        .catch((error) => connection.console.warn("File watch registration: " + error.message))
    if (canChangeFolders)
      connection.workspace.onDidChangeWorkspaceFolders((event) => {
        const roots = new Set(workspace.roots)
        for (const folder of event.removed) roots.delete(filePath(folder.uri))
        for (const folder of event.added) {
          const path = filePath(folder.uri)
          if (path) roots.add(path)
        }
        workspace.roots = [...roots].sort((a, b) => b.length - a.length)
        workspace.reload()
        refresh()
      })
  })
  connection.onDidChangeWatchedFiles((params) => {
    if (!workspace) return
    workspace.handleWatchedFiles(params?.changes)
    refresh()
  })
  documents.onDidChangeContent(({ document }) => {
    if (workspace && filePath(document.uri)) {
      workspace.update(document)
      refresh()
    }
  })
  documents.onDidClose(({ document }) => {
    const path = filePath(document.uri)
    if (!workspace || !path) return
    workspace.close(path)
    connection.sendDiagnostics({ uri: document.uri, diagnostics: [] })
    refresh()
  })
  function request(method, fallback, extraArgs = () => []) {
    return async (params) => {
      const path = filePath(params.textDocument?.uri)
      if (!workspace || !path) return fallback
      try {
        const project = await workspace.project(path)
        return project[method](path, params.position, ...extraArgs(params))
      } catch {
        return fallback
      }
    }
  }
  // A client that does not accept Markdown gets the same text as plain text.
  const markup = (value, formats) =>
    value?.kind === MarkupKind.Markdown && !formats?.includes(MarkupKind.Markdown) ? { ...value, kind: MarkupKind.PlainText } : value
  const completions = request("completions", [])
  connection.onCompletion(async (params) => (await completions(params)).map((item) => item.documentation
    ? { ...item, documentation: markup(item.documentation, client?.completion?.completionItem?.documentationFormat) }
    : item))
  connection.onCompletionResolve(async (item) => {
    if (!workspace) return item
    try {
      return await workspace.resolveCompletion(item)
    } catch {
      return item
    }
  })
  const hover = request("hover", null)
  connection.onHover(async (params) => {
    const result = await hover(params)
    return result && { ...result, contents: markup(result.contents, client?.hover?.contentFormat) }
  })
  connection.onDefinition(request("definitions", []))
  connection.onTypeDefinition(request("typeDefinitions", []))
  connection.onImplementation(request("implementations", []))
  connection.onReferences(request("references", [], (params) => [params.context?.includeDeclaration ?? true]))
  connection.onDocumentHighlight(request("documentHighlights", []))
  connection.onDocumentSymbol(async (params) => {
    const path = filePath(params.textDocument?.uri)
    if (!workspace || !path) return []
    try {
      return (await workspace.project(path)).documentSymbols(path)
    } catch {
      return []
    }
  })
  connection.onSignatureHelp(request("signatureHelp", null))
  connection.onPrepareRename(request("prepareRename", null))
  connection.onRenameRequest(request("rename", null, (params) => [params.newName]))
  connection.onCodeAction(async (params, token) => {
    const path = filePath(params.textDocument.uri)
    if (!workspace || !path || (params.context.only && !params.context.only.includes(CodeActionKind.QuickFix))) return []
    try {
      const project = await workspace.project(path)
      return token.isCancellationRequested ? [] : project.codeActions(path, params.range, params.context)
    } catch {
      return []
    }
  })
  connection.onShutdown(() => {
    clearTimeout(timer)
    ++revision
    workspace?.reload()
  })
  documents.listen(connection)
  connection.listen()
}
