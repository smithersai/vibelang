// The Effect-body cases of the walk (project.go visit, `if e.effect`): returns and jumps that leave regions,
// producer yields, for...of, jump targets, interruption blocks and the regions that own forks.
import type { ts } from "vibelang-lang-mapper"
import { completionReturn, forOfStatement, isJumpTarget, jumpStatement, jumpTarget, returnStatement, yieldExpression } from "./loops.ts"
import { newEffectEnv, type Env, type Projector } from "./projector.ts"
import { isProvideBlock, provideBlock } from "./provide.ts"
import { holdsScope, isLoopStatementRegion, maskBlock, maskWord, ownsForks, scopeLoopStatement, scopeStatement } from "./regions.ts"

export function effectForms(p: Projector, node: ts.Node, e: Env): boolean {
  const t = p.t
  const frame = e.frame!
  if (t.isReturnStatement(node) && frame.region) { returnStatement(p, node, e); return true }
  // A do expression's completion inside an interruption block the walk lowers: the parser's return (isCompletionReturn).
  if (t.isExpressionStatement(node) && p.completions_.has(node)) {
    if (frame.region) { completionReturn(p, node.expression, e); return true }
    p.plan.insert(p.tokenStart(node.expression), "return ")
    p.visit(node.expression, e)
    return true
  }
  if (t.isBreakStatement(node) || t.isContinueStatement(node)) { jumpStatement(p, node, e); return true }
  if (t.isYieldExpression(node) && e.producer) { yieldExpression(p, node, e); return true }
  if (t.isForOfStatement(node)) { forOfStatement(p, node, e); return true }
  if (isJumpTarget(p, node)) { jumpTarget(p, node, e); return true }
  if (isProvideBlock(p, node) && !e.producer) { provideBlock(p, node, e); return true }
  const word = maskWord(p, node)
  if (word && !e.producer) { maskBlock(p, node as ts.Block, word, e); return true }
  if (!e.producer && node !== p.loopRegion && isLoopStatementRegion(p, node)) { scopeLoopStatement(p, node as ts.Statement, e); return true }
  if (t.isBlock(node) && !word && !e.producer && ownsForks(p, node) && holdsScope(p, node.statements)) { scopeStatement(p, node, e); return true }
  return false
}

/** Forms the projection leaves as written, with EK9001: VibeLang's await (`$await`), and an interruption block
 * outside an Effect body (its marker statement). */
export function retainedForms(p: Projector, node: ts.Node, e: Env): boolean {
  const t = p.t
  if (t.isAwaitExpression(node) && p.reading.awaits.has(p.tokenStart(node))) {
    const start = p.tokenStart(node)
    p.unprojectedAt(start, start + 5)
    p.visit(node.expression, e)
    return true
  }
  // `await (x)` and `await [x]` read as a call or an element access of the name await to stock TypeScript.
  if ((t.isCallExpression(node) && !node.typeArguments || t.isElementAccessExpression(node)) && t.isIdentifier(node.expression) &&
    node.expression.text === "await" && p.reading.awaits.has(p.tokenStart(node))) {
    const start = p.tokenStart(node)
    p.unprojectedAt(start, start + 5)
    if (t.isCallExpression(node)) for (const argument of node.arguments) p.visit(argument, e)
    else p.visit(node.argumentExpression, e)
    return true
  }
  const word = maskWord(p, node)
  if (word && (!e.effect || e.producer)) {
    const at = p.reading.masks.get(p.tokenStart(node))!.at
    p.unprojectedAt(at, at + word.length)
    p.visitList((node as ts.Block).statements, e)
    return true
  }
  return false
}

/** A throw expression (VIP-41), `(() => { throw x; })()`, run where it stands in effect code; a retired await
 * operation, `undefined` with EK1802. */
export function voidForms(p: Projector, node: ts.Node, e: Env): boolean {
  const t = p.t
  if (!t.isVoidExpression(node)) return false
  const start = p.tokenStart(node)
  if (p.reading.retiredAwaits.has(start)) {
    p.diagnostics.push({ start, length: Math.max(0, node.end - start), code: 1802,
      message: "await operations were removed by VIP-18: write try.all, try.race, try.any or try.allSettled over an array of Effects, or try all({ … }, { concurrency: \"unbounded\" }) for an object." })
    p.plan.replace(start, node.end, "undefined")
    return true
  }
  if (!p.reading.throws.has(start)) return false
  const operand = node.expression
  if (!e.effect) {
    p.plan.insert(start, "(() => { ")
    p.visit(operand, {})
    p.plan.insert(node.end, "; })()")
    return true
  }
  p.plan.markText("run", "open", start, start, "")
  p.plan.markText("program", "open", start, start, "")
  p.plan.insert(start, "{ ")
  p.plan.mark("fail", "open", start, p.tokenStart(operand), "")
  p.visit(operand, newEffectEnv())
  p.plan.mark("fail", "close", operand.end, operand.end, "")
  p.plan.insert(node.end, "; ")
  p.plan.insert(node.end, "}")
  p.plan.markText("program", "close", node.end, node.end, "")
  p.plan.markText("run", "close", node.end, node.end, "")
  return true
}
