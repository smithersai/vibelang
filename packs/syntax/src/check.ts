// The syntax pack's checkFile hook: platform globals, platform imports/exports, unlisted host globals and
// forbidden host members on allowlisted constructors (D310, VIP-33, Chapter 11; platform.go,
// host_global_declarations.go, platform_host_members.go, platform_type_imports.go, platform_type_exports.go).
import { existsSync, readFileSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import type ts from "typescript"
import type { CheckContext, CheckFileDiagnostic, CheckFileResult, QueryDeclaration, QueryTypeResult } from "vibelang-lang-mapper"

const MESSAGE = " is platform code, which VibeLang code does not use directly."
const UNLISTED = " reads a host global. Use an injected Effect service, or move the platform code to a .ts file."
const HOST_MEMBER = " reaches the host and cannot be used in a .vibe file."
const PLATFORM_PACKAGES = new Set(["@types/node", "@types/bun", "bun-types", "@types/deno", "undici-types"])

const GLOBALS = new Set(("fetch XMLHttpRequest EventSource WebSocket setTimeout setInterval setImmediate clearTimeout clearInterval clearImmediate " +
  "queueMicrotask requestAnimationFrame cancelAnimationFrame requestIdleCallback cancelIdleCallback process console crypto performance " +
  "localStorage sessionStorage indexedDB Worker SharedWorker importScripts postMessage document window self navigator location history " +
  "alert confirm prompt matchMedia FileReader AudioContext HTMLElement CSS getComputedStyle ResizeObserver crossOriginIsolated " +
  "addEventListener removeEventListener dispatchEvent require module exports __dirname __filename Buffer Bun Deno global caches BroadcastChannel").split(" "))

const ALLOWLIST = new Set(["AbortController", "AbortSignal", "TextDecoder", "TextEncoder", "URL", "URLSearchParams", "atob", "btoa", "structuredClone"])

/** Effect root/subpath prelude namespaces that collide with DOM globals when effectModules is enabled (VIP-14). */
const PRELUDE_EFFECT_MODULES = new Set(["Cache", "Console", "Event", "FileSystem", "Headers", "Option", "Path", "Pool", "Queue", "Request", "Response", "Socket", "Stream", "Terminal", "Worker"])

const MODULES = new Set(("_http_agent _http_client _http_common _http_incoming _http_outgoing _http_server _stream_duplex _stream_passthrough " +
  "_stream_readable _stream_transform _stream_wrap _stream_writable _tls_common _tls_wrap assert assert/strict async_hooks buffer child_process " +
  "cluster console constants crypto dgram diagnostics_channel dns dns/promises domain events fs fs/promises http http2 https inspector " +
  "inspector/promises module net os path path/posix path/win32 perf_hooks process punycode querystring readline readline/promises repl " +
  "stream stream/consumers stream/promises stream/web string_decoder sys timers timers/promises tls trace_events tty url util util/types v8 " +
  "vm wasi worker_threads zlib").split(" "))

const CLOCK_READS = new Set(["crypto.randomUUID", "crypto.getRandomValues", "performance.now"])

export const isPlatformModule = (specifier: string): boolean =>
  specifier.startsWith("node:") || specifier === "bun" || specifier.startsWith("bun:") || MODULES.has(specifier)

const pkgCache = new Map<string, string>()
function packageOf(fileName: string): string {
  for (let dir = dirname(fileName); ; dir = dirname(dir)) {
    const cached = pkgCache.get(dir)
    if (cached !== undefined) return cached
    const manifest = join(dir, "package.json")
    if (existsSync(manifest)) {
      let name = ""
      try { name = JSON.parse(readFileSync(manifest, "utf8")).name ?? "" } catch { name = "" }
      pkgCache.set(dir, name)
      return name
    }
    const parent = dirname(dir)
    if (parent === dir) { pkgCache.set(dir, ""); return "" }
  }
}

interface ProjectConfig { readonly verbatimModuleSyntax: boolean; readonly effectModules: boolean }
const configCache = new Map<string, ProjectConfig>()
function readProjectConfig(fileName: string): ProjectConfig {
  for (let dir = dirname(fileName); ; dir = dirname(dir)) {
    const cached = configCache.get(dir)
    if (cached) return cached
    const path = join(dir, "tsconfig.json")
    if (existsSync(path)) {
      let verbatimModuleSyntax = false, effectModules = true
      try {
        const json = JSON.parse(readFileSync(path, "utf8"))
        verbatimModuleSyntax = json.compilerOptions?.verbatimModuleSyntax === true
        effectModules = json.vibe?.effectModules !== false && json.compilerOptions?.vibelang?.effectModules !== false
      } catch { /* ignore */ }
      const cfg = { verbatimModuleSyntax, effectModules }
      configCache.set(dir, cfg)
      return cfg
    }
    const parent = dirname(dir)
    if (parent === dir) return { verbatimModuleSyntax: false, effectModules: true }
  }
}

function isAllowlistedDecl(decls: readonly QueryDeclaration[] | undefined): boolean {
  if (!decls?.length) return false
  return decls.every(d => {
    const m = /^(?:(?:declare\s+)?(?:var|const|let|function|interface|class)\s+)?([\w$]+)/.exec(d.text.trim())
    return !!m && ALLOWLIST.has(m[1])
  })
}

function isHostDeclarations(decls: readonly QueryDeclaration[] | undefined, unlisted = false): boolean {
  if (!decls?.length) return false
  let host = false
  for (const d of decls) {
    if (d.defaultLibrary) {
      const base = basename(d.fileName)
      if (base.startsWith("lib.es") || base.startsWith("lib.decorators")) return false
      if (base.startsWith("lib.dom") || base.startsWith("lib.webworker") || base === "lib.scripthost.d.ts") host = true
    } else {
      const pkg = packageOf(d.fileName)
      if (unlisted ? pkg === "@types/node" : PLATFORM_PACKAGES.has(pkg)) host = true
    }
  }
  return host
}

function skipOuter(t: typeof ts, node: ts.Expression, assertions = true): ts.Expression {
  for (;;) {
    if (t.isParenthesizedExpression(node)) node = node.expression
    else if (assertions && (t.isAsExpression(node) || t.isTypeAssertionExpression(node) || t.isSatisfiesExpression(node) || t.isNonNullExpression(node))) node = node.expression
    else return node
  }
}

function legacyLiteralKey(t: typeof ts, key: ts.Expression | undefined): string {
  if (!key) return ""
  const inner = skipOuter(t, key, true)
  return t.isStringLiteral(inner) || t.isNoSubstitutionTemplateLiteral(inner) ? inner.text : ""
}

function staticMemberName(t: typeof ts, node: ts.Node, unwrapKey = false): string {
  if (t.isQualifiedName(node)) return node.right.text
  if (t.isPropertyAccessExpression(node)) return node.name.text
  if (t.isElementAccessExpression(node)) {
    const arg = unwrapKey ? skipOuter(t, node.argumentExpression, true) : node.argumentExpression
    return t.isStringLiteral(arg) || t.isNoSubstitutionTemplateLiteral(arg) ? arg.text : ""
  }
  return ""
}

function propertyNameKey(t: typeof ts, name: ts.PropertyName | undefined): string {
  if (!name) return ""
  if (t.isIdentifier(name) || t.isStringLiteral(name) || t.isNoSubstitutionTemplateLiteral(name)) return name.text
  if (t.isComputedPropertyName(name)) return legacyLiteralKey(t, name.expression)
  return ""
}

function bindsName(t: typeof ts, name: ts.BindingName, text: string): boolean {
  if (t.isIdentifier(name)) return name.text === text
  return name.elements.some(e => !t.isOmittedExpression(e) && bindsName(t, e.name, text))
}

/** Whether `name` is lexically declared in a scope enclosing `node` (excluding type-only imports). */
function isLexicallyShadowed(t: typeof ts, node: ts.Node, name: string, excludePrelude = false): boolean {
  for (let scope: ts.Node | undefined = node.parent; scope; scope = scope.parent) {
    if (t.isFunctionLike(scope)) {
      if ((t.isFunctionExpression(scope) || t.isFunctionDeclaration(scope)) && scope.name?.text === name) return true
      if (scope.parameters.some(p => bindsName(t, p.name, name))) return true
    }
    if ((t.isClassExpression(scope) || t.isClassDeclaration(scope)) && scope.name?.text === name) return true
    if (t.isCatchClause(scope) && scope.variableDeclaration && bindsName(t, scope.variableDeclaration.name, name)) return true
    if ((t.isForStatement(scope) || t.isForInStatement(scope) || t.isForOfStatement(scope)) && scope.initializer &&
      t.isVariableDeclarationList(scope.initializer) && scope.initializer.declarations.some(d => bindsName(t, d.name, name))) return true
    if (t.isBlock(scope) || t.isModuleBlock(scope) || t.isSourceFile(scope) || t.isCaseClause(scope) || t.isDefaultClause(scope)) {
      for (const s of scope.statements) {
        if (t.isVariableStatement(s) && s.declarationList.declarations.some(d => bindsName(t, d.name, name))) return true
        if ((t.isFunctionDeclaration(s) || t.isClassDeclaration(s) || t.isEnumDeclaration(s)) && s.name?.text === name) return true
        if (t.isImportEqualsDeclaration(s) && !s.isTypeOnly && s.name.text === name) return true
        if (t.isImportDeclaration(s) && s.importClause && !s.importClause.isTypeOnly) {
          if (excludePrelude && t.isStringLiteral(s.moduleSpecifier) && /\/prelude$/.test(s.moduleSpecifier.text)) continue
          const c = s.importClause
          if (c.name?.text === name) return true
          const b = c.namedBindings
          if (b && t.isNamespaceImport(b) && b.name.text === name) return true
          if (b && t.isNamedImports(b) && b.elements.some(e => !e.isTypeOnly && e.name.text === name)) return true
        }
      }
    }
  }
  return false
}

function isPreludeImported(t: typeof ts, file: ts.SourceFile, name: string): boolean {
  for (const s of file.statements) {
    if (!t.isImportDeclaration(s) || !t.isStringLiteral(s.moduleSpecifier) || !/\/prelude$/.test(s.moduleSpecifier.text)) continue
    const b = s.importClause?.namedBindings
    if (b && t.isNamedImports(b) && b.elements.some(e => !e.isTypeOnly && e.name.text === name)) return true
  }
  return false
}

/** A value use: not a declared name, property name, type position, or import/export specifier. */
function isValueUse(t: typeof ts, node: ts.Node): boolean {
  const p = node.parent
  if (!p) return false
  if (t.isIdentifier(node)) {
    if (t.isPropertyAccessExpression(p) && p.name === node) return false
    if (t.isQualifiedName(p) && p.right === node) return false
    if ((t.isPropertyAssignment(p) || t.isPropertyDeclaration(p) || t.isPropertySignature(p) || t.isMethodDeclaration(p) ||
      t.isMethodSignature(p) || t.isGetAccessor(p) || t.isSetAccessor(p) || t.isEnumMember(p) || t.isVariableDeclaration(p) ||
      t.isParameter(p) || t.isBindingElement(p) || t.isFunctionDeclaration(p) || t.isFunctionExpression(p) ||
      t.isClassDeclaration(p) || t.isClassExpression(p) || t.isInterfaceDeclaration(p) || t.isTypeAliasDeclaration(p) ||
      t.isTypeParameterDeclaration(p) || t.isModuleDeclaration(p) || t.isImportClause(p) || t.isNamespaceImport(p) ||
      t.isImportEqualsDeclaration(p)) && (p as ts.NamedDeclaration).name === node) return false
    if (t.isImportSpecifier(p) || t.isExportSpecifier(p) || t.isLabeledStatement(p) || t.isBreakStatement(p) ||
      t.isContinueStatement(p) || t.isQualifiedName(p) || t.isShorthandPropertyAssignment(p)) return false
  }
  for (let n: ts.Node = node; n.parent; n = n.parent) {
    if (t.isTypeQueryNode(n)) return false
    if (t.isTypeNode(n) && !t.isExpressionWithTypeArguments(n)) return false
    if (t.isExpressionWithTypeArguments(n)) {
      const h = n.parent
      if (h && t.isHeritageClause(h) && h.token === t.SyntaxKind.ImplementsKeyword) return false
      if (h && t.isHeritageClause(h) && h.parent && t.isInterfaceDeclaration(h.parent)) return false
    }
    if (t.isStatement(n) || t.isExpressionStatement(n)) break
  }
  return true
}

function isValueImportAliasRef(t: typeof ts, node: ts.Node): boolean {
  let ref: ts.Node = node
  while (ref.parent && t.isQualifiedName(ref.parent) && ref.parent.left === ref) ref = ref.parent
  const decl = ref.parent
  if (!decl || !t.isImportEqualsDeclaration(decl) || decl.isTypeOnly || decl.moduleReference !== ref) return false
  return t.isQualifiedName(ref)
}

function isGenerator(t: typeof ts, n: ts.Node): boolean {
  return t.isFunctionExpression(n) && !!n.asteriskToken && !!n.parent && t.isCallExpression(n.parent) &&
    t.isIdentifier(n.parent.expression) && /^\$gen(_\d+)?$/.test(n.parent.expression.text)
}

function isWrappedCall(t: typeof ts, call: ts.CallExpression): boolean {
  const c = call.expression
  if (t.isIdentifier(c)) return c.text === "tryPromise" && !isLexicallyShadowed(t, call, "tryPromise", true)
  return t.isPropertyAccessExpression(c) && t.isIdentifier(c.expression) && c.expression.text === "Effect" &&
    (c.name.text === "try" || c.name.text === "tryPromise")
}

function isHatchArgument(t: typeof ts, node: ts.Node): boolean {
  if (t.isFunctionExpression(node) || t.isArrowFunction(node)) {
    let cur: ts.Node = node
    while (cur.parent && t.isParenthesizedExpression(cur.parent)) cur = cur.parent
    let p: ts.Node | undefined = cur.parent
    if (p && t.isPropertyAssignment(p) && t.isIdentifier(p.name) && p.name.text === "try" && p.initializer === cur && p.parent && t.isObjectLiteralExpression(p.parent)) {
      cur = p.parent
      p = cur.parent
    }
    if (p && t.isCallExpression(p) && p.arguments.length === 1 && p.arguments[0] === cur && isWrappedCall(t, p)) return true
  }
  const p = node.parent
  if (!p || !t.isCallExpression(p) || p.arguments[0] !== node) return false
  if (t.isIdentifier(p.expression)) {
    const name = p.expression.text
    if (name === "sync" && p.arguments.length === 1 && !isLexicallyShadowed(t, p, "sync", true)) return true
  }
  return false
}

/** Former platform boundary: Effect.try / Effect.tryPromise / tryPromise / sync / callback, not crossing an inner $gen. */
function inFormerPlatformBoundary(t: typeof ts, node: ts.Node): boolean {
  for (let n: ts.Node | undefined = node; n && n.parent; n = n.parent) {
    if (isGenerator(t, n)) return false
    if (isHatchArgument(t, n)) return true
    const p: ts.Node = n.parent
    if (t.isCallExpression(p) && p.arguments[0] === n && t.isIdentifier(p.expression)) {
      const name = p.expression.text
      if ((name === "callback" || name === "sync" && (t.isFunctionExpression(skipOuter(t, n as ts.Expression, false)) || t.isArrowFunction(skipOuter(t, n as ts.Expression, false)))) &&
        !isLexicallyShadowed(t, p, name, true)) return true
    }
  }
  return false
}

function isPlatformRunParent(t: typeof ts, value: ts.Node): { use: ts.Node; runs: boolean; isClockCall?: ts.CallExpression } {
  let cur = value, p = value.parent
  while (p && t.isParenthesizedExpression(p)) { cur = p; p = p.parent }
  if (!p) return { use: value, runs: false }
  if ((t.isCallExpression(p) || t.isNewExpression(p)) && p.expression === cur) return { use: cur, runs: true }
  if (t.isTaggedTemplateExpression(p) && p.tag === cur) return { use: cur, runs: true }
  if ((t.isPropertyAccessExpression(p) || t.isElementAccessExpression(p)) && p.expression === cur) {
    if (p.parent && t.isCallExpression(p.parent) && p.parent.expression === p) {
      const member = staticMemberName(t, p)
      const rootName = t.isIdentifier(value) ? value.text : staticMemberName(t, value)
      if (CLOCK_READS.has(`${rootName}.${member}`)) return { use: p.parent, runs: true, isClockCall: p.parent }
    }
    return { use: p, runs: true }
  }
  if (t.isVariableDeclaration(p) && p.initializer === cur && (t.isObjectBindingPattern(p.name) || t.isArrayBindingPattern(p.name))) return { use: cur, runs: true }
  if (t.isBinaryExpression(p) && p.operatorToken.kind === t.SyntaxKind.EqualsToken && p.right === cur && (t.isObjectLiteralExpression(p.left) || t.isArrayLiteralExpression(p.left))) return { use: cur, runs: true }
  if (t.isSpreadElement(p) || t.isSpreadAssignment(p)) return { use: cur, runs: true }
  return { use: value, runs: false }
}

export async function check(ctx: CheckContext): Promise<CheckFileResult | undefined> {
  if (!/\.vibex?$/.test(ctx.fileName)) return undefined
  const t = ctx.ts, file = ctx.virtual.ast
  const config = readProjectConfig(ctx.fileName)
  const diagnostics: CheckFileDiagnostic[] = []
  const unresolved = new Set(ctx.diagnostics.filter(d => [1361, 1362, 2304, 2339, 2552, 2580, 2582, 2591, 2693, 7017, 7053].includes(d.code)).map(d => d.start))

  const symCache = new Map<number, Promise<QueryTypeResult>>()
  const symAt = (node: ts.Node): Promise<QueryTypeResult> => {
    const offset = node.getStart(file)
    let hit = symCache.get(offset)
    if (!hit) {
      hit = ctx.queryType({ kind: "symbolAtOffset", offset, originalOffset: false }).catch(() => ({ found: false }))
      symCache.set(offset, hit)
    }
    return hit
  }

  const textOf = (node: ts.Node): string => {
    const { start, end, fidelity } = ctx.virtual.toOriginal(node.getStart(file), node.end)
    return fidelity === 0 && end > start ? ctx.originalText.slice(start, end) : node.getText(file)
  }

  const report = (node: ts.Node, messageText: string, category?: "warning"): void => {
    const { start, end } = ctx.virtual.toOriginal(node.getStart(file), node.end)
    for (const u of unresolved) if (u >= start && u < end) return
    if (diagnostics.some(d => d.start === start)) return
    diagnostics.push({ start, length: Math.max(1, end - start), code: 4402, messageText, ...category ? { category } : {} })
  }

  // 1. Top-level platform imports & exports (checkPlatformImport, checkPlatformTypeImports, checkPlatformTypeExports).
  for (const s of file.statements) {
    if (t.isImportEqualsDeclaration(s) && !s.isTypeOnly && t.isExternalModuleReference(s.moduleReference) &&
      t.isStringLiteral(s.moduleReference.expression) && isPlatformModule(s.moduleReference.expression.text)) {
      report(s.name, `${s.name.text} from ${s.moduleReference.expression.text} is platform code, which a .vibe file does not import as a value.`)
      continue
    }
    if (t.isImportDeclaration(s) && t.isStringLiteral(s.moduleSpecifier) && isPlatformModule(s.moduleSpecifier.text)) {
      const mod = s.moduleSpecifier.text, c = s.importClause
      if (!c) { report(s.moduleSpecifier, `${mod} is platform code, which VibeLang code does not import.`); continue }
      if (c.isTypeOnly) continue
      if (c.name) report(c.name, `${c.name.text} from ${mod} is platform code, which a .vibe file does not import as a value.`)
      const b = c.namedBindings
      if (b && t.isNamespaceImport(b)) {
        report(b.name, `${b.name.text} from ${mod} is platform code, which a .vibe file does not import as a value.`)
      } else if (b && t.isNamedImports(b)) {
        const values = b.elements.filter(e => !e.isTypeOnly)
        for (const e of values) report(e, `${e.name.text} from ${mod} is platform code, which a .vibe file does not import as a value.`)
        if (!values.length && !c.name && config.verbatimModuleSyntax) {
          report(s, `This import keeps a runtime load of ${mod}; write import type for type bindings, or move the import to a .ts file.`)
        }
      }
      continue
    }
    if (t.isExportDeclaration(s) && !s.isTypeOnly && s.moduleSpecifier && t.isStringLiteral(s.moduleSpecifier) && isPlatformModule(s.moduleSpecifier.text)) {
      const mod = s.moduleSpecifier.text, ec = s.exportClause
      if (!ec || !t.isNamedExports(ec)) {
        report(s.moduleSpecifier, `${mod} is platform code, which VibeLang code does not import.`)
      } else {
        const values = ec.elements.filter(e => !e.isTypeOnly)
        for (const e of values) report(e, `${e.name.text} from ${mod} is platform code, which a .vibe file does not import as a value.`)
        if (!values.length && config.verbatimModuleSyntax) {
          report(s.moduleSpecifier, `This export keeps a runtime load of ${mod}; write export type for type bindings, or move the export to a .ts file.`)
        }
      }
    }
  }

  // Helper: whether `node` resolves to the real built-in globalThis (not shadowed).
  const isGlobalThis = async (node: ts.Node): Promise<boolean> => {
    const inner = t.isExpression(node) ? skipOuter(t, node, true) : node
    if (t.isPropertyAccessExpression(inner) || t.isElementAccessExpression(inner) || t.isQualifiedName(inner)) {
      if (staticMemberName(t, inner) !== "globalThis") return false
      return isGlobalThis(t.isQualifiedName(inner) ? inner.left : inner.expression)
    }
    if (!t.isIdentifier(inner) || inner.text !== "globalThis") return false
    const sym = await symAt(inner)
    if (sym.found) return sym.symbolName === "globalThis" && !sym.declarations?.length
    return !isLexicallyShadowed(t, inner, "globalThis")
  }

  // Helper: whether a receiver chain reaches the host (rooted at globalThis or a non-allowlisted host global).
  const receiverReachesHost = async (expr: ts.Expression): Promise<boolean> => {
    let cur = skipOuter(t, expr, true)
    while (t.isPropertyAccessExpression(cur) || t.isElementAccessExpression(cur)) {
      const key = staticMemberName(t, cur, true)
      if (key && ALLOWLIST.has(key)) return false
      cur = skipOuter(t, cur.expression, true)
    }
    if (!t.isIdentifier(cur)) return false
    if (cur.text === "globalThis") return isGlobalThis(cur)
    if (ALLOWLIST.has(cur.text)) return false
    if (config.effectModules && PRELUDE_EFFECT_MODULES.has(cur.text)) return false
    const sym = await symAt(cur)
    if (sym.found && sym.symbolName && ALLOWLIST.has(sym.symbolName)) return false
    return sym.found ? isHostDeclarations(sym.declarations) : false
  }

  // Helper: whether `node` is a listed platform global reference.
  const isListedPlatformRef = async (node: ts.Node): Promise<string | undefined> => {
    if (t.isIdentifier(node)) {
      const shorthand = !!node.parent && t.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
      if (!shorthand && !isValueUse(t, node) && !isValueImportAliasRef(t, node)) return undefined
      if (!GLOBALS.has(node.text)) return undefined
      if (config.effectModules && PRELUDE_EFFECT_MODULES.has(node.text)) return undefined
      if (shorthand) {
        if (isLexicallyShadowed(t, node, node.text) || isPreludeImported(t, file, node.text)) return undefined
        return node.text
      }
      const sym = await symAt(node)
      if (sym.found) return isHostDeclarations(sym.declarations) ? node.text : undefined
      return !isLexicallyShadowed(t, node, node.text) && !isPreludeImported(t, file, node.text) ? node.text : undefined
    }
    if (t.isPropertyAccessExpression(node) || t.isElementAccessExpression(node) || t.isQualifiedName(node) && isValueImportAliasRef(t, node)) {
      const name = staticMemberName(t, node)
      if (!name || name === "globalThis" || !GLOBALS.has(name)) return undefined
      const recv = t.isQualifiedName(node) ? node.left : node.expression
      if (!await isGlobalThis(recv)) return undefined
      // If queryType can resolve the member's symbol, verify it isn't a non-host user augmentation only.
      if (t.isPropertyAccessExpression(node)) {
        const sym = await symAt(node.name)
        if (sym.found && sym.declarations?.length && !isHostDeclarations(sym.declarations)) return undefined
      }
      return name
    }
    return undefined
  }

  // 2. Host-member tracking (platform_host_members.go): AbortSignal.timeout, URL.createObjectURL, URL.revokeObjectURL.
  type HostVal = { root: string; member: string } | undefined
  const hostProp = (val: HostVal, key: string): HostVal => {
    if (!val || val.member) return undefined
    if (val.root === "AbortSignal" && key === "timeout") return { root: "AbortSignal", member: "timeout" }
    if (val.root === "URL" && (key === "createObjectURL" || key === "revokeObjectURL")) return { root: "URL", member: key }
    return undefined
  }

  // Track writes to local variables so only unmodified local `let`s and `const`s propagate host-member identity.
  const writtenNames = new Set<string>()
  const findWrites = (n: ts.Node): void => {
    if (t.isBinaryExpression(n) && n.operatorToken.kind >= t.SyntaxKind.FirstAssignment && n.operatorToken.kind <= t.SyntaxKind.LastAssignment) {
      const collectLhs = (lhs: ts.Node): void => {
        if (t.isIdentifier(lhs)) writtenNames.add(lhs.text)
        else if (t.isParenthesizedExpression(lhs)) collectLhs(lhs.expression)
        else if (t.isArrayLiteralExpression(lhs)) lhs.elements.forEach(collectLhs)
        else if (t.isObjectLiteralExpression(lhs)) lhs.properties.forEach(p => {
          if (t.isShorthandPropertyAssignment(p)) writtenNames.add(p.name.text)
          else if (t.isPropertyAssignment(p)) collectLhs(p.initializer)
          else if (t.isSpreadAssignment(p)) collectLhs(p.expression)
        })
        else if (t.isSpreadElement(lhs)) collectLhs(lhs.expression)
      }
      collectLhs(n.left)
    } else if ((t.isPrefixUnaryExpression(n) || t.isPostfixUnaryExpression(n)) &&
      (n.operator === t.SyntaxKind.PlusPlusToken || n.operator === t.SyntaxKind.MinusMinusToken) && t.isIdentifier(n.operand)) {
      writtenNames.add(n.operand.text)
    }
    t.forEachChild(n, findWrites)
  }
  findWrites(file)

  // Map lexical binding declarations in this file by start offset so we can follow const/stable-let aliases accurately.
  const localDecls = new Map<string, (ts.VariableDeclaration | ts.BindingElement)[]>()
  const collectDecls = (n: ts.Node): void => {
    if (t.isVariableDeclaration(n) && t.isIdentifier(n.name)) {
      const list = localDecls.get(n.name.text) ?? []
      list.push(n); localDecls.set(n.name.text, list)
    } else if (t.isBindingElement(n) && t.isIdentifier(n.name)) {
      const list = localDecls.get(n.name.text) ?? []
      list.push(n); localDecls.set(n.name.text, list)
    }
    t.forEachChild(n, collectDecls)
  }
  collectDecls(file)

  const isStableVar = (decl: ts.VariableDeclaration, name: string): boolean => {
    const list = decl.parent
    if (!t.isVariableDeclarationList(list)) return false
    if ((list.flags & t.NodeFlags.Const) !== 0) return true
    if ((list.flags & t.NodeFlags.Let) !== 0 && !writtenNames.has(name)) {
      for (let p: ts.Node | undefined = decl.parent; p; p = p.parent) if (t.isFunctionLike(p)) return true
    }
    return false
  }

  /** Resolves the innermost declaration of `name` visible at `at`, if any. */
  const findLocalDecl = (at: ts.Node, name: string): ts.VariableDeclaration | ts.BindingElement | "shadowed" | undefined => {
    for (let scope: ts.Node | undefined = at.parent; scope; scope = scope.parent) {
      if (t.isFunctionLike(scope)) {
        if (scope.parameters.some(p => bindsName(t, p.name, name))) return "shadowed"
      }
      if (t.isBlock(scope) || t.isModuleBlock(scope) || t.isSourceFile(scope)) {
        for (const s of scope.statements) {
          if (t.isVariableStatement(s)) {
            for (const d of s.declarationList.declarations) {
              if (t.isIdentifier(d.name) && d.name.text === name) return d
              if (t.isObjectBindingPattern(d.name)) {
                for (const el of d.name.elements) if (t.isIdentifier(el.name) && el.name.text === name) return el
              }
            }
          } else if ((t.isFunctionDeclaration(s) || t.isClassDeclaration(s)) && s.name?.text === name) return "shadowed"
        }
      }
    }
    return undefined
  }

  const hostOrigin = async (node: ts.Node | undefined, seen = new Set<ts.Node>()): Promise<HostVal> => {
    if (!node || seen.has(node)) return undefined
    const cur = t.isExpression(node) ? skipOuter(t, node, true) : node
    if (seen.has(cur)) return undefined
    seen.add(cur)
    if (t.isPropertyAccessExpression(cur) || t.isElementAccessExpression(cur)) {
      const recv = await hostOrigin(cur.expression, seen)
      const key = staticMemberName(t, cur, recv?.root === "AbortSignal" || recv?.root === "URL")
      if (!key) return undefined
      if (recv?.root === "globalThis") {
        if (key === "globalThis") return recv
        if (key === "AbortSignal" || key === "URL") {
          if (t.isPropertyAccessExpression(cur)) {
            const sym = await symAt(cur.name)
            if (sym.found && !isHostDeclarations(sym.declarations, true)) return undefined
          }
          return { root: key, member: "" }
        }
      }
      return hostProp(recv, key)
    }
    if (!t.isIdentifier(cur)) return undefined
    if (cur.text === "globalThis" && await isGlobalThis(cur)) return { root: "globalThis", member: "" }
    if (cur.text === "AbortSignal" || cur.text === "URL") {
      if (!isLexicallyShadowed(t, cur, cur.text)) {
        const sym = await symAt(cur)
        if (!sym.found || isHostDeclarations(sym.declarations, true)) return { root: cur.text, member: "" }
      }
      return undefined
    }
    const local = findLocalDecl(cur, cur.text)
    if (!local || local === "shadowed") return undefined
    if (t.isVariableDeclaration(local)) {
      if (!isStableVar(local, cur.text) || !local.initializer) return undefined
      return hostOrigin(local.initializer, seen)
    }
    if (t.isBindingElement(local) && !local.dotDotDotToken && t.isObjectBindingPattern(local.parent) && t.isVariableDeclaration(local.parent.parent)) {
      const vd = local.parent.parent
      if (!isStableVar(vd, cur.text) || !vd.initializer) return undefined
      const key = propertyNameKey(t, local.propertyName ?? (t.isIdentifier(local.name) ? local.name : undefined))
      return hostProp(await hostOrigin(vd.initializer, seen), key)
    }
    return undefined
  }

  // 3. Walk the AST for dynamic imports, listed platform globals, unlisted host globals, and host members.
  const pending: Promise<void>[] = []
  const visit = (node: ts.Node): void => {
    if (t.isImportDeclaration(node) || t.isExportDeclaration(node) || t.isTypeAliasDeclaration(node) ||
      t.isInterfaceDeclaration(node) || t.isModuleDeclaration(node) || t.isTypeQueryNode(node)) return

    // Dynamic import("node:fs") or import(`node:fs`).
    if (t.isCallExpression(node) && node.expression.kind === t.SyntaxKind.ImportKeyword && node.arguments.length > 0) {
      const arg = node.arguments[0]
      if ((t.isStringLiteral(arg) || t.isNoSubstitutionTemplateLiteral(arg)) && isPlatformModule(arg.text)) {
        report(arg, `${arg.text} is platform code, which VibeLang code does not import.`)
      }
    }

    // Binding element destructuring a forbidden host member: `const { timeout: { name } } = AbortSignal` or `const { ["timeout"]: x } = AbortSignal`.
    if (t.isBindingElement(node) && !node.dotDotDotToken && t.isObjectBindingPattern(node.parent) && t.isVariableDeclaration(node.parent.parent)) {
      const vd = node.parent.parent
      if (vd.initializer) {
        const keyNode = node.propertyName ?? (t.isIdentifier(node.name) ? node.name : undefined)
        const key = propertyNameKey(t, keyNode)
        if (key === "timeout" || key === "createObjectURL" || key === "revokeObjectURL") {
          const at = t.isIdentifier(node.name) ? node.name : (node.propertyName ?? node)
          pending.push((async () => {
            const val = hostProp(await hostOrigin(vd.initializer), key)
            if (val?.member) report(at, `${val.root}.${val.member}${HOST_MEMBER}`)
          })())
        }
      }
    }

    // Check listed platform globals, unlisted host globals, and host-member reads.
    if (t.isIdentifier(node) || t.isPropertyAccessExpression(node) || t.isElementAccessExpression(node) || t.isQualifiedName(node)) {
      const n = node
      pending.push((async () => {
        // A. Listed platform global?
        const listed = await isListedPlatformRef(n)
        if (listed) {
          const { use, isClockCall } = isPlatformRunParent(t, n)
          const warn = inFormerPlatformBoundary(t, n) ? "warning" as const : undefined
          if (isClockCall) {
            report(isClockCall, `${textOf(isClockCall.expression)}()${MESSAGE}`, warn)
          } else {
            report(use, `${textOf(use).replace(/^globalThis\./, "")}${MESSAGE}`, warn)
          }
          return
        }

        // B. Forbidden host member on AbortSignal / URL (including via aliases and shorthand properties)?
        const skipBindingId = t.isIdentifier(n) && !!n.parent && t.isBindingElement(n.parent) && (n.parent.name === n || n.parent.propertyName === n)
        const isShorthandId = t.isIdentifier(n) && !!n.parent && t.isShorthandPropertyAssignment(n.parent) && n.parent.name === n
        if (!skipBindingId && (t.isIdentifier(n) && (isValueUse(t, n) || isShorthandId) || (t.isPropertyAccessExpression(n) || t.isElementAccessExpression(n)) && isValueUse(t, n))) {
          const hv = await hostOrigin(n)
          if (hv?.member) {
            report(n, `${hv.root}.${hv.member}${HOST_MEMBER}`)
            return
          }
        }

        // C. Unlisted host global (host_global_declarations.go)?
        if (t.isIdentifier(n)) {
          if (GLOBALS.has(n.text) || ALLOWLIST.has(n.text) || n.text === "globalThis") return
          if (config.effectModules && PRELUDE_EFFECT_MODULES.has(n.text)) return
          if (!isShorthandId && !isValueUse(t, n) && !isValueImportAliasRef(t, n)) return
          if (isShorthandId && (isLexicallyShadowed(t, n, n.text) || isPreludeImported(t, file, n.text))) return
          const sym = await symAt(n)
          if (!sym.found) return
          if (sym.symbolName && (ALLOWLIST.has(sym.symbolName) || GLOBALS.has(sym.symbolName))) return
          if (isAllowlistedDecl(sym.declarations)) return
          if (isShorthandId) {
            // symbolAtOffset on shorthand `{ FileReader }` returns the shorthand property itself; check global via name if not listed/prelude.
            return
          }
          if (isHostDeclarations(sym.declarations, true)) {
            report(n, `${textOf(n)}${UNLISTED}`)
          }
        } else if (t.isQualifiedName(n) && isValueImportAliasRef(t, n)) {
          const sym = await symAt(n.right)
          if (sym.found && !GLOBALS.has(n.right.text) && !ALLOWLIST.has(n.right.text) && isHostDeclarations(sym.declarations, true)) {
            report(n, `${textOf(n)}${UNLISTED}`)
          }
        } else if (t.isPropertyAccessExpression(n) && isValueUse(t, n)) {
          if (GLOBALS.has(n.name.text) || ALLOWLIST.has(n.name.text) || n.name.text === "globalThis") return
          if (!await receiverReachesHost(n.expression)) return
          if (await isListedPlatformRef(skipOuter(t, n.expression, true))) return
          const sym = await symAt(n.name)
          if (sym.found && isHostDeclarations(sym.declarations, true)) {
            report(n, `${textOf(n)}${UNLISTED}`)
          }
        } else if (t.isElementAccessExpression(n) && isValueUse(t, n)) {
          const key = staticMemberName(t, n)
          if (!key || GLOBALS.has(key) || ALLOWLIST.has(key) || key === "globalThis") return
          if (!await receiverReachesHost(n.expression)) return
          if (await isListedPlatformRef(skipOuter(t, n.expression, true))) return
          // Element access on globalThis/window with a static string literal key.
          if (await isGlobalThis(n.expression)) {
            const sym = await symAt(n.argumentExpression)
            if (sym.found && isHostDeclarations(sym.declarations, true)) report(n, `${textOf(n)}${UNLISTED}`)
          }
        }
      })())
    }

    t.forEachChild(node, visit)
  }
  t.forEachChild(file, visit)
  await Promise.all(pending)
  diagnostics.sort((a, b) => a.start - b.start || a.code - b.code)
  return { diagnostics }
}
