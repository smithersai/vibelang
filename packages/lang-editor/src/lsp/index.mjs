// vibelang-lang-editor/lsp: the language-server proxy (design 14, feature 1). It runs the compiler's own server
// (`findBinary() --lsp --stdio`) and shows it each open language file `x.<ext>` as the virtual document
// `x.<ext>.vibe`, the file's lowering. Positions go through the span map both ways (toLowered, toSource; line 1
// is shifted by the prelude width); where a position has no lowered counterpart the proxy answers from the
// definition. Formatting is formatProgram. It advertises no code actions, rename or commands: nothing edits
// source but formatting.
import { spawn } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { basename, dirname, relative, resolve, sep } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { offsetAt, parse, positionAt, sha256, toLowered, toSource } from "vibelang-lang"
import { loadExtensions, lowerFile, materialize } from "vibelang-lang-cli"
import { checkOntology } from "vibelang-lang-ontology"
import { formatProgram } from "vibelang-lang-dev/format"
import { findBinary } from "vibelang/binary"
import { completions, definitionOf, formatEdits, fromLsp, hoverText, keyAt, referencesOf, spanRange, toLsp } from "./kit.mjs"
import { messageWriter, readMessages } from "./rpc.mjs"

export { formatEdits } from "./kit.mjs"

/** What the proxy advertises. No codeActionProvider, renameProvider or executeCommandProvider (repo rule). */
export const CAPABILITIES = Object.freeze({
  positionEncoding: "utf-16",
  textDocumentSync: { openClose: true, change: 1, save: { includeText: false } },
  hoverProvider: true,
  completionProvider: { triggerCharacters: [" ", "."], resolveProvider: true },
  definitionProvider: true,
  referencesProvider: true,
  documentFormattingProvider: true,
  diagnosticProvider: { identifier: "vibe-lang", interFileDependencies: true, workspaceDiagnostics: false },
})

const SEVERITY = { error: 1, warning: 2 }
const TOKEN = /"(?:[^"\\\n]|\\.)*"?|[\w$.]+|\S/y

