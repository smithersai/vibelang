// Semantic validation helpers for inline `module` declarations (VIP-40):
// SX4004 (module name used as runtime value), SX4005 (top-level value binding collision),
// and SX4007-SX4009 (module body checks: sibling identifier specifiers, CommonJS, import.meta).
import type { LowerContext, Token, ts } from "vibelang-lang-mapper"

export const CodeModuleValue = 4004
export const CodeModuleBodySpecifier = 4007
export const CodeModuleCommonJS = 4008
export const CodeModuleImportMeta = 4009

const MSG_BODY_SPEC = "An identifier module specifier is not allowed inside a TypeScript module body. Move shared code to a .ts file, or merge the bodies."
const MSG_IMPORT_META = "import.meta is not allowed inside a TypeScript module body. Pass the metadata in, or use a .ts file."
const MSG_EXPORT_EQ = "A module declaration's body is an ES module, which export = cannot end; use export default."
const MSG_IMPORT_REQ = "A module declaration's body is an ES module, which imports with import, not import = require()."

const VIBE_VALUE_DECLS = new Set(["error", "service", "data", "schema", "brand", "task", "workflow", "layer"])

export function blankText(text: string): string {
  return text.replace(/[^\r\n\u2028\u2029]/g, " ")
}

export function decodeIdentifier(raw: string): string {
  if (!raw.includes("\\")) return raw
  return raw.replace(/\\u\{([0-9a-fA-F]+)\}|\\u([0-9a-fA-F]{4})/g, (_, a: string | undefined, b: string | undefined) =>
    String.fromCodePoint(parseInt(a ?? b!, 16)))
}

export function isWord(t: typeof ts, tok: Token | undefined): tok is Token {
  if (!tok) return false
  const K = t.SyntaxKind
  return tok.kind === K.Identifier || (tok.kind >= K.FirstKeyword && tok.kind <= K.LastKeyword)
}

export function isIdentifierToken(t: typeof ts, tok: Token | undefined): boolean {
  if (!tok) return false
  const K = t.SyntaxKind
  return tok.kind === K.Identifier || (tok.kind > K.LastFutureReservedWord && tok.kind <= K.LastKeyword)
}

/** Collects top-level value bindings of the file (excluding module bodies) for SX4005 collision checks. */
export function collectTopLevelValueBindings(t: typeof ts, source: string, tokens: readonly Token[], jsx: boolean, excluded: readonly [number, number][]): Set<string> {
  const K = t.SyntaxKind
  const names = new Set<string>()
  let clean = source
  for (let k = excluded.length - 1; k >= 0; k--) {
    const [a, b] = excluded[k]
    clean = clean.slice(0, a) + blankText(clean.slice(a, b)) + clean.slice(b)
  }
  const sf = t.createSourceFile(jsx ? "/check.tsx" : "/check.ts", clean, t.ScriptTarget.Latest, true, jsx ? t.ScriptKind.TSX : t.ScriptKind.TS)
  const addBinding = (name: ts.BindingName): void => {
    if (t.isIdentifier(name)) { names.add(name.text); return }
    for (const el of name.elements) if (!t.isOmittedExpression(el)) addBinding(el.name)
  }
  for (const s of sf.statements) {
    if (t.isVariableStatement(s)) {
      for (const d of s.declarationList.declarations) addBinding(d.name)
    } else if ((t.isFunctionDeclaration(s) || t.isClassDeclaration(s) || t.isEnumDeclaration(s)) && s.name) {
      names.add(s.name.text)
    } else if (t.isImportDeclaration(s) && s.importClause && !s.importClause.isTypeOnly) {
      if (s.importClause.name) names.add(s.importClause.name.text)
      const nb = s.importClause.namedBindings
      if (nb && t.isNamespaceImport(nb)) names.add(nb.name.text)
      else if (nb && t.isNamedImports(nb)) {
        for (const el of nb.elements) if (!el.isTypeOnly) names.add(el.name.text)
      }
    }
  }
  const inExcluded = (pos: number): boolean => excluded.some(([a, b]) => pos >= a && pos < b)
  let braceDepth = 0
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]
    if (inExcluded(tok.start)) continue
    if (tok.kind === K.OpenBraceToken) { braceDepth++; continue }
    if (tok.kind === K.CloseBraceToken) { braceDepth = Math.max(0, braceDepth - 1); continue }
    if (braceDepth > 0) continue
    if (!VIBE_VALUE_DECLS.has(tok.text) || !isWord(t, tok)) continue
    let next = tokens[i + 1]
    if (tok.text === "schema" && next && !next.lineBreak && ["error", "data", "service"].includes(next.text)) next = tokens[i + 2]
    if (next && !next.lineBreak && isIdentifierToken(t, next)) names.add(decodeIdentifier(next.text))
  }
  return names
}

