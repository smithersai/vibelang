// Catch expressions (catch_expressions.go, D236): `x catch h` runs x and, on failure, its handler. The source
// pass reads `catch` as `?0:  `, so the expression parses as a conditional whose condition is the left side and
// whose false branch is the handler (or a fallback value).
import type { ts } from "vibelang-lang-mapper"
import { effectLambda } from "./functions.ts"
import { helperRef } from "./plan.ts"
import { expressionEnv, type Env, type Projector } from "./projector.ts"
import { selfArg } from "./functions.ts"
import { inHatch } from "./hatch.ts"

/** The parts of a catch expression: its left side, and a handler function or a fallback value. */
export interface CatchParts {
  readonly node: ts.ConditionalExpression
  readonly left: ts.Expression
  readonly handler?: ts.ArrowFunction | ts.FunctionExpression
  readonly fallback?: ts.Expression
}

/** A conditional the source pass wrote for `catch`. */
export function catchParts(p: Projector, node: ts.Node): CatchParts | undefined {
  const t = p.t
  if (!t.isConditionalExpression(node) || !p.reading.catches.has(p.tokenStart(node.questionToken))) return undefined
  let handler: ts.Expression = node.whenFalse
  while (t.isParenthesizedExpression(handler) && isHandlerShape(p, handler.expression)) handler = handler.expression
  if (t.isArrowFunction(handler) || t.isFunctionExpression(handler)) return { node, left: node.condition, handler }
  return { node, left: node.condition, fallback: node.whenFalse }
}

function isHandlerShape(p: Projector, node: ts.Node): boolean {
  let inner = node
  while (p.t.isParenthesizedExpression(inner)) inner = inner.expression
  return p.t.isArrowFunction(inner) || p.t.isFunctionExpression(inner)
}

/** catchExpression: `$catch(left, handler)`, run where it stands in an Effect body. */
export function catchExpression(p: Projector, parts: CatchParts, e: Env): void {
  const { node, left, handler, fallback } = parts
  if (inHatch(p, node)) return
  const start = p.tokenStart(node)
  if (e.effect) {
    p.guardStatementStart(start)
    p.plan.mark("run", "open", start, start, "")
  }
  p.plan.insert(start, helperRef("$catch") + "(")
  p.visit(left, e)
  if (fallback) {
    p.plan.replace(left.end, p.tokenStart(fallback), ", () => ")
    catchProgram(p, fallback)
  } else if (handler) {
    p.plan.replace(left.end, p.tokenStart(handler), ", ")
    if (p.isWrittenEffect(handler)) effectLambda(p, handler)
    else plainCatchHandler(p, handler)
    if (handler.end < node.end) p.plan.replace(handler.end, node.end, "")
  }
  p.plan.insert(node.end, ")")
  if (e.effect) p.plan.mark("run", "close", node.end, node.end, "")
}

/** catchProgram: a fallback operand as a lazy program. */
function catchProgram(p: Projector, operand: ts.Expression): void {
  const start = p.tokenStart(operand)
  const arg = "expr " + selfArg(p, operand)
  p.plan.mark("program", "open", start, start, arg)
  p.visit(operand, expressionEnv())
  p.plan.mark("program", "close", operand.end, operand.end, arg)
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
    const parts = catchParts(p, node)
    if (parts && !inHatch(p, node) && !inEffectCode(p, node)) {
      const at = p.tokenStart(parts.node.questionToken)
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
