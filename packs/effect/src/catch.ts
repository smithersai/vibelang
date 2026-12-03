// Catch expressions (catch_expressions.go, D236): `x catch h` runs x and, on failure, its handler. The source
// pass reads `catch` as `?0:  `, so the expression parses as a conditional whose condition is the left side and
// whose false branch is the handler (or a fallback value).
import type { ts } from "vibelang-lang-mapper"
import { effectLambda } from "./functions.ts"
import { helperRef } from "./plan.ts"
import { expressionEnv, type Env, type Projector } from "./projector.ts"
import { selfArg } from "./functions.ts"
import { inHatch } from "./hatch.ts"

/** One handler of a catch expression: a handler function or a fallback value, and the written operand's end. */
export interface CatchHandler {
  readonly handler?: ts.ArrowFunction | ts.FunctionExpression
  readonly fallback?: ts.Expression
  readonly end: number
}

/** A catch expression: its left side and its handlers, left to right (`a catch h1 catch h2`). */
export interface CatchParts {
  readonly node: ts.ConditionalExpression
  readonly left: ts.Expression
  readonly handlers: readonly CatchHandler[]
  /** `a catch (h) ? x : y`: the conditional the parse nested in the last handler, which applies to the catch. */
  readonly conditional?: ts.ConditionalExpression
}

export const isCatch = (p: Projector, node: ts.Node): node is ts.ConditionalExpression =>
  p.t.isConditionalExpression(node) && p.reading.catches.has(p.tokenStart(node.questionToken))

function handlerOf(p: Projector, written: ts.Expression): CatchHandler {
  const t = p.t
  let handler: ts.Expression = written
  while (t.isParenthesizedExpression(handler) && isHandlerShape(p, handler.expression)) handler = handler.expression
  if (t.isArrowFunction(handler) || t.isFunctionExpression(handler)) return { handler, end: written.end }
  return { fallback: written, end: written.end }
}

/** A conditional the source pass wrote for `catch`. The parse nests a chain to the right; catch binds to the left. */
export function catchParts(p: Projector, node: ts.Node): CatchParts | undefined {
  if (!isCatch(p, node)) return undefined
  const parent = node.parent
  if (parent && isCatch(p, parent) && parent.whenFalse === node && isHandlerShape(p, node.condition)) return undefined
  const handlers: CatchHandler[] = []
  let cur: ts.Expression = node.whenFalse
  while (isCatch(p, cur) && isHandlerShape(p, cur.condition)) { handlers.push(handlerOf(p, cur.condition)); cur = cur.whenFalse }
  // A closed handler (parenthesized, a function expression, a block-bodied arrow) takes no ? : of its own.
  if (p.t.isConditionalExpression(cur) && !isCatch(p, cur as ts.Node) && isClosedHandler(p, cur.condition)) {
    handlers.push(handlerOf(p, cur.condition))
    return { node, left: node.condition, handlers, conditional: cur }
  }
  handlers.push(handlerOf(p, cur))
  return { node, left: node.condition, handlers }
}

function isClosedHandler(p: Projector, node: ts.Expression): boolean {
  const t = p.t
  if (t.isParenthesizedExpression(node)) return isHandlerShape(p, node)
  return t.isFunctionExpression(node) || t.isArrowFunction(node) && t.isBlock(node.body)
}

function isHandlerShape(p: Projector, node: ts.Node): boolean {
  let inner = node
  while (p.t.isParenthesizedExpression(inner)) inner = inner.expression
  return p.t.isArrowFunction(inner) || p.t.isFunctionExpression(inner)
}

