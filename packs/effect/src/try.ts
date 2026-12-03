// try runs an Effect (VIP-5), try.all and friends (VIP-18), and throw fails one (D46): try_operations.go,
// join.go tryValue, project.go throwStatement.
import type { ts } from "vibelang-lang-mapper"
import { CodeTryPlacement, type Env, type Projector } from "./projector.ts"
import { helperRef } from "./plan.ts"

const TryPlacementMessage = "A try must run in an Effect body; move it into an effect function or block."

/** tryOperandExpression: a call a written try runs where it stands: `(yield* $run($try(call)))`. */
export function triedOperand(p: Projector, node: ts.Node, e: Env): void {
  if (!e.effect) {
    if (e.trailingBlock) { p.visit(node, { ...e, rawTry: node }); return }
    let start = p.tokenStart(node)
    for (const k of p.keywords) {
      if (k.with === "   " && k.at < start && p.text.slice(k.at, start).trim() === "") start = k.at
    }
    p.diagnostics.push({ start, length: Math.max(0, node.end - start), code: CodeTryPlacement, message: TryPlacementMessage })
    return
  }
  const start = p.tokenStart(node)
  p.guardStatementStart(start)
  p.plan.mark("run", "open", start, start, "try")
  p.plan.insert(start, helperRef("$try") + "(")
  p.visit(node, { ...e, rawTry: node })
  p.plan.insert(node.end, ")")
  p.plan.mark("run", "close", node.end, node.end, "try")
}

/** tryValue: `try p` before anything but a call, which the parser writes as $try(p). */
export function tryValue(p: Projector, node: ts.PrefixUnaryExpression, e: Env): void {
  const operand = node.operand
  const start = p.tokenStart(node)
  if (!e.effect) {
    p.diagnostics.push({ start, length: Math.max(0, node.end - start), code: CodeTryPlacement, message: TryPlacementMessage })
    return
  }
  p.guardStatementStart(start)
  p.plan.mark("run", "open", start, start, "try")
  p.plan.replace(start, p.tokenStart(operand), helperRef("$try") + "(")
  p.visit(operand, e)
  p.plan.insert(node.end, ")")
  p.plan.mark("run", "close", node.end, node.end, "try")
}

/** tryOperation: try.all, try.race, try.any and try.allSettled over an operand. */
export function tryOperation(p: Projector, node: ts.PrefixUnaryExpression, helper: string, e: Env): void {
  const t = p.t
  if (!e.effect) {
    p.formChoice(node, "A try operation must run in an Effect body; move it into an effect function or block.")
    return
  }
  const start = p.tokenStart(node)
  p.guardStatementStart(start)
  const operand = node.operand
  if (helper === "$tryAllSettled") { trySettled(p, node, operand, start, e); return }
  p.plan.mark("run", "open", start, start, "")
  let target = helperRef(helper), close = ")"
  if (helper === "$tryAll") { target = p.names.prelude("Effect") + ".all"; close = ", { concurrency: \"unbounded\" })" }
  else if (helper === "$tryRace") target = p.names.prelude("Effect") + ".raceAllFirst"
  else if (helper === "$tryAny") target = p.names.prelude("Effect") + ".raceAll"
  p.plan.replace(start, p.tokenStart(operand), target + "(")
  p.visit(operand, e)
  p.plan.insert(node.end, close)
  p.plan.mark("run", "close", node.end, node.end, "")
  void t
}

function trySettled(p: Projector, node: ts.Node, operand: ts.Expression, start: number, e: Env): void {
  const t = p.t
  p.plan.mark("run", "open", start, start, "")
  const namespace = p.names.prelude("Effect")
  const mark = (kind: "settledCall" | "settledMap" | "settledElement", which: "open" | "close", pos: number, end: number, mode: string): void => {
    p.plan.mark(kind, which, pos, end, mode)
    p.plan.edits[p.plan.edits.length - 1].fields = [namespace]
  }
  let inner: ts.Expression = operand
  while (t.isParenthesizedExpression(inner)) inner = inner.expression
  const literal = t.isArrayLiteralExpression(inner) && !inner.elements.some(t.isSpreadElement)
  const mode = literal ? "literal" : ""
  mark("settledCall", "open", start, p.tokenStart(operand), mode)
  if (t.isArrayLiteralExpression(inner)) {
    for (const element of inner.elements) {
      let kind: "settledElement" | "settledMap" = "settledElement", arg = mode
      let value: ts.Expression = element
      if (t.isSpreadElement(element)) { kind = "settledMap"; arg = "spread"; value = element.expression }
      mark(kind, "open", p.tokenStart(value), p.tokenStart(value), arg)
      p.visit(value, e)
      mark(kind, "close", value.end, value.end, arg)
    }
  } else {
    mark("settledMap", "open", p.tokenStart(operand), p.tokenStart(operand), "")
    p.visit(operand, e)
    mark("settledMap", "close", operand.end, operand.end, "")
  }
  mark("settledCall", "close", node.end, node.end, mode)
  p.plan.mark("run", "close", node.end, node.end, "")
}

/** throwStatement: `throw x` in an Effect body is `return yield* $fail(x)` (or `as void` where A must stay void). */
export function throwStatement(p: Projector, node: ts.ThrowStatement, e: Env): void {
  const start = p.tokenStart(node)
  if (p.text.slice(start, start + 5) !== "throw") { p.unprojected(node); return }
  const expression = node.expression
  const arg = e.voidFail ? "void" : ""
  p.plan.mark("fail", "open", start, p.tokenStart(expression), arg)
  p.visit(expression, e)
  p.plan.mark("fail", "close", expression.end, expression.end, arg)
}

/** The walk's try forms: a node a written try runs, and the parser's $try and try operation calls. */
export function tryForms(p: Projector, node: ts.Node, e: Env): boolean {
  if (node !== e.rawTry && p.isTried(node)) { triedOperand(p, node, e); return true }
  const helper = p.tryValueHelper(node)
  if (helper && p.t.isPrefixUnaryExpression(node)) {
    if (helper === "$try") tryValue(p, node, e)
    else tryOperation(p, node, helper, e)
    return true
  }
  return false
}

/** The Effect-body throw form. */
export function throwForm(p: Projector, node: ts.Node, e: Env): boolean {
  if (p.t.isThrowStatement(node) && node.expression) { throwStatement(p, node, e); return true }
  return false
}
