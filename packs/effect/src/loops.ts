// Loops, jumps and producers in Effect bodies (producers.go, regions.go): for...of iterates `(yield* $each(xs))`,
// `for try` a Stream's elements; a return, break or continue that leaves a region returns a completion record;
// an effect function* is a producer, a Stream, whose yield emits.
import type { ts } from "vibelang-lang-mapper"
import { selfArg } from "./functions.ts"
import { helperRef } from "./plan.ts"
import { newEffectEnv, type Env, type Projector } from "./projector.ts"
import { addJump, lands, regionOf, type Jump } from "./regions.ts"

/** A statement break or continue can jump to: a loop, a switch, or a labeled statement. */
export function isJumpTarget(p: Projector, node: ts.Node): boolean {
  return p.t.isLabeledStatement(node) || p.t.isSwitchStatement(node) || p.t.isIterationStatement(node, false)
}

/** jumpTarget: walks node with it open as a jump target of e's frame. */
export function jumpTarget(p: Projector, node: ts.Node, e: Env): void {
  const t = p.t
  let target = { label: "", loop: t.isIterationStatement(node, false) }
  if (t.isLabeledStatement(node)) target = { label: node.label.text, loop: t.isIterationStatement(node.statement, true) }
  const f = e.frame!
  f.targets.push(target)
  p.visitChildren(node, e)
  f.targets.pop()
}

/** The error span of a node (scanner.GetErrorRangeForNode). */
export function errorSpan(p: Projector, node: ts.Node): [number, number] {
  const internal = p.t as unknown as { getErrorSpanForNode(file: ts.SourceFile, node: ts.Node): ts.TextSpan }
  const span = internal.getErrorSpanForNode(p.file, node)
  return [span.start, span.length]
}

export function syntaxDiagnostic(p: Projector, node: ts.Node, code: number, message: string): void {
  const [start, length] = errorSpan(p, node)
  p.diagnostics.push({ start, length, code, message })
}

/** The statement a break or continue targets (execJumpTarget). */
function jumpTargetOf(p: Projector, n: ts.BreakOrContinueStatement): ts.Node | undefined {
  const t = p.t
  const isConcurrent = (q: ts.Node): boolean => t.isForOfStatement(q) && p.reading.loops.get(p.tokenStart(q))?.kind === "concurrent"
  if (n.label) {
    for (let q = n.parent; q && !t.isFunctionLike(q) && !isConcurrent(q); q = q.parent) {
      if (t.isLabeledStatement(q) && q.label.text === n.label.text) return q.statement
    }
    return undefined
  }
  for (let q = n.parent; q && !t.isFunctionLike(q) && !isConcurrent(q); q = q.parent) {
    if (t.isIterationStatement(q, false) || t.isBreakStatement(n) && t.isSwitchStatement(q)) return q
  }
  return undefined
}

/** forOfStatement: `for try` through $eachStream, an ordinary for...of through $each. */
export function forOfStatement(p: Projector, node: ts.ForOfStatement, e: Env): void {
  const t = p.t
  if (node.awaitModifier) { jumpTarget(p, node, e); return }
  let kind = ""
  const loop = p.reading.loops.get(p.tokenStart(node))
  if (loop?.kind === "try") {
    kind = "stream"
    const check = (n: ts.Node): void => {
      if (t.isFunctionLike(n) || t.isClassLike(n) || t.isForOfStatement(n) && p.reading.loops.get(p.tokenStart(n))?.kind === "concurrent") return
      if ((t.isBreakStatement(n) || t.isContinueStatement(n)) && n.label) {
        let target = jumpTargetOf(p, n)
        while (target && t.isLabeledStatement(target)) target = target.statement
        if (target && target !== node && (target.pos < node.pos || target.end > node.end)) {
          syntaxDiagnostic(p, n, 2003, "A labeled jump cannot leave a for try body; move the decision after the loop.")
        }
      }
      if (t.isReturnStatement(n)) syntaxDiagnostic(p, n, 2002, "return cannot leave a for try body; use break to stop consuming the Stream, then return after the loop.")
      t.forEachChild(n, check)
    }
    check(node.statement)
    const init = node.initializer
    if (!t.isVariableDeclarationList(init) || !(init.flags & (t.NodeFlags.Let | t.NodeFlags.Const)) || init.flags & t.NodeFlags.Using) {
      syntaxDiagnostic(p, init, 2005, "for try declares its element with const or let; write for try (const v of s) { x = v } to assign an existing variable.")
    }
    p.plan.witness(p.tokenStart(node) + 3, " (", p.tokenStart(init))
  }
  const expression = node.expression
  e.frame!.targets.push({ label: "", loop: true })
  p.visit(node.initializer, e)
  const start = p.tokenStart(expression)
  p.plan.mark("each", "open", start, start, kind)
  p.visit(expression, e)
  p.plan.mark("each", "close", expression.end, expression.end, kind)
  p.visit(node.statement, e)
  e.frame!.targets.pop()
}