/** Checks a module body for SX4007 (identifier specifiers), SX4008 (CommonJS), SX4009 (import.meta). */
export function checkModuleBody(
  ctx: LowerContext, bodyStart: number, bodyEnd: number, jsx: boolean,
  findRefs: (t: typeof ts, tokens: readonly Token[], from: number, to: number, excluded: readonly [number, number][]) => { readonly token: Token }[],
): boolean {
  const t = ctx.ts, K = t.SyntaxKind, source = ctx.source
  const bodyTokensStart = ctx.tokens.findIndex(tok => tok.start >= bodyStart)
  let bodyTokensEnd = bodyTokensStart < 0 ? 0 : bodyTokensStart
  while (bodyTokensEnd < ctx.tokens.length && ctx.tokens[bodyTokensEnd].end <= bodyEnd) bodyTokensEnd++
  if (bodyTokensStart >= 0 && bodyTokensEnd > bodyTokensStart) {
    for (const ref of findRefs(t, ctx.tokens, bodyTokensStart, bodyTokensEnd, [])) {
      ctx.report({ start: ref.token.start, length: ref.token.end - ref.token.start, code: CodeModuleBodySpecifier, message: MSG_BODY_SPEC })
    }
  }
  const padded = blankText(source.slice(0, bodyStart)) + source.slice(bodyStart, bodyEnd)
  const sf = t.createSourceFile(jsx ? "/body.tsx" : "/body.ts", padded, t.ScriptTarget.Latest, true, jsx ? t.ScriptKind.TSX : t.ScriptKind.TS)
  const visit = (n: ts.Node): void => {
    if (t.isMetaProperty(n) && n.keywordToken === K.ImportKeyword) {
      const start = n.getStart(sf)
      ctx.report({ start, length: n.end - start, code: CodeModuleImportMeta, message: MSG_IMPORT_META })
      return
    }
    t.forEachChild(n, visit)
  }
  t.forEachChild(sf, visit)
  let isExternalModule = false
  for (const s of sf.statements) {
    if (t.isImportDeclaration(s) || t.isExportDeclaration(s) || t.isExportAssignment(s)) isExternalModule = true
    if (t.canHaveModifiers(s) && t.getModifiers(s)?.some(m => m.kind === K.ExportKeyword)) isExternalModule = true
    if (t.isExportAssignment(s) && s.isExportEquals) {
      const start = s.getStart(sf)
      ctx.report({ start, length: s.end - start, code: CodeModuleCommonJS, message: MSG_EXPORT_EQ })
    } else if (t.isImportEqualsDeclaration(s) && t.isExternalModuleReference(s.moduleReference)) {
      const start = s.getStart(sf)
      ctx.report({ start, length: s.end - start, code: CodeModuleCommonJS, message: MSG_IMPORT_REQ })
    }
  }
  return isExternalModule
}

