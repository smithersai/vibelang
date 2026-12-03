// The syntax pack's checkFile hook: platform globals (D310, Chapter 11, typescript/tsc/internal/vibelang/platform.go).
// A .vibe file reaches Node.js, Bun and the web's I/O, clock and randomness only through Effect's services. A value use
// of a platform global (`process.cwd`, `fetch`, `setTimeout`) and a value import from a Node.js or Bun built-in module
// is SX4402 (EK4402 in the Go checker, packs/syntax/codes.json); a type-only use or import stays allowed, and a name
// the file binds itself is its own.
import type ts from "typescript"
import type { CheckContext, CheckFileDiagnostic, CheckFileResult } from "vibelang-lang-mapper"

const MESSAGE = " is platform code, which VibeLang code does not use directly."

const GLOBALS = new Set(("fetch XMLHttpRequest EventSource WebSocket setTimeout setInterval setImmediate clearTimeout clearInterval clearImmediate " +
  "queueMicrotask requestAnimationFrame cancelAnimationFrame requestIdleCallback cancelIdleCallback process console crypto performance " +
  "localStorage sessionStorage indexedDB SharedWorker importScripts postMessage document window self navigator location history " +
  "alert confirm prompt matchMedia FileReader AudioContext HTMLElement CSS getComputedStyle ResizeObserver crossOriginIsolated " +
  "addEventListener removeEventListener dispatchEvent require __dirname __filename Buffer Bun Deno global caches BroadcastChannel").split(" "))

const MODULES = new Set(("_http_agent _http_client _http_common _http_incoming _http_outgoing _http_server _stream_duplex _stream_passthrough " +
  "_stream_readable _stream_transform _stream_wrap _stream_writable _tls_common _tls_wrap assert assert/strict async_hooks buffer child_process " +
  "cluster console constants crypto dgram diagnostics_channel dns dns/promises domain events fs fs/promises http http2 https inspector " +
  "inspector/promises module net os path path/posix path/win32 perf_hooks process punycode querystring readline readline/promises repl " +
  "stream stream/consumers stream/promises stream/web string_decoder sys timers timers/promises tls trace_events tty url util util/types v8 " +
  "vm wasi worker_threads zlib").split(" "))

export const isPlatformModule = (specifier: string): boolean =>
  specifier.startsWith("node:") || specifier === "bun" || specifier.startsWith("bun:") || MODULES.has(specifier)

/** A value use: not a declared name, a property name, a type position, nor a member of an object literal. */
function isValueUse(t: typeof ts, id: ts.Identifier): boolean {
  const p = id.parent
  if (t.isPropertyAccessExpression(p) && p.name === id) return false
  if ((t.isPropertyAssignment(p) || t.isMethodDeclaration(p) || t.isGetAccessor(p) || t.isSetAccessor(p) || t.isPropertyDeclaration(p) || t.isPropertySignature(p) ||
    t.isVariableDeclaration(p) || t.isParameter(p) || t.isBindingElement(p) || t.isFunctionDeclaration(p) || t.isClassDeclaration(p) ||
    t.isImportSpecifier(p) || t.isExportSpecifier(p) || t.isLabeledStatement(p) || t.isModuleDeclaration(p)) && (p as ts.NamedDeclaration).name === id) return false
  for (let n: ts.Node = id; n.parent; n = n.parent) {
    if (t.isTypeNode(n) && !t.isExpressionWithTypeArguments(n)) return false
    if (t.isTypeQueryNode(n)) return false
    if (t.isStatement(n) || t.isExpressionStatement(n)) break
  }
  return true
}

function pathOf(t: typeof ts, node: ts.Expression): string {
  if (t.isIdentifier(node)) return node.text
  if (t.isPropertyAccessExpression(node)) { const left = pathOf(t, node.expression); return left && `${left}.${node.name.text}` }
  return ""
}

/** Every name the file binds (imports included): such a name is not the platform's. */
function boundNames(t: typeof ts, file: ts.SourceFile): Set<string> {
  const names = new Set<string>()
  const visit = (n: ts.Node): void => {
    if ((t.isVariableDeclaration(n) || t.isParameter(n) || t.isBindingElement(n) || t.isFunctionDeclaration(n) || t.isClassDeclaration(n) ||
      t.isFunctionExpression(n) || t.isClassExpression(n) || t.isImportSpecifier(n) || t.isNamespaceImport(n) || t.isImportClause(n)) && n.name && t.isIdentifier(n.name)) names.add(n.name.text)
    t.forEachChild(n, visit)
  }
  visit(file)
  return names
}

export function check(ctx: CheckContext): CheckFileResult | undefined {
  if (!/\.vibex?$/.test(ctx.fileName)) return undefined
  const t = ctx.ts, file = ctx.virtual.ast, bound = boundNames(t, file)
  const diagnostics: CheckFileDiagnostic[] = []
  // A global the program does not declare (no @types/node: TS2580/TS2591) is the host's error, not a platform use.
  const unresolved = new Set(ctx.diagnostics.filter(d => [2304, 2552, 2580, 2582, 2591].includes(d.code)).map(d => d.start))
  const report = (node: ts.Node, name: string): void => {
    const { start, end } = ctx.virtual.toOriginal(node.getStart(file), node.end)
    if (unresolved.has(start)) return
    if (!diagnostics.some(d => d.start === start)) diagnostics.push({ start, length: end - start, code: 4402, messageText: name + MESSAGE })
  }
  for (const s of file.statements) {
    if (!t.isImportDeclaration(s) || !t.isStringLiteral(s.moduleSpecifier) || !isPlatformModule(s.moduleSpecifier.text)) continue
    const c = s.importClause
    const values = c && !c.isTypeOnly && (c.name || c.namedBindings && (t.isNamespaceImport(c.namedBindings) || c.namedBindings.elements.some(e => !e.isTypeOnly)))
    if (values || !c) report(s.moduleSpecifier, s.moduleSpecifier.text)
  }
  const visit = (n: ts.Node): void => {
    // A `module` block is TypeScript, whose platform code stays allowed (VIP-40).
    if (t.isImportDeclaration(n) || t.isTypeAliasDeclaration(n) || t.isInterfaceDeclaration(n) || t.isModuleDeclaration(n)) return
    let use: ts.Expression | undefined
    if (t.isIdentifier(n) && GLOBALS.has(n.text) && !bound.has(n.text) && isValueUse(t, n)) use = n
    else if (t.isPropertyAccessExpression(n) && t.isIdentifier(n.expression) && n.expression.text === "globalThis" && t.isIdentifier(n.name) && GLOBALS.has(n.name.text) && !bound.has("globalThis")) use = n
    if (use) {
      // Name the API: `process.cwd`, `crypto.randomUUID`, or the global itself.
      const member = t.isPropertyAccessExpression(use.parent) && use.parent.expression === use ? use.parent : use
      report(member, pathOf(t, member).replace(/^globalThis\./, ""))
      return
    }
    t.forEachChild(n, visit)
  }
  t.forEachChild(file, visit)
  return { diagnostics }
}
