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

/**
 * The prefix `try` words in [start, end) whose operand is a call, which the fork's projection blanks in a key it
 * copies (a try call's keyword; a try of a value stays as written).
 */
export function prefixTries(cx: LowerContext, start: number, end: number): Token[] {
  const t = cx.ts, K = t.SyntaxKind, tokens = cx.tokens, candidates: Token[] = []
  // A `try` a property name or a punctuator follows is a word, not the prefix (`{ try: f }`).
  const notOperand = new Set([K.ColonToken, K.CommaToken, K.CloseParenToken, K.CloseBracketToken, K.CloseBraceToken,
    K.SemicolonToken, K.EqualsToken, K.DotToken, K.QuestionToken, K.QuestionDotToken, K.OpenBraceToken])
  for (let i = Math.max(0, tokenAt(tokens, start)); i >= 0 && i < tokens.length && tokens[i].end <= end; i++) {
    const tok = tokens[i], next = tokens[i + 1], before = tokens[i - 1]
    if (tok.kind !== K.TryKeyword || !next || next.lineBreak || notOperand.has(next.kind)) continue
    if (before?.kind === K.DotToken || before?.kind === K.QuestionDotToken) continue
    candidates.push(tok)
  }
  if (!candidates.length) return []
  // The key without its try words, parsed at its own offsets: each operand is the call chain at the next token.
  let key = cx.source.slice(start, end)
  for (const k of candidates) key = key.slice(0, k.start - start) + " ".repeat(k.end - k.start) + key.slice(k.end - start)
  const head = "({ "
  const file = t.createSourceFile("/key.ts", " ".repeat(Math.max(0, start - head.length)) + head + key + ": 0 })", t.ScriptTarget.Latest, true)
  const CHAIN = new Set([K.CallExpression, K.PropertyAccessExpression, K.ElementAccessExpression, K.NonNullExpression, K.TaggedTemplateExpression])
  const operand = (at: number): ts.Node | undefined => {
    let found: ts.Node | undefined
    const visit = (n: ts.Node): void => {
      if (n.getStart(file) === at && t.isExpression(n)) found = n
      if (n.pos <= at && at < n.end) t.forEachChild(n, visit)
    }
    visit(file)
    while (found?.parent && found.parent.getStart(file) === at && CHAIN.has(found.parent.kind)) found = found.parent
    return found
  }
  return candidates.filter(k => {
    const next = tokens[tokenAt(tokens, k.end)]
    return operand(next.start)?.kind === K.CallExpression
  })
}
