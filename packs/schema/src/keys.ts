// Computed schema keys the mapper cannot carry (vibelangmapper.schemaKeyNeedsCompiler): a key is a runtime object
// key copied as written, so a key that is not native TypeScript, or that suspends or reads the receiver of an
// enclosing Effect body, is reported as EK9001 (the effect pack's unprojected form) instead of silently copied.
import type ts from "typescript"
import type { LowerContext, Token } from "vibelang-lang-mapper"

/** The index of the first token starting at or after `pos`, or -1. */
function tokenAt(tokens: readonly Token[], pos: number): number {
  let lo = 0, hi = tokens.length
  while (lo < hi) { const mid = (lo + hi) >> 1; if (tokens[mid].start < pos) lo = mid + 1; else hi = mid }
  return lo < tokens.length ? lo : -1
}

/** An `effect` function, method or arrow: its first token follows the word `effect` on the same line. */
function isEffect(cx: LowerContext, fn: ts.Node): boolean {
  const i = tokenAt(cx.tokens, fn.getStart(cx.ast))
  const before = cx.tokens[i - 1]
  return i > 0 && before.text === "effect" && before.kind === cx.ts.SyntaxKind.Identifier && !cx.tokens[i].lineBreak
}

/** usesThis: whether body refers to this, through arrows but not other functions or classes. */
function usesThis(t: typeof ts, body: ts.Node): boolean {
  const visit = (n: ts.Node): boolean => {
    if (n.kind === t.SyntaxKind.ThisKeyword) return true
    if (!t.isArrowFunction(n) && (t.isFunctionLike(n) || t.isClassLike(n))) return false
    return !!t.forEachChild(n, visit)
  }
  return !!t.forEachChild(body, visit)
}

/** schemaKeyEffectFrame: the Effect function whose suspension (or, when lexical, receiver) node uses. */
function effectFrame(cx: LowerContext, node: ts.Node, lexical: boolean): ts.SignatureDeclaration | undefined {
  const t = cx.ts
  let child = node
  for (let parent = node.parent; parent; child = parent, parent = parent.parent) {
    if (t.isFunctionLike(parent)) {
      // A class member's computed name is evaluated outside its method.
      if ((parent as { name?: ts.Node }).name === child) continue
      if (isEffect(cx, parent)) return parent
      if (!lexical || !t.isArrowFunction(parent)) return undefined
    }
    // Native field initializers and static blocks bind their own this.
    if (lexical && (t.isClassStaticBlockDeclaration(parent) || t.isPropertyDeclaration(parent) && child === parent.initializer)) return undefined
  }
  return undefined
}

/** Whether the computed key written over [start, end) needs the compiler (schemaKeyNeedsCompiler). */
export function keyNeedsCompiler(cx: LowerContext, start: number, end: number): boolean {
  const t = cx.ts, K = t.SyntaxKind
  const native = t.createSourceFile("/computed-schema-key.ts",
    "async function* __schemaKey() { const __field = { " + cx.source.slice(start, end) + ": 0 }; }", t.ScriptTarget.Latest, true)
  if ((native as unknown as { parseDiagnostics: readonly ts.Diagnostic[] }).parseDiagnostics.length) return true
  const check = (n: ts.Node): boolean => {
    switch (n.kind) {
      case K.YieldExpression: case K.AwaitExpression: return !!effectFrame(cx, n, false)
      case K.ThisKeyword: {
        const frame = effectFrame(cx, n, true), body = (frame as ts.FunctionLikeDeclaration | undefined)?.body
        return !!frame && (!body || !usesThis(t, body))
      }
      case K.SuperKeyword: return !!effectFrame(cx, n, true)
      case K.MetaProperty: return (n as ts.MetaProperty).keywordToken === K.NewKeyword && !!effectFrame(cx, n, true)
      case K.Identifier: {
        const p = n.parent as ts.Node & { name?: ts.Node }
        return (n as ts.Identifier).text === "arguments" && (p.name !== n || t.isShorthandPropertyAssignment(p)) && !!effectFrame(cx, n, true)
      }
    }
    return false
  }
  const visit = (n: ts.Node): boolean => {
    if (n.end <= start || n.pos >= end) return false
    if (n.getStart(cx.ast) >= start && n.end <= end && check(n)) return true
    return !!t.forEachChild(n, visit)
  }
  return !!t.forEachChild(cx.ast, visit)
}

/** The prefix `try` words in [start, end), which the fork's projection blanks in a key it copies. */
export function prefixTries(cx: LowerContext, start: number, end: number): Token[] {
  const K = cx.ts.SyntaxKind, tokens = cx.tokens, out: Token[] = []
  for (let i = Math.max(0, tokenAt(tokens, start)); i >= 0 && i < tokens.length && tokens[i].end <= end; i++) {
    const tok = tokens[i], next = tokens[i + 1], before = tokens[i - 1]
    if (tok.kind !== K.TryKeyword || !next || next.lineBreak || next.kind === K.OpenBraceToken) continue
    if (before?.kind === K.DotToken || before?.kind === K.QuestionDotToken) continue
    out.push(tok)
  }
  return out
}
