// provide blocks (regions.go provideBlock, D130, D172): `provide Layers { statements }` in an Effect body is the
// region `Effect.provide(Layers)(program)`. The source pass reads `provide L {` as `if    (L){`, so the providers
// parse as the if's expression and the body as its block; `Key = value` provides one service ($provideService).
import type { ts } from "vibelang-lang-mapper"
import { helperRef, type Keyword } from "./plan.ts"
import type { Env, Projector } from "./projector.ts"
import { canCompleteNormally, dispatch, freshCompletion, generatorClose, generatorOpen, isTailRegion, newRegion, openRegion, regionEnv } from "./regions.ts"
import { skipTrivia, startsDeclaration, type SourceToken } from "./source.ts"
import { identifierValue } from "./words.ts"

/** provide statements: the word's position, and the parse-only stand-ins. */
export function provideWords(t: typeof ts, tokens: readonly SourceToken[], text: string): { marks: Set<number>; parseOnly: Keyword[]; expressions: [number, number][] } {
  const K = t.SyntaxKind
  const marks = new Set<number>()
  const parseOnly: Keyword[] = []
  const expressions: [number, number][] = []
  for (let i = 0; i + 1 < tokens.length; i++) {
    const token = tokens[i], next = tokens[i + 1]
    if (token.kind !== K.Identifier || identifierValue(token.text) !== "provide" || next.lineBreak) continue
    const statement = startsDeclaration(t, tokens, i)
    if (!statement && next.kind !== K.Identifier && next.kind !== K.LessThanToken) continue
    if ([K.DotToken, K.EqualsToken, K.ColonToken, K.SemicolonToken, K.OpenBraceToken].includes(next.kind)) continue
    if (!statement && next.kind === K.OpenParenToken) continue
    let j = i + 1
    for (; j < tokens.length; j++) {
      const k = tokens[j].kind
      if (k === K.OpenBraceToken) {
        const prev = tokens[j - 1].kind
        if ([K.EqualsToken, K.CommaToken, K.ColonToken, K.OpenParenToken, K.OpenBracketToken].includes(prev) && tokens[j].match > j) { j = tokens[j].match; continue }
        break
      }
      if ((k === K.OpenParenToken || k === K.OpenBracketToken) && tokens[j].match > j) { j = tokens[j].match; continue }
      if (k === K.SemicolonToken || k === K.CloseBraceToken || !statement && (k === K.CommaToken || k === K.EqualsGreaterThanToken || tokens[j].lineBreak)) { j = -1; break }
    }
    if (j < 0 || j >= tokens.length || tokens[j].match < 0) continue
    const brace = tokens[j].start
    if (!/[ \t]/.test(text[brace - 1] ?? "")) continue
    // An expression's providers end where its block starts: an operator before the brace starts an operand.
    if (!statement && (!/^[\w$)\]'"`]/.test(tokens[j - 1].text) || next.kind === K.LessThanToken && next.start === token.end)) continue
    // A provide expression (EK1017): the fork parser's form, which the mapper leaves as written (EK9001).
    if (!statement) { expressions.push([token.start, brace]); continue }
    marks.add(token.start)
    parseOnly.push({ at: token.start, with: "if" + " ".repeat(token.end - token.start - 3) + "(" }, { at: brace - 1, with: ")" })
  }
  return { marks, parseOnly, expressions }
}

/** A provide statement: the if the source pass read it as. */
export function isProvideBlock(p: Projector, node: ts.Node): node is ts.IfStatement {
  return p.t.isIfStatement(node) && p.reading.provides.has(p.tokenStart(node))
}

/** The providers: a written list's items (a written array stays one provider). */
function providerItems(p: Projector, providers: ts.Expression): { items: ts.Expression[]; array: boolean } {
  const t = p.t
  const items: ts.Expression[] = []
  const flatten = (e: ts.Expression): void => {
    if (t.isBinaryExpression(e) && e.operatorToken.kind === t.SyntaxKind.CommaToken) { flatten(e.left); flatten(e.right) }
    else items.push(e)
  }
  flatten(providers)
  return { items, array: items.length > 1 || items.some(i => isProvideService(p, i)) }
}

const isProvideService = (p: Projector, e: ts.Expression): e is ts.BinaryExpression =>
  p.t.isBinaryExpression(e) && e.operatorToken.kind === p.t.SyntaxKind.EqualsToken

export function provideBlock(p: Projector, node: ts.IfStatement, e: Env): void {
  const t = p.t
  const block = node.thenStatement
  const { items, array } = providerItems(p, node.expression)
  if (!items.length || !t.isBlock(block)) { p.unprojected(node); return }
  const first = items[0], last = items[items.length - 1]
  let brace = -1
  for (let i = skipTrivia(p.text, last.end); i < p.text.length; i = skipTrivia(p.text, i + 1)) {
    if (p.text[i] === "{") { brace = i; break }
    if (p.text[i] !== ")") break
  }
  const closing = node.end - 1
  if (brace < 0 || closing <= brace || p.text[closing] !== "}") { p.unprojected(node); return }
  const r = newRegion(isTailRegion(p, node, e), !!node.parent && t.isLabeledStatement(node.parent))
  const name = freshCompletion(p)
  const body = block.statements
  p.visitList(body, regionEnv(r, e))
  const normal = canCompleteNormally(p, body)
  if (normal && r.jumps.length && !r.tail) p.plan.markText("record", "whole", closing, closing, "; return " + helperRef("$end") + " ")
  let open = openRegion(r, name) + p.names.prelude("Effect") + ".provide("
  if (items.some(i => isProvideService(p, i))) open = openRegion(r, name) + helperRef("$provideEntries") + "("
  if (array) open += "["
  p.plan.markText("region", "open", p.tokenStart(node), p.tokenStart(first), open)
  for (const item of items) {
    if (!isProvideService(p, item)) { p.visit(item, e); continue }
    const key = item.left, value = item.right
    p.plan.insert(p.tokenStart(key), helperRef("$provideService") + "(")
    p.visit(key, {})
    p.plan.replace(key.end, p.tokenStart(value), ", " + JSON.stringify(p.text.slice(p.tokenStart(key), key.end)) + ", ")
    p.visit(value, e)
    p.plan.insert(value.end, ")")
  }
  p.plan.markText("region", "middle", last.end, brace, (array ? "])(" : ")(") + generatorOpen(p, block))
  p.plan.markText("region", "close", node.end, node.end, generatorClose(p, block) + ")")
  p.plan.markText("dispatch", "whole", node.end, node.end, dispatch(p, r, name, normal, e))
}