/** returnStatement: a return in a region's block returns `$box(x)` (the dispatch narrows it back). */
export function returnStatement(p: Projector, node: ts.ReturnStatement, e: Env): void {
  addJump(regionOf(e.frame)!, { kind: "return", label: "" })
  const start = p.tokenStart(node)
  const expression = node.expression
  if (!expression) {
    p.plan.mark("record", "open", start, start, "return")
    p.plan.mark("record", "close", node.end, node.end, "return")
    return
  }
  p.plan.mark("record", "open", start, p.tokenStart(expression), "return value")
  p.visit(expression, e)
  p.plan.mark("record", "close", expression.end, expression.end, "return value")
}

/** A do expression's completion value in a region's block: no return keyword to replace. */
export function completionReturn(p: Projector, expression: ts.Expression, e: Env): void {
  addJump(regionOf(e.frame)!, { kind: "return", label: "" })
  const from = p.tokenStart(expression)
  p.plan.mark("record", "open", from, from, "return value")
  p.visit(expression, e)
  p.plan.mark("record", "close", expression.end, expression.end, "return value")
}

/** jumpStatement: a break or continue that leaves the region of e's frame is `return $jump("break:label")`. */
export function jumpStatement(p: Projector, node: ts.BreakOrContinueStatement, e: Env): void {
  const frame = e.frame!
  const region = regionOf(frame)
  if (p.t.isContinueStatement(node) && p.concurrentContinues.has(node)) {
    if (region) {
      addJump(region, { kind: "return", label: "" })
      const start = p.tokenStart(node)
      p.plan.mark("record", "open", start, start, "return")
      p.plan.mark("record", "close", node.end, node.end, "return")
    }
    return
  }
  const j: Jump = { kind: p.t.isBreakStatement(node) ? "break" : "continue", label: node.label?.text ?? "" }
  if (lands(frame, j) || !region) return
  addJump(region, j)
  let text = "return " + helperRef("$jump") + "(" + JSON.stringify((j.kind === "break" ? "break:" : "continue:") + j.label) + ")"
  if (node.end > 0 && p.text[node.end - 1] === ";") text += ";"
  p.plan.markText("record", "whole", p.tokenStart(node), node.end, text)
}

/** A generator function declaration, expression or method written effect, with a body, not async (VIP-21). */
export function isProducer(p: Projector, node: ts.Node): node is ts.FunctionDeclaration | ts.FunctionExpression | ts.MethodDeclaration {
  const t = p.t
  if (!t.isFunctionDeclaration(node) && !t.isFunctionExpression(node) && !t.isMethodDeclaration(node)) return false
  if (!p.isWrittenEffect(node) || !node.body || !node.asteriskToken) return false
  return !t.getModifiers(node)?.some(m => m.kind === t.SyntaxKind.AsyncKeyword)
}

/** producerDeclaration: the function returns its Stream, `$produce(function* () { … })`. */
export function producerDeclaration(p: Projector, node: ts.FunctionDeclaration | ts.FunctionExpression | ts.MethodDeclaration): void {
  const body = node.body!
  const open = p.tokenStart(body)
  const closing = body.end - 1
  if (open >= p.text.length || p.text[open] !== "{" || closing <= open || p.text[closing] !== "}") return
  const asterisk = node.asteriskToken!
  p.plan.replace(p.tokenStart(asterisk), asterisk.end, "")
  p.t.forEachChild(node, child => { if (child !== body && child !== asterisk) p.visit(child, {}) })
  const e = { ...newEffectEnv(), producer: true }
  p.plan.mark("producer", "open", open + 1, open + 1, selfArg(p, body))
  p.visitList(body.statements, e)
  p.plan.mark("producer", "close", closing, closing, "")
}

/** yieldExpression: in a producer, yield x emits x and yield* s emits each element of s. */
export function yieldExpression(p: Projector, node: ts.YieldExpression, e: Env): void {
  const t = p.t
  const expression = node.expression
  if (node.asteriskToken) {
    if (!expression) return
    // A `yield* $run(...)` synthesized by an earlier stage (such as `syntax`'s pipe lowering) runs an Effect
    // inside the producer rather than delegating a Stream.
    if (t.isCallExpression(expression) && t.isIdentifier(expression.expression) && /^\$run(?:_\d+)?$/.test(expression.expression.text)) {
      p.visit(expression, e)
      return
    }
    const start = p.tokenStart(expression)
    p.plan.mark("emit", "open", start, start, "delegate")
    p.visit(expression, e)
    p.plan.mark("emit", "close", expression.end, expression.end, "delegate")
    return
  }
  if (!expression) { p.plan.mark("emit", "whole", node.end, node.end, "undefined"); return }
  const start = p.tokenStart(expression)
  p.plan.mark("emit", "open", start, start, "")
  p.visit(expression, e)
  p.plan.mark("emit", "close", expression.end, expression.end, "")
}