export async function serveLsp(loaded, streams = { input: process.stdin, output: process.stdout }) {
  const { language, root } = loaded, rel = (path) => relative(root, path).split(sep).join("/")
  const extensions = (await loadExtensions(root)).filter((e) => e.prepare)
  const server = spawn(findBinary(), ["--lsp", "--stdio"], { cwd: root, stdio: ["pipe", "pipe", "ignore"] })
  const closed = new Promise((done) => server.once("close", done))
  const toClient = messageWriter(streams.output), toServer = messageWriter(server.stdin), pending = new Map()
  let nextId = 0, shutdown = false
  server.stdin.on("error", () => {})
  const ask = (method, params) => new Promise((ok, fail) => {
    pending.set(++nextId, { ok, fail })
    toServer({ id: nextId, method, ...(params === undefined ? {} : { params }) })
  })
  const tell = (method, params) => toServer({ method, params })
  const tryAsk = (method, params) => ask(method, params).catch(() => null)

  // Documents are keyed by path; the client's own URI is kept for answers.
  const docs = new Map()
  const pathOf = (uri) => typeof uri === "string" && uri.startsWith("file:") ? fileURLToPath(uri) : undefined
  const isLanguage = (uri) => pathOf(uri)?.endsWith(language.extension) ?? false
  const sibling = (uri) => pathOf(uri)?.endsWith(`${language.extension}.vibe`) ? pathOf(uri).slice(0, -5) : undefined
  const docOf = (uri) => docs.get(pathOf(uri))
  const virtual = (doc) => `${doc.uri}.vibe`

  // Lowering: the extensions' prepare steps (cached loaders), then lowerFile, as every kit command lowers.
  async function lowerText(path, text) {
    const file = rel(path), program = parse(language, text, { file, hooks: loaded.hooks }), prepared = []
    let extra = { program }
    for (const ext of extensions) {
      const { diagnostics = [], ...rest } = await ext.prepare({ loaded, file, source: text, program })
      extra = { ...extra, ...rest, loaded: { ...extra.loaded, ...rest.loaded } }
      prepared.push(...diagnostics)
    }
    const lowered = await lowerFile(loaded, path, text, { ...extra, file })
    return { lowered, kit: [...prepared, ...lowered.diagnostics] }
  }
  const disk = new Map()
  async function loweringOf(path) {
    if (docs.has(path)) return docs.get(path).lowered
    const text = readFileSync(path, "utf8"), hit = disk.get(path)
    if (hit?.text !== text) disk.set(path, { text, lowered: (await lowerText(path, text)).lowered })
    return disk.get(path).lowered
  }
  // The file and the language files it imports, transitively, for names, definitions and the ontology.
  function scopeOf(doc) {
    const scope = [{ path: doc.path, program: doc.lowered.program }], seen = new Set([doc.path])
    for (let i = 0; i < scope.length; i++) {
      for (const imp of scope[i].program.imports) {
        const path = resolve(dirname(scope[i].path), imp.specifier.replace(/\.vibe$/, ""))
        if (seen.has(path) || !(docs.has(path) || existsSync(path))) continue
        seen.add(path)
        const text = docs.get(path)?.text ?? readFileSync(path, "utf8")
        scope.push({ path, program: docs.get(path)?.lowered.program ?? parse(language, text, { file: rel(path), hooks: loaded.hooks }) })
      }
    }
    return scope
  }
  // An imported language file that is not open is read by the compiler from its sibling on disk: keep it fresh.
  async function freshSiblings(doc) {
    for (const { path, program } of scopeOf(doc).slice(1)) {
      if (docs.has(path)) continue
      const out = `${path}.vibe`, stamp = sha256(program.source).slice(0, 12)
      const footer = `// vibe-lang ${language.name} ${language.hash.slice(0, 12)} ${stamp}\n//# sourceMappingURL=${basename(out)}.map\n`
      // Loader dependencies may change independently of the source. Let prepare revalidate its tracked inputs.
      if (!language.definition.loaders && existsSync(out) && existsSync(out + ".map") && readFileSync(out, "utf8").endsWith(footer)) continue
      disk.delete(path)
      await materialize(loaded, [path], { extensions })
    }
  }

  // Positions. A cursor just past a mapped token still counts as on it.
  function lowerAt(doc, off) {
    const m = toLowered(doc.lowered, off)
    if (m.exact || off === 0) return m
    const back = toLowered(doc.lowered, off - 1)
    return back.exact ? { ...back, offset: back.offset + 1, column: back.column + 1 } : m
  }
  const srcRange = (lowered, r) => {
    const s = toSource(lowered, fromLsp(r.start)), e = toSource(lowered, fromLsp(r.end))
    return s.exact && e.exact && e.offset >= s.offset ? { start: toLsp(s), end: toLsp(e) } : undefined
  }
  async function mapLocations(result) {
    const out = []
    for (const l of result == null ? [] : Array.isArray(result) ? result : [result]) {
      const uri = l.targetUri ?? l.uri, range = l.targetSelectionRange ?? l.range, path = sibling(uri)
      if (!path) out.push({ uri, range })
      else if (existsSync(path) || docs.has(path)) {
        const lowered = await loweringOf(path), s = toSource(lowered, fromLsp(range.start))
        out.push({ uri: docs.get(path)?.uri ?? pathToFileURL(path).href, range: srcRange(lowered, range) ?? { start: toLsp(s), end: toLsp(s) } })
      }
    }
    return out
  }
  const kitLocations = (found) => found.map((f) => ({ uri: docs.get(f.path)?.uri ?? pathToFileURL(f.path).href, range: spanRange(f.program.source, f.span) }))
  function cleanItem(item, lowered) {
    const { command, additionalTextEdits, ...rest } = item
    if (rest.textEdit) {
      const range = lowered && srcRange(lowered, rest.textEdit.range ?? rest.textEdit.replace)
      if (range) rest.textEdit = { range, newText: rest.textEdit.newText }
      else (rest.insertText ??= rest.textEdit.newText, delete rest.textEdit)
    }
    return rest
  }

  // Diagnostics: kit, loader and ontology diagnostics, plus the compiler's, mapped and suppressed as `check` does (7.3).
  // The ontology runs in memory over the programs already parsed for the file and its imports, as `check` runs it.
  function ontologyOf(doc) {
    const programs = scopeOf(doc).filter((s) => !rel(s.path).startsWith("..")).map((s) => s.program)
    return checkOntology(language, programs).diagnostics.filter((d) => d.file === rel(doc.path) && (d.code.startsWith("LK02") || !d.code.startsWith("LK")))
  }
  function kitRange(text, d) {
    const start = offsetAt(text, d), end = d.endLine ? offsetAt(text, { line: d.endLine, column: d.endColumn }) : (TOKEN.lastIndex = start, TOKEN.exec(text) ? TOKEN.lastIndex : start)
    return spanRange(text, { start, end: Math.max(start, end) })
  }
  async function diagnosticsOf(doc) {
    const l = doc.lowered, source = l.program.source, version = doc.version
    const kit = [...doc.kit, ...ontologyOf(doc)]
    const native = (await tryAsk("textDocument/diagnostic", { textDocument: { uri: virtual(doc) } }))?.items ?? []
    const out = kit.map((d) => ({ range: kitRange(source, d), severity: SEVERITY[d.category], code: d.code, source: d.origin === "loader" ? `vibe-lang ${d.loader}` : "vibe-lang", message: d.text }))
    for (const n of native) {
      const s = toSource(l, fromLsp(n.range.start))
      if (n.severity > 2) continue // information and hints (TS6133 unused): `check` reports errors and warnings only
      const decl = l.program.declarations.find((x) => s.offset >= x.start && s.offset < x.end), last = decl && positionAt(source, decl.end).line
      if (kit.some((k) => k.category === "error" && ((k.line === s.line && k.column === s.column) || (!s.exact && decl && k.line >= decl.line && k.line <= last)))) continue
      const range = (s.exact && srcRange(l, n.range)) || spanRange(source, decl ? decl.nameSpan : { start: s.offset, end: s.offset })
      out.push({ range, severity: n.severity, code: typeof n.code === "number" ? `TS${n.code}` : n.code, source: n.source ?? "vibe", message: n.message, ...(n.tags ? { tags: n.tags } : {}), ...(s.exact ? {} : { data: { exact: false } }) })
    }
    out.sort((x, y) => x.range.start.line - y.range.start.line || x.range.start.character - y.range.start.character || String(x.code).localeCompare(String(y.code)))
    return { items: out, version }
  }
  async function publish(doc) {
    const { items, version } = await diagnosticsOf(doc)
    if (docs.get(doc.path) === doc && doc.version === version) toClient({ method: "textDocument/publishDiagnostics", params: { uri: doc.uri, version, diagnostics: items } })
  }
  async function relower(doc) {
    Object.assign(doc, await lowerText(doc.path, doc.text))
    await freshSiblings(doc)
  }

  async function request(method, params) {
    if (method === "initialize") {
      await ask("initialize", params)
      return { capabilities: CAPABILITIES, serverInfo: { name: "vibe-lang", version: "0.0.1" } }
    }
    if (method === "shutdown") return (shutdown = true, await tryAsk("shutdown"), null)
    if (method === "completionItem/resolve") {
      if (params?.data?.kit) return params
      const path = typeof params?.data?.fileName === "string" ? params.data.fileName : ""
      if (!path.endsWith(`${language.extension}.vibe`)) return ask(method, params)
      return cleanItem((await tryAsk(method, params)) ?? params, docs.get(path.slice(0, -5))?.lowered ?? docs.get(resolve(path.slice(0, -5)))?.lowered)
    }
    const doc = docOf(params?.textDocument?.uri)
    if (!doc) return ask(method, params) // other documents go to the compiler's server as they are
    const l = doc.lowered, off = params.position ? offsetAt(doc.text, fromLsp(params.position)) : 0, m = lowerAt(doc, off)
    const at = { textDocument: { uri: virtual(doc) }, position: toLsp(m) }
    if (method === "textDocument/diagnostic") return { kind: "full", items: (await diagnosticsOf(doc)).items }
    if (method === "textDocument/formatting") return formatEdits(doc.text, formatProgram(language, doc.text))
    if (method === "textDocument/hover") {
      // A statement key is asked about through the first lowered text of its statement (the emitted key).
      const key = keyAt(l.program, off), seg = key && !m.exact && l.segments.find((x) => x[2] >= key.statement.start && x[3] <= key.statement.end)
      const kit = hoverText(language, l.program, off), q = seg ? { ...at, position: toLsp(positionAt(l.code, seg[0])) } : at
      const native = m.exact || seg ? await tryAsk(method, q) : null
      const contents = [native?.contents].flat().filter(Boolean).map((c) => typeof c === "string" ? c : c.language ? `\`\`\`${c.language}\n${c.value}\n\`\`\`` : c.value)
      const value = [kit, ...contents].filter(Boolean).join("\n\n---\n\n"), range = key ? spanRange(doc.text, key.span) : native?.range && srcRange(l, native.range)
      return value ? { contents: { kind: "markdown", value }, ...(range ? { range } : {}) } : null
    }
    if (method === "textDocument/completion") {
      const kit = completions(language, scopeOf(doc), doc.text, off)
      if (kit) return { isIncomplete: false, items: kit }
      const native = m.exact ? await tryAsk(method, { ...at, context: params.context }) : null
      return { isIncomplete: Boolean(native?.isIncomplete), items: (Array.isArray(native) ? native : native?.items ?? []).map((i) => cleanItem(i, l)) }
    }
    if (method === "textDocument/definition" || method === "textDocument/references") {
      const refs = method === "textDocument/references"
      const native = m.exact ? await mapLocations(await tryAsk(method, refs ? { ...at, context: params.context } : at)) : []
      const kit = refs ? referencesOf(language, scopeOf(doc), off, params.context?.includeDeclaration) : definitionOf(language, scopeOf(doc), off)
      return native.length ? native : kit.length ? kitLocations(kit) : null
    }
    return null
  }

  async function notify(method, params) {
    const uri = params?.textDocument?.uri
    if (method.startsWith("$/") || method === "exit") return
    if (!isLanguage(uri)) return tell(method, params) // other documents and workspace notifications pass through
    const path = pathOf(uri)
    if (method === "textDocument/didOpen") {
      const doc = { uri, path, version: params.textDocument.version, text: params.textDocument.text }
      docs.set(path, doc)
      await relower(doc)
      tell(method, { textDocument: { uri: virtual(doc), languageId: "vibe", version: doc.version, text: doc.lowered.code } })
      return publish(doc)
    }
    const doc = docs.get(path)
    if (!doc) return
    if (method === "textDocument/didChange") {
      for (const c of params.contentChanges) doc.text = c.range ? doc.text.slice(0, offsetAt(doc.text, fromLsp(c.range.start))) + c.text + doc.text.slice(offsetAt(doc.text, fromLsp(c.range.end))) : c.text
      doc.version = params.textDocument.version
      await relower(doc)
      tell(method, { textDocument: { uri: virtual(doc), version: doc.version }, contentChanges: [{ text: doc.lowered.code }] })
      return publish(doc)
    }
    if (method === "textDocument/didSave") {
      await materialize(loaded, [path], { extensions }) // the sibling and its map, so other files' imports resolve
      return tell(method, { textDocument: { uri: virtual(doc) } })
    }
    if (method === "textDocument/didClose") {
      docs.delete(path)
      tell(method, { textDocument: { uri: virtual(doc) } })
      toClient({ method: "textDocument/publishDiagnostics", params: { uri, diagnostics: [] } })
    }
  }

  // The compiler's server: answers to the proxy's requests; its own requests are answered here, and only its
  // messages for the user pass through. Diagnostics of virtual documents never reach the client unmapped.
  const fromServer = readMessages(server.stdout, (m) => {
    if (m.id !== undefined && !m.method) {
      const p = pending.get(m.id)
      pending.delete(m.id)
      return void p?.[m.error ? "fail" : "ok"](m.error ? Object.assign(new Error(m.error.message), { rpc: m.error }) : m.result)
    }
    if (m.id !== undefined) return void toServer({ id: m.id, result: m.method === "workspace/configuration" ? (m.params?.items ?? []).map(() => null) : null })
    if (m.method === "window/showMessage" || (m.method === "window/logMessage" && m.params?.type <= 2)) toClient(m)
    else if (m.method === "textDocument/publishDiagnostics" && !sibling(m.params?.uri)) toClient(m)
  }).catch(() => {})
  closed.then(() => {
    for (const p of pending.values()) p.fail(new Error("the compiler's language server exited"))
    pending.clear()
  })

  let queue = Promise.resolve()
  await readMessages(streams.input, (m) => {
    queue = queue.then(async () => {
      if (m.id === undefined || !m.method) return m.method && notify(m.method, m.params)
      try {
        toClient({ id: m.id, result: (await request(m.method, m.params)) ?? null })
      } catch (error) {
        toClient({ id: m.id, error: error.rpc ?? { code: -32603, message: String(error?.message ?? error) } })
      }
    }).catch(() => {})
    return m.method === "exit"
  })
  await queue
  if (!shutdown) await tryAsk("shutdown")
  tell("exit")
  server.stdin.end()
  const timer = setTimeout(() => server.kill(), 3000)
  await closed
  clearTimeout(timer)
  await fromServer
}
