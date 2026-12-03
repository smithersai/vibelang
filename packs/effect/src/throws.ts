// Throw tracking (VIP-4, chapter 3) over the lowered file. Synchronous VibeLang code never throws: a `throw` left in
// plain code is EK0401. A callable declared outside VibeLang (a .ts, .js or .d.ts module of the project) throws
// `unknown` unless its declaration carries `@throws`; `@throws {never}` makes the call direct. Calling it in effect
// code is EK0403 (wrap it with Effect.try), in plain code EK0401. A callee whose call is an Effect never throws.
import { existsSync, readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import type ts from "typescript"
import { File, format, inEffectCode, isHelper, nearestFunction, pathOf, skipParens } from "./code.ts"

const THROW_PLAIN = "A 'throw' is not allowed outside effect code: synchronous VibeLang code never throws. Make the function 'effect' (its 'throw' becomes 'Effect.fail'), or keep JavaScript's throw in a 'module' block with '@throws' on the function."
const THROW_TOP = "A 'throw' is not allowed at the top level of a VibeLang module. Run it in an 'effect' function, or move the code to a 'module' block, whose throw is JavaScript's."
const CALL_PLAIN = "'{0}' may throw '{1}', and synchronous VibeLang code never throws. Make the function 'effect' and run the call with 'try Effect.try(() => …)', or move the code to a 'module' block with '@throws' on the function."
const CALL_EFFECT = "'{0}' may throw '{1}'. Wrap the call with 'try Effect.try(() => …)'."

interface Foreign { readonly file: ts.SourceFile; readonly name: string }

const parsed = new Map<string, ts.SourceFile | null>()

function foreignFile(f: File, specifier: string): ts.SourceFile | undefined {
  if (!specifier.startsWith(".")) return undefined
  const base = resolve(dirname(f.ctx.fileName), specifier)
  const stem = base.replace(/\.(m|c)?js$/, "")
  for (const candidate of [base, `${stem}.ts`, `${stem}.tsx`, `${stem}.mts`, `${stem}.cts`, `${stem}.d.ts`, `${stem}.d.mts`, `${stem}.js`, `${stem}.mjs`, `${stem}.cjs`]) {
    if (/\.(vibe|vibex)$/.test(candidate) || !existsSync(candidate)) continue
    let hit = parsed.get(candidate)
    if (hit === undefined) {
      const text = readFileSync(candidate, "utf8")
      hit = /^\s*\/\/\s*@vibe\b/m.test(text.slice(0, 400)) ? null : f.t.createSourceFile(candidate, text, f.t.ScriptTarget.Latest, true)
      parsed.set(candidate, hit)
    }
    return hit ?? undefined
  }
  return undefined
}

/** Local name -> the foreign module export it imports (`*` for a namespace import). */
function foreignImports(f: File): Map<string, Foreign> {
  const t = f.t, found = new Map<string, Foreign>()
  for (const s of f.ast.statements) {
    if (!t.isImportDeclaration(s) || !t.isStringLiteral(s.moduleSpecifier) || s.importClause?.isTypeOnly) continue
    const file = foreignFile(f, s.moduleSpecifier.text)
    const c = s.importClause
    if (!file || !c) continue
    if (c.name) found.set(c.name.text, { file, name: "default" })
    const b = c.namedBindings
    if (b && t.isNamespaceImport(b)) found.set(b.name.text, { file, name: "*" })
    if (b && t.isNamedImports(b)) for (const e of b.elements) if (!e.isTypeOnly) found.set(e.name.text, { file, name: (e.propertyName ?? e.name).text })
  }
  return found
}

/** A declaration's thrown bound: undefined without @throws, "" for @throws {never}, else the written types. */
function throwsTag(t: typeof ts, decl: ts.Node): string | undefined {
  let tags: readonly ts.JSDocTag[] = []
  for (let n: ts.Node | undefined = decl; n && !tags.length; n = t.isVariableDeclaration(n) ? n.parent?.parent : undefined) tags = t.getJSDocTags(n)
  const throws = tags.filter(tag => tag.tagName.text === "throws")
  if (!throws.length) return undefined
  const bounds = throws.map(tag => /\{([^}]*)\}/.exec(tag.getText())?.[1].trim() ?? "unknown").filter(b => b !== "never")
  return bounds.join(" | ")
}

/** The named declaration a module exports, following `export { a as b }` within the file. */
function exported(t: typeof ts, file: ts.SourceFile, name: string): ts.Node | undefined {
  for (const s of file.statements) {
    if ((t.isFunctionDeclaration(s) || t.isClassDeclaration(s)) && s.name?.text === name) return s
    if (t.isVariableStatement(s)) for (const d of s.declarationList.declarations) if (t.isIdentifier(d.name) && d.name.text === name) return d
    if (name === "default" && t.isExportAssignment(s)) return s
    if (t.isExportDeclaration(s) && s.exportClause && t.isNamedExports(s.exportClause) && !s.moduleSpecifier) {
      const e = s.exportClause.elements.find(x => x.name.text === name)
      if (e && e.propertyName) return exported(t, file, e.propertyName.text)
    }
  }
  return undefined
}

