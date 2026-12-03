// The Effect-body cases of the walk (project.go visit, `if e.effect`): returns and jumps that leave regions,
// producer yields, for...of, jump targets, interruption blocks and the regions that own forks.
import type { ts } from "vibelang-lang-mapper"
import { forOfStatement, isJumpTarget, jumpStatement, jumpTarget, returnStatement, yieldExpression } from "./loops.ts"
import type { Env, Projector } from "./projector.ts"
import { isProvideBlock, provideBlock } from "./provide.ts"
import { holdsScope, isLoopStatementRegion, maskBlock, maskWord, ownsForks, scopeLoopStatement, scopeStatement } from "./regions.ts"

export function effectForms(p: Projector, node: ts.Node, e: Env): boolean {
  const t = p.t
  const frame = e.frame!
  if (t.isReturnStatement(node) && frame.region) { returnStatement(p, node, e); return true }
  if (t.isReturnStatement(node) && node.expression && p.isCompletionReturn(node)) {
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
  const word = maskWord(p, node)
  if (word && (!e.effect || e.producer)) {
    const at = p.reading.masks.get(p.tokenStart(node))!.at
    p.unprojectedAt(at, at + word.length)
    p.visitList((node as ts.Block).statements, e)
    return true
  }
  return false
}
