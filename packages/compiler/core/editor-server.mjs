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
        typeDefinitionProvider: true,
        referencesProvider: true,
        signatureHelpProvider: { triggerCharacters: ["(", ","] },
        renameProvider: { prepareProvider: true },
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
  connection.onCompletion(request("completions", []))
  connection.onHover(request("hover", null))
  connection.onDefinition(request("definitions", []))
  connection.onTypeDefinition(request("typeDefinitions", []))
  connection.onReferences(request("references", [], (params) => [params.context?.includeDeclaration ?? true]))
  connection.onSignatureHelp(request("signatureHelp", null))
  connection.onPrepareRename(request("prepareRename", null))
  connection.onRenameRequest(request("rename", null, (params) => [params.newName]))
  connection.onShutdown(() => {
    clearTimeout(timer)
    ++revision
    workspace?.reload()
  })
  documents.listen(connection)
  connection.listen()
}
