// Only VS Code API surfaces used during activation and preference changes.
// The stdio test starts the compiler selected by the real extension.
export const clients = []
export const settings = { path: "", builtin: true, mode: "off", tsgo: false }
export const env = { appName: "Cursor" }
export const updates = []
export const handlers = new Map()
export const actions = []
export const status = {}
export const ConfigurationTarget = { Workspace: 2 }
export const LanguageStatusSeverity = { Error: 2, Information: 0, Warning: 1 }
export const State = { Running: 2, Stopped: 1 }
export const TransportKind = { stdio: 0 }
export const extensions = { getExtension: () => settings.builtin ? {} : undefined }
export const window = {
  createOutputChannel: () => ({ error() {}, info() {}, warn() {} }),
  showErrorMessage: () => new Promise(() => {}),
  showInformationMessage: () => Promise.resolve("Open Settings")
}
export const languages = { createLanguageStatusItem: () => status }
export const commands = {
  registerCommand: (id, handler) => handlers.set(id, handler),
  executeCommand: (...args) => actions.push(args)
}
export const workspace = {
  workspaceFolders: [], textDocuments: [],
  onDidChangeConfiguration() {},
  onDidChangeWorkspaceFolders() {},
  onDidOpenTextDocument: handler => handlers.set("open", handler),
  getConfiguration: section => ({
    get: (key, fallback) => ({
      "vibelang.server.path": settings.path,
      "vibelang.server.typeScriptFiles": settings.mode,
      "typescript.experimental.useTsgo": settings.tsgo
    })[section + "." + key] ?? fallback,
    update: (...args) => updates.push([section, ...args])
  })
}
export class LanguageClient {
  constructor(id, name, server, options) {
    Object.assign(this, { server, options })
    clients.push(this)
  }
  onDidChangeState(listener) { this.listener = listener }
  async start() { this.listener({ newState: State.Running }) }
  async stop() { this.listener({ newState: State.Stopped }) }
}
