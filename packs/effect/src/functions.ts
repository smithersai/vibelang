// Function bodies (project.go rule 3, lambdas.go): a function, method or lambda is an Effect function only when
// written effect (VIP-1), and `effect { … }` is a program (VIP-2). One with no modifier is plain.
import type { ts } from "vibelang-lang-mapper"
import { bangOf, contractOf, effectType, isEffectType } from "./types.ts"
import { skipTrivia } from "./source.ts"
import { isProducer, producerDeclaration } from "./loops.ts"
import { expressionEnv, newEffectEnv, type Env, type Projector } from "./projector.ts"

/** An arrow, a function expression or an object literal method with a body, neither async nor a generator. */
export function isLambda(p: Projector, node: ts.Node): node is ts.ArrowFunction | ts.FunctionExpression | ts.MethodDeclaration {
  const t = p.t
  if (t.isArrowFunction(node)) { /* every arrow is written */ }
  else if (t.isFunctionExpression(node)) { if (node.asteriskToken) return false }
  else if (t.isMethodDeclaration(node)) { if (!t.isObjectLiteralExpression(node.parent) || node.asteriskToken) return false }
  else return false
  return !!node.body && !hasAsync(p, node)
}

export function hasAsync(p: Projector, node: ts.Node): boolean {
  const t = p.t
  return !!(t.canHaveModifiers(node) && t.getModifiers(node)?.some(m => m.kind === t.SyntaxKind.AsyncKeyword))
}

/** A function declaration with a braced body, neither async nor a generator. */
export function isProjectedFunction(p: Projector, node: ts.Node): node is ts.FunctionDeclaration {
  return p.t.isFunctionDeclaration(node) && !!node.body && !node.asteriskToken && !hasAsync(p, node)
}

/** The parameter of a usesThis walk: whether body refers to this, through arrows but not other functions. */
export function usesThis(p: Projector, body: ts.Node): boolean {
  const t = p.t
  const visit = (node: ts.Node): boolean => {
    if (node.kind === t.SyntaxKind.ThisKeyword) return true
    if (!t.isArrowFunction(node) && (t.isFunctionLike(node) || t.isClassLike(node))) return false
    return !!t.forEachChild(node, visit)
  }
  return !!t.forEachChild(body, visit)
}

export const selfArg = (p: Projector, body: ts.Node): string => usesThis(p, body) ? "self" : ""

/** Whether body has a return statement with a value, outside nested functions and classes. */
export function returnsValue(p: Projector, body: ts.Node): boolean {
  const t = p.t
  const visit = (node: ts.Node): boolean => {
    if (t.isReturnStatement(node)) return !!node.expression
    if (t.isFunctionLike(node) || t.isClassLike(node)) return false
    return !!t.forEachChild(node, visit)
  }
  return !!t.forEachChild(body, visit)
}

/** The env of fn's Effect body; a void declaration's throws must not make A never. */
export function bodyEnv(p: Projector, fn: ts.SignatureDeclaration, body: ts.Node): Env {
  const e = newEffectEnv()
  if ((p.t.isFunctionDeclaration(fn) || p.t.isMethodDeclaration(fn)) && !fn.type && !returnsValue(p, body)) e.voidFail = true
  return e
}

/** The position of the : that introduces annotation, or -1. */
export function colonBefore(p: Projector, annotation: ts.Node): number {
  const start = p.tokenStart(annotation)
  for (let i = start - 1; i >= 0 && i >= annotation.pos - 1; i--) {
    if (p.text[i] === ":" && skipTrivia(p.text, i + 1) === start) return i
  }
  return -1
}


/** The children of fn other than skipped ones, visited in a plain env. */
function visitSignature(p: Projector, fn: ts.Node, skipped: readonly (ts.Node | undefined)[]): void {
  p.t.forEachChild(fn, child => { if (!skipped.includes(child)) p.visit(child, {}) })
}

/** functionLike: fn, a function declaration, a method or a lambda with a braced body. */
export function functionLike(p: Projector, fn: ts.SignatureDeclaration, body: ts.Block): void {
  const t = p.t
  const writtenEffect = p.isWrittenEffect(fn)
  const open = p.tokenStart(body)
  const closing = body.end - 1
  if (open >= p.text.length || p.text[open] !== "{" || closing <= open || p.text[closing] !== "}") return
  const returnType = fn.type
  let kind = contractOf(p, returnType)
  if (writtenEffect && kind === "plain") kind = "effect"
  if (!writtenEffect) {
    const plain = kind === "plain"
    kind = "plain"
    if (!plain) {
      visitSignature(p, fn, [body])
      p.visitList(body.statements, {})
      return
    }
  }
  visitSignature(p, fn, [body, returnType])
  switch (kind) {
    case "plain":
      p.checkPlainContract?.(fn)
      if (returnType) p.visit(returnType, {})
      p.visitList(body.statements, {})
      return
    case "infer": {
      const colon = colonBefore(p, returnType!)
      if (colon < 0) { p.unprojected(returnType!); return }
      let self = selfArg(p, body)
      if (t.isArrowFunction(fn)) self += " arrow"
      p.plan.mark("contract", "open", colon, p.tokenStart(returnType!), self)
      effectType(p, returnType!, true)
      p.plan.mark("contract", "middle", bangOf(p, returnType!)?.end ?? returnType!.end, open, self)
      p.visitList(body.statements, bodyEnv(p, fn, body))
      p.plan.mark("contract", "close", closing + 1, closing + 1, self)
      return
    }
  }
  if (returnType) p.visit(returnType, {})
  p.plan.mark("effectBody", "open", open + 1, open + 1, selfArg(p, body))
  p.visitList(body.statements, bodyEnv(p, fn, body))
  p.plan.mark("effectBody", "close", closing, closing, "")
}