/** catchExpression: `$catch(left, handler)`, run where it stands in an Effect body; a chain nests to the left. */
export function catchExpression(p: Projector, parts: CatchParts, e: Env): void {
  const { node, left, handlers } = parts
  if (inHatch(p, node)) return
  const start = p.tokenStart(node)
  if (e.effect) p.guardStatementStart(start)
  for (let k = handlers.length - 1; k >= 0; k--) {
    if (e.effect) p.plan.mark("run", "open", start, start, "")
    p.plan.insert(start, helperRef("$catch") + "(")
  }
  p.visit(left, e)
  let previous = left.end
  for (const { handler, fallback, end } of handlers) {
    let closeAt = end
    if (fallback) {
      const fbStart = fallback.pos === fallback.end ? Math.max(p.tokenStart(fallback), p.tokenStart(node.questionToken) + 5) : p.tokenStart(fallback)
      if (fallback.pos === fallback.end) closeAt = fbStart
      p.plan.replace(previous, fbStart, ", () => ")
      catchProgram(p, fallback, fbStart)
    } else if (handler) {
      p.plan.replace(previous, p.tokenStart(handler), ", ")
      if (p.isWrittenEffect(handler)) effectLambda(p, handler)
      else plainCatchHandler(p, handler)
      if (handler.end < end) p.plan.replace(handler.end, end, "")
    }
    p.plan.insert(closeAt, ")")
    if (e.effect) p.plan.mark("run", "close", closeAt, closeAt, "")
    previous = closeAt
  }
  if (parts.conditional) { p.visit(parts.conditional.whenTrue, e); p.visit(parts.conditional.whenFalse, e) }
}

/** catchProgram: a fallback operand as a lazy program. */
function catchProgram(p: Projector, operand: ts.Expression, start = p.tokenStart(operand)): void {
  const end = operand.pos === operand.end ? start : operand.end
  const arg = "expr " + selfArg(p, operand)
  p.plan.mark("program", "open", start, start, arg)
  p.visit(operand, expressionEnv())
  p.plan.mark("program", "close", end, end, arg)
}

/** plainCatchHandler: the written function, its result lifted with Effect.succeed. */
function plainCatchHandler(p: Projector, handler: ts.ArrowFunction | ts.FunctionExpression): void {
  const t = p.t
  const errorName = p.names.fresh("$catchError")
  const values = handler.parameters.filter(parameter => !(t.isIdentifier(parameter.name) && parameter.name.text === "this")).length
  if (values === 0) {
    const handlerName = p.names.fresh("$catchHandler")
    const resultName = p.names.fresh("$catchResult")
    p.plan.insert(p.tokenStart(handler), "(" + errorName + " => " + p.names.prelude("Effect") + ".succeed((<" + resultName + ",>(" +
      handlerName + ": (error: typeof " + errorName + ") => " + resultName + ") => " + handlerName + "(" + errorName + "))(")
    p.visitChildren(handler, {})
    p.plan.insert(handler.end, ")))")
    return
  }
  p.plan.insert(p.tokenStart(handler), "(" + errorName + " => " + p.names.prelude("Effect") + ".succeed((")
  p.visitChildren(handler, {})
  p.plan.insert(handler.end, ")(" + errorName + ")))")
}

/** checkSourceCatchPlacement: a catch outside effect code is EK0504. */
export function checkCatchPlacement(p: Projector): void {
  const t = p.t
  const visit = (node: ts.Node): void => {
    if (isCatch(p, node) && !inHatch(p, node) && !inEffectCode(p, node)) {
      const at = p.tokenStart(node.questionToken)
      p.diagnostics.push({ start: at, length: 5, code: 504,
        message: "catch runs an Effect, so it belongs in effect code: an effect function, a producer or an effect block." })
    }
    t.forEachChild(node, visit)
  }
  t.forEachChild(p.file, visit)
}

/** sourceCatchEffectCode: whether the nearest function owning node's code is written effect. */
function inEffectCode(p: Projector, node: ts.Node): boolean {
  const t = p.t
  let child: ts.Node = node
  for (let parent = node.parent; parent; child = parent, parent = parent.parent) {
    if (t.isComputedPropertyName(child) && t.isFunctionLike(parent) && parent.parent && t.isObjectLiteralExpression(parent.parent)) continue
    if (t.isExpressionWithTypeArguments(parent) && parent.parent && t.isHeritageClause(parent.parent) && child !== parent.expression) return false
    if (t.isClassLike(parent) && t.isHeritageClause(child) && child.token === t.SyntaxKind.ExtendsKeyword) continue
    const boundary = t.isFunctionLike(parent) || t.isClassLike(parent) || t.isClassStaticBlockDeclaration(parent) || t.isEnumDeclaration(parent)
    if (!boundary) continue
    if (t.isFunctionLike(parent) && (parent as ts.FunctionLikeDeclaration).body === child) return p.isWrittenEffect(parent)
    return false
  }
  return false
}

/** The walk's catch form. */
export function catchForm(p: Projector, node: ts.Node, e: Env): boolean {
  const parts = catchParts(p, node)
  if (!parts) return false
  catchExpression(p, parts, e)
  return true
}