/** Checks for SX4004: reads of a declared module name as a runtime value outside module bodies. */
export function checkModuleValueUses(ctx: LowerContext, moduleNames: ReadonlySet<string>, jsx: boolean, cleanSource: string): void {
  if (!moduleNames.size) return
  const t = ctx.ts
  // Blank `effect` modifier before functions/arrows/blocks so stock TS parses parameter scopes (e.g. `effect (text: string) => ...`).
  const parseable = cleanSource.replace(/(?<![\w$.])effect(?=[ \t]+(?:function\b|\(|<|[A-Za-z_$][\w$]*[ \t]*=>|\{))/g, "      ")
  const sf = t.createSourceFile(jsx ? "/values.tsx" : "/values.ts", parseable, t.ScriptTarget.Latest, true, jsx ? t.ScriptKind.TSX : t.ScriptKind.TS)
  const scopes: Set<string>[] = [new Set()]
  const isShadowed = (name: string): boolean => scopes.some(s => s.has(name))
  const addBinding = (name: ts.BindingName, scope: Set<string>): void => {
    if (t.isIdentifier(name)) { scope.add(name.text); return }
    for (const el of name.elements) if (!t.isOmittedExpression(el)) addBinding(el.name, scope)
  }
  const collectBlockBindings = (nodes: readonly ts.Statement[], scope: Set<string>): void => {
    for (const s of nodes) {
      if (t.isVariableStatement(s)) for (const d of s.declarationList.declarations) addBinding(d.name, scope)
      else if ((t.isFunctionDeclaration(s) || t.isClassDeclaration(s) || t.isEnumDeclaration(s)) && s.name) scope.add(s.name.text)
    }
  }
  const isValueRead = (id: ts.Identifier): boolean => {
    const p = id.parent
    if (!p) return false
    if (t.isPropertyAccessExpression(p) && p.name === id) return false
    if (t.isQualifiedName(p) && p.right === id) return false
    if (t.isExportSpecifier(p)) {
      const decl = p.parent?.parent
      return !!decl && t.isExportDeclaration(decl) && !decl.moduleSpecifier && !decl.isTypeOnly && !p.isTypeOnly && (p.propertyName ?? p.name) === id
    }
    if (t.isImportSpecifier(p) || t.isNamespaceImport(p) || t.isImportClause(p) || t.isNamespaceExport(p) || t.isImportAttribute(p)) return false
    if (t.isBindingElement(p) && p.propertyName === id) return false
    if (t.isLabeledStatement(p) || t.isBreakStatement(p) || t.isContinueStatement(p) || t.isMetaProperty(p) || t.isJsxAttribute(p)) return false
    if ((t.isPropertyAssignment(p) || t.isMethodDeclaration(p) || t.isGetAccessor(p) || t.isSetAccessor(p) ||
      t.isPropertyDeclaration(p) || t.isPropertySignature(p) || t.isVariableDeclaration(p) || t.isParameter(p) ||
      t.isBindingElement(p) || t.isFunctionDeclaration(p) || t.isClassDeclaration(p) || t.isFunctionExpression(p) ||
      t.isClassExpression(p) || t.isModuleDeclaration(p) || t.isTypeAliasDeclaration(p) ||
      t.isInterfaceDeclaration(p) || t.isEnumDeclaration(p) || t.isTypeParameterDeclaration(p)) && (p as ts.NamedDeclaration).name === id) return false
    for (let n: ts.Node = id; n.parent; n = n.parent) {
      if (t.isTypeQueryNode(n)) return true
      if (t.isTypeNode(n) && !t.isExpressionWithTypeArguments(n)) return false
      if (t.isStatement(n) || t.isExpressionStatement(n)) break
    }
    return true
  }
  const visit = (n: ts.Node): void => {
    if (t.isFunctionLike(n)) {
      const scope = new Set<string>()
      if ((t.isFunctionExpression(n) || t.isFunctionDeclaration(n)) && n.name) scope.add(n.name.text)
      for (const p of n.parameters) addBinding(p.name, scope)
      const body = "body" in n ? n.body : undefined
      if (body && t.isBlock(body)) collectBlockBindings(body.statements, scope)
      scopes.push(scope); t.forEachChild(n, visit); scopes.pop(); return
    }
    if (t.isBlock(n) && !t.isFunctionLike(n.parent)) {
      const scope = new Set<string>(); collectBlockBindings(n.statements, scope)
      scopes.push(scope); t.forEachChild(n, visit); scopes.pop(); return
    }
    if (t.isCatchClause(n)) {
      const scope = new Set<string>()
      if (n.variableDeclaration) addBinding(n.variableDeclaration.name, scope)
      collectBlockBindings(n.block.statements, scope)
      scopes.push(scope); t.forEachChild(n, visit); scopes.pop(); return
    }
    if (t.isForStatement(n) || t.isForInStatement(n) || t.isForOfStatement(n)) {
      const scope = new Set<string>()
      if (n.initializer && t.isVariableDeclarationList(n.initializer)) {
        for (const d of n.initializer.declarations) addBinding(d.name, scope)
      }
      scopes.push(scope); t.forEachChild(n, visit); scopes.pop(); return
    }
    if (t.isIdentifier(n) && moduleNames.has(n.text) && !isShadowed(n.text) && isValueRead(n)) {
      const start = n.getStart(sf)
      ctx.report({
        start, length: n.end - start, code: CodeModuleValue,
        message: `A module name is not a value. Import its exports with a static import from ${n.text}, or use a .ts file for dynamic import().`,
      })
      return
    }
    t.forEachChild(n, visit)
  }
  t.forEachChild(sf, visit)
}