/** lambda: a lambda in the form it is written in. */
export function lambda(p: Projector, fn: ts.ArrowFunction | ts.FunctionExpression | ts.MethodDeclaration): void {
  if (p.isWrittenEffect(fn)) {
    if (p.isEffectBlock(fn)) programLambda(p, fn as ts.ArrowFunction, false)
    else effectLambda(p, fn)
    return
  }
  if (contractOf(p, fn.type) === "plain") p.checkPlainContract?.(fn)
  p.visitChildren(fn, {})
}

/** effectLambda: a block body becomes its generator; an expression body is the value the generator returns. */
export function effectLambda(p: Projector, fn: ts.ArrowFunction | ts.FunctionExpression | ts.MethodDeclaration): void {
  const body = fn.body!
  if (p.t.isBlock(body)) { functionLike(p, fn, body); return }
  visitSignature(p, fn, [body])
  if (contractOf(p, fn.type) === "infer") p.unprojected(fn.type!)
  const arg = usesThis(p, body) ? "expr self" : "expr"
  const start = p.tokenStart(body)
  p.plan.mark("effectBody", "open", start, start, arg)
  p.visit(body, expressionEnv())
  p.plan.mark("effectBody", "close", body.end, body.end, arg)
}

/** programLambda: a lambda without parameters in the program form, an Effect value. */
export function programLambda(p: Projector, fn: ts.ArrowFunction, dual: boolean): void {
  const body = fn.body
  const start = p.tokenStart(fn)
  const bodyStart = p.tokenStart(body)
  let arg = p.t.isBlock(body) ? "" : "expr"
  if (usesThis(p, body)) arg += " self"
  if (dual) p.plan.mark("dual", "open", start, start, "")
  p.plan.mark("program", "open", start, bodyStart, arg)
  if (p.t.isBlock(body)) p.visitList(body.statements, newEffectEnv())
  else p.visit(body, expressionEnv())
  p.plan.mark("program", "close", fn.end, fn.end, arg)
  if (dual) p.plan.mark("dual", "close", fn.end, fn.end, "")
}

/** callArgument: follows literal containers, so a held program inside one is visited in place. */
export function callArgument(p: Projector, argument: ts.Node, e: Env): void {
  const t = p.t
  if (p.isTried(argument)) { p.visit(argument, e); return }
  if (t.isParenthesizedExpression(argument) || t.isAsExpression(argument) || t.isSatisfiesExpression(argument) || t.isNonNullExpression(argument)) {
    callArgument(p, argument.expression, e)
    if (!t.isParenthesizedExpression(argument) && !t.isNonNullExpression(argument)) p.visit(argument.type, {})
    return
  }
  if (t.isArrayLiteralExpression(argument)) { for (const element of argument.elements) callArgument(p, element, e); return }
  if (t.isObjectLiteralExpression(argument)) {
    p.rememberComputedNames(argument, e)
    for (const property of argument.properties) {
      if (t.isPropertyAssignment(property)) { p.visit(property.name, e); callArgument(p, property.initializer, e) }
      else p.visit(property, e)
    }
    return
  }
  p.visit(argument, e)
}

export function callArguments(p: Projector, call: ts.CallExpression | ts.NewExpression, e: Env): void {
  for (const argument of call.arguments ?? []) callArgument(p, argument, e)
}

/** moduleCall: a call is a value wherever it stands; only try runs it (VIP-5). */
export function moduleCall(p: Projector, call: ts.CallExpression, e: Env): void {
  p.visit(call.expression, e)
  p.visitList(call.typeArguments, e)
  callArguments(p, call, e)
}

/** A class method that is an Effect function: written effect, with a body, not a generator or async. */
export function isEffectMethod(p: Projector, method: ts.MethodDeclaration): boolean {
  return !!method.body && !method.asteriskToken && !hasAsync(p, method) && p.isWrittenEffect(method)
}

/** The walk's function forms, in the mapper's order (lambda, call, projected function, class methods). */
export function functionForms(p: Projector, node: ts.Node, e: Env): boolean {
  const t = p.t
  if (isLambda(p, node)) { lambda(p, node); return true }
  if (t.isCallExpression(node)) { moduleCall(p, node, e); return true }
  if (isProducer(p, node)) { producerDeclaration(p, node); return true }
  if (isProjectedFunction(p, node)) { functionLike(p, node, node.body!); return true }
  if (t.isMethodDeclaration(node) && t.isClassLike(node.parent) && node.body) {
    if (!p.isWrittenEffect(node) && contractOf(p, node.type) === "plain") { functionLike(p, node, node.body); return true }
    if (isEffectMethod(p, node)) { functionLike(p, node, node.body); return true }
  }
  return false
}

export { isEffectType }
