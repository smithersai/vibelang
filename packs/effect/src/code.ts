// What the effect pack's check passes share: the lowered file's shapes (an effect function is `function f() {
// return $gen(function* () { … }) }`, an effect block a bare `$gen(function* () { … })`, `try x` is
// `(yield* $run($try(x)))`), span mapping back to the source, and memoized type queries.
import type ts from "typescript"
import type { CheckContext, CheckFileDiagnostic, DiagnosticFix, Severity } from "vibelang-lang-mapper"

/** A lowering helper, possibly renamed by hygiene ($gen, $gen_1). */
export const isHelper = (t: typeof ts, node: ts.Node | undefined, name: string): boolean =>
  !!node && t.isIdentifier(node) && (node.text === name || node.text.startsWith(name + "_") && /^\d+$/.test(node.text.slice(name.length + 1)))

export class File {
  readonly ctx: CheckContext
  readonly t: typeof ts
  readonly ast: ts.SourceFile
  readonly diagnostics: CheckFileDiagnostic[] = []
  readonly replacements = new Map<number, CheckFileDiagnostic | null>()
  private readonly types = new Map<number, Promise<string | undefined>>()

  constructor(ctx: CheckContext) {
    this.ctx = ctx
    this.t = ctx.ts
    this.ast = ctx.virtual.ast
  }

  /** The source span of a virtual node, and whether it maps verbatim (fixes need that). */
  span(node: ts.Node): { start: number; end: number; exact: boolean } {
    const { start, end, fidelity } = this.ctx.virtual.toOriginal(node.getStart(this.ast), node.end)
    return { start, end, exact: fidelity === 0 }
  }

  /** The source text of a virtual node when it maps verbatim, else the virtual text. */
  text(node: ts.Node): string {
    const { start, end, exact } = this.span(node)
    return exact && end > start ? this.ctx.originalText.slice(start, end) : node.getText(this.ast)
  }

  report(node: ts.Node | { start: number; end: number }, code: number, messageText: string, extra: { category?: Severity; fixes?: DiagnosticFix[] } = {}): void {
    const { start, end } = "kind" in node ? this.span(node) : node
    if (this.diagnostics.some(d => d.code === code && d.start === start)) return
    this.diagnostics.push({ start, length: end - start, code, messageText, ...extra.category ? { category: extra.category } : {}, ...extra.fixes?.length ? { fixes: extra.fixes } : {} })
  }

  typeOf(node: ts.Node): Promise<string | undefined> {
    const offset = node.getStart(this.ast)
    let found = this.types.get(offset)
    if (!found) {
      found = this.ctx.queryType({ kind: "typeAtOffset", offset, originalOffset: false }).then(r => r.found ? r.typeString : undefined, () => undefined)
      this.types.set(offset, found)
    }
    return found
  }

  /**
   * The type of an expression as the host prints it: a name's type at the name, a member's at its property name, a
   * call's return type from its signature; undefined for any other expression (a query at its first token would
   * answer for that token, not the expression).
   */
  async expressionType(node: ts.Expression): Promise<string | undefined> {
    const t = this.t
    if (t.isIdentifier(node)) return this.typeOf(node)
    if (t.isPropertyAccessExpression(node)) return this.typeOf(node.name)
    if (t.isCallExpression(node)) {
      const callee = skipParens(t, node.expression)
      const at = t.isPropertyAccessExpression(callee) ? callee.name : t.isIdentifier(callee) ? callee : undefined
      if (!at) return undefined
      const r = await this.ctx.queryType({ kind: "callSignatureAtOffset", offset: at.getStart(this.ast), originalOffset: false }).catch(() => ({ found: false, returnTypeString: undefined }))
      return r.found ? r.returnTypeString : undefined
    }
    return undefined
  }

  /** The innermost virtual node that contains [start, end). */
  nodeAt(start: number, end = start): ts.Node | undefined {
    const t = this.t
    let found: ts.Node | undefined
    const visit = (n: ts.Node): void => {
      if (n.getStart(this.ast) <= start && end <= n.end) { found = n; t.forEachChild(n, visit) }
    }
    t.forEachChild(this.ast, visit)
    return found
  }
}

/** The generator of `$gen(function* () { … })`. */
export const isGenerator = (t: typeof ts, n: ts.Node): n is ts.FunctionExpression =>
  t.isFunctionExpression(n) && !!n.asteriskToken && !!n.parent && t.isCallExpression(n.parent) && isHelper(t, n.parent.expression, "$gen")

export const nearestFunction = (t: typeof ts, node: ts.Node): ts.SignatureDeclaration | undefined => {
  for (let n = node.parent; n; n = n.parent) if (t.isFunctionLike(n)) return n
  return undefined
}

/** An effect function's own generator: `return $gen(function* …)` as the whole body, or an arrow's `=> $gen(…)`. */
export function bodyGenerator(t: typeof ts, gen: ts.FunctionExpression): ts.SignatureDeclaration | undefined {
  const call = gen.parent
  const up = call.parent
  if (up && t.isReturnStatement(up) && t.isBlock(up.parent) && up.parent.statements.length === 1 && t.isFunctionLike(up.parent.parent)) return up.parent.parent
  if (up && t.isArrowFunction(up) && up.body === call) return up
  return undefined
}

/** Effect code: the nearest function is a `$gen` generator (an effect function's body, or an effect block). */
export const inEffectCode = (t: typeof ts, node: ts.Node): boolean => {
  const fn = nearestFunction(t, node)
  return !!fn && isGenerator(t, fn)
}

/** An effect function's parameter initializer (`effect function f(x = await g())`). */
export function inEffectParameter(t: typeof ts, node: ts.Node): boolean {
  for (let n: ts.Node | undefined = node.parent; n && !t.isSourceFile(n); n = n.parent) {
    if (t.isParameter(n)) {
      const fn = n.parent
      const body = t.isFunctionLike(fn) ? (fn as ts.FunctionLikeDeclaration).body : undefined
      const ret = body && t.isBlock(body) && body.statements.length === 1 && t.isReturnStatement(body.statements[0]) ? body.statements[0].expression : body
      return !!ret && t.isCallExpression(ret) && isHelper(t, ret.expression, "$gen")
    }
    if (t.isFunctionLike(n)) return false
  }
  return false
}

export const skipParens = (t: typeof ts, node: ts.Expression): ts.Expression => {
  while (t.isParenthesizedExpression(node)) node = node.expression
  return node
}

/** The dotted name of an entity expression (`Effect.sleep`), or "". */
export function pathOf(t: typeof ts, node: ts.Expression): string {
  node = skipParens(t, node)
  if (t.isIdentifier(node)) return node.text
  if (t.isPropertyAccessExpression(node)) { const left = pathOf(t, node.expression); return left && `${left}.${node.name.text}` }
  return ""
}

export const format = (text: string, ...args: string[]): string => text.replace(/\{(\d)\}/g, (_, i: string) => args[+i] ?? "")

/** Go's shortText: one line, at most 60 characters. */
export function short(text: string, fallback: string): string {
  const one = text.replace(/\s+/g, " ").trim()
  return !one ? fallback : one.length > 60 ? fallback : one
}