/** A member `name` of an interface, type literal or class called `type` in file. */
function member(t: typeof ts, file: ts.SourceFile, type: string, name: string): ts.Node | undefined {
  for (const s of file.statements) {
    const members = t.isInterfaceDeclaration(s) || t.isClassDeclaration(s) ? s.name?.text === type ? s.members : undefined
      : t.isTypeAliasDeclaration(s) && s.name.text === type && t.isTypeLiteralNode(s.type) ? s.type.members : undefined
    const hit = members?.find(m => m.name && (t.isIdentifier(m.name) || t.isStringLiteral(m.name)) && m.name.text === name)
    if (hit) return hit
  }
  return undefined
}

/** The foreign declaration a call invokes, or undefined when the callee is not foreign. */
async function calleeDeclaration(f: File, callee: ts.Expression, imports: Map<string, Foreign>): Promise<ts.Node | undefined> {
  const t = f.t
  const path = pathOf(t, callee).split(".")
  const root = imports.get(path[0])
  if (root && path.length === 1 && root.name !== "*") return exported(t, root.file, root.name)
  if (root && path.length === 2 && root.name === "*") return exported(t, root.file, path[1])
  if (!t.isPropertyAccessExpression(callee)) return undefined
  const receiver = (await f.typeOf(callee.expression))?.replace(/<.*$/, "")
  if (!receiver || !/^[A-Za-z_$][\w$]*$/.test(receiver)) return undefined
  for (const { file } of new Set(imports.values())) {
    const hit = member(t, file, receiver, callee.name.text)
    if (hit) return hit
  }
  return undefined
}

function inModuleBlock(t: typeof ts, node: ts.Node): boolean {
  for (let n = node.parent; n; n = n.parent) if (t.isModuleBlock(n)) return true
  return false
}

/** Plain code that a caller may still catch: a try block, or a callback passed to a call (Effect.try's included). */
function guarded(t: typeof ts, node: ts.Node, fn: ts.Node | undefined): boolean {
  for (let n: ts.Node | undefined = node; n && n !== fn?.parent; n = n.parent) {
    const p: ts.Node | undefined = n.parent
    if (p && t.isTryStatement(p) && p.tryBlock === n) return true
  }
  let callback = fn
  while (callback?.parent && t.isParenthesizedExpression(callback.parent)) callback = callback.parent
  const p = callback?.parent
  return !!p && (t.isCallExpression(p) || t.isNewExpression(p)) && !!p.arguments?.includes(callback as ts.Expression) ||
    !!p && t.isPropertyAssignment(p) && t.isObjectLiteralExpression(p.parent) && !!p.parent.parent && t.isCallExpression(p.parent.parent)
}

const isAsync = (t: typeof ts, fn: ts.Node | undefined): boolean => !!fn && !!t.getCombinedModifierFlags(fn as ts.Declaration) && (t.getCombinedModifierFlags(fn as ts.Declaration) & t.ModifierFlags.Async) !== 0

export async function throws(f: File): Promise<void> {
  const t = f.t
  if (!/\.vibex?$/.test(f.ctx.fileName) && !/^\s*\/\/\s*@vibe\b/.test(f.ctx.originalText)) return
  const imports = foreignImports(f)
  const pending: Promise<void>[] = []
  const visit = (node: ts.Node): void => {
    if (t.isModuleDeclaration(node)) return
    const fn = nearestFunction(t, node)
    const plain = !inEffectCode(t, node) && !isAsync(t, fn) && !(fn && t.isFunctionLike(fn) && "asteriskToken" in fn && fn.asteriskToken)
    if (plain && guarded(t, node, fn)) { t.forEachChild(node, visit); return }
    if (t.isThrowStatement(node) && plain && !inModuleBlock(t, node)) f.report(node, 401, fn ? THROW_PLAIN : THROW_TOP)
    if (imports.size && (t.isCallExpression(node) || t.isNewExpression(node)) && !isHelper(t, node.expression, "$run") && (fn || !plain)) {
      const call = node
      pending.push((async () => {
        const decl = await calleeDeclaration(f, skipParens(t, call.expression), imports)
        if (!decl) return
        const bound = throwsTag(t, decl)
        if (bound === "") return
        if (/^Effect</.test(await f.typeOf(call) ?? "")) return
        const callee = skipParens(t, call.expression)
        f.report(callee, plain ? 401 : 403, format(plain ? CALL_PLAIN : CALL_EFFECT, f.text(callee), bound ?? "unknown"))
      })())
    }
    t.forEachChild(node, visit)
  }
  t.forEachChild(f.ast, visit)
  await Promise.all(pending)
}
