import { fileURLToPath } from "node:url"
import {
  createConnection,
  DiagnosticSeverity,
  DidChangeWatchedFilesNotification,
  TextDocuments,
  TextDocumentSyncKind
} from "vscode-languageserver/node"
import { TextDocument } from "vscode-languageserver-textdocument"
import { EditorWorkspace } from "./editor.mjs"

function filePath(uri) {
  return uri?.startsWith("file:") ? fileURLToPath(uri) : undefined
}

export function runStdio() {
  const connection = createConnection(process.stdin, process.stdout)
  const documents = new TextDocuments(TextDocument)
  let workspace, timer, canWatch, canChangeFolders
  let revision = 0

  connection.onInitialize((params) => {
    const roots = params.workspaceFolders?.map((folder) => filePath(folder.uri)).filter(Boolean)
    workspace = new EditorWorkspace(roots?.length ? roots : [filePath(params.rootUri) ?? process.cwd()])
    canWatch = params.capabilities.workspace?.didChangeWatchedFiles?.dynamicRegistration
    canChangeFolders = params.capabilities.workspace?.workspaceFolders
    return {
      capabilities: {
        textDocumentSync: TextDocumentSyncKind.Incremental,
        completionProvider: { triggerCharacters: ["."] },
        hoverProvider: true,
        definitionProvider: true,
        renameProvider: { prepareProvider: true },
        workspace: { workspaceFolders: { supported: true, changeNotifications: true } }
      }
    }
  })

  function refresh() {
    clearTimeout(timer)
    const latest = ++revision
    timer = setTimeout(async () => {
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
              message: error.message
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
  connection.onDidChangeWatchedFiles(() => {
    workspace.reload()
    refresh()
  })
  documents.onDidChangeContent(({ document }) => {
    if (filePath(document.uri)) {
      workspace.update(document)
      refresh()
    }
  })
  documents.onDidClose(({ document }) => {
    const path = filePath(document.uri)
    if (!path) return
    workspace.close(path)
    connection.sendDiagnostics({ uri: document.uri, diagnostics: [] })
    refresh()
  })
  function request(method) {
    return async ({ textDocument, position, newName }) => {
      const path = filePath(textDocument.uri)
      if (!path) return null
      const project = await workspace.project(path)
      return project[method](path, position, newName)
    }
  }
  connection.onCompletion(request("completions"))
  connection.onHover(request("hover"))
  connection.onDefinition(request("definitions"))
  connection.onPrepareRename(request("prepareRename"))
  connection.onRenameRequest(request("rename"))
  connection.onShutdown(() => {
    clearTimeout(timer)
    ++revision
    workspace?.reload()
  })
  documents.listen(connection)
  connection.listen()
}
