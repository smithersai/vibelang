// Hatches (hatch_boundaries.go, D148, D232): `sync(…)` and `callback(…)` keep their first argument TypeScript,
// while their inputs run in the enclosing Effect body; and the syntax rules the projection checks on its own
// (syntax_diagnostics.go): for await and await using (EK1003), try statements in effect code (EK0503), and typed
// catch clauses (EK9001).
import type { ts } from "vibelang-lang-mapper"
import { helperRef } from "./plan.ts"
import { CodeUnprojectedForm, type Env, type Projector } from "./projector.ts"
import { binding } from "./resolver.ts"
import { syntaxDiagnostic } from "./loops.ts"
import { skipTrivia } from "./source.ts"
import { preludeNames } from "./names.ts"
import { checkPlainGeneratorThrows, hasJavaScriptIteratorReturn } from "./forms/plain.ts"

const HATCHES = new Set(["sync", "callback"])

export function isHatchCall(p: Projector, node: ts.Node): node is ts.CallExpression {
  const t = p.t
  return t.isCallExpression(node) && t.isIdentifier(node.expression) && HATCHES.has(node.expression.text) &&
    !binding(t, node.expression, node.expression.text)
}

/** inHatch: whether node is inside the first argument of a hatch (callback's own argument included). */
export function inHatch(p: Projector, node: ts.Node): boolean {
  const t = p.t
  let child: ts.Node | undefined
  for (let n: ts.Node = node; n.parent; child = n, n = n.parent) {
    if (p.isWrittenEffect(n) && (!child || !t.isComputedPropertyName(child) && !t.isDecorator(child))) return false
    const call = n.parent
    if (!t.isCallExpression(call) || call.expression === n || call.arguments[0] !== n) continue
    const callee = call.expression
    if (!t.isIdentifier(callee) || !HATCHES.has(callee.text)) continue
    if (n === node && callee.text !== "callback") continue
    if (binding(t, callee, callee.text)) continue
    return true
  }
  return false
}

export const isPlainHatchFunction = (p: Projector, node: ts.Node): boolean => p.t.isFunctionLike(node) && inHatch(p, node)

const SCALAR = (p: Projector, type: ts.TypeNode): boolean => {
  const K = p.t.SyntaxKind
  return [K.StringKeyword, K.NumberKeyword, K.BooleanKeyword, K.BigIntKeyword, K.LiteralType, K.ArrayType, K.TupleType].includes(type.kind)
}

const DATA_CALLS = new Set(["BigDecimal.fromNumberUnsafe", "Schema.toJsonSchemaDocument", "Schema.toCodecJson", "Arbitrary.schema"])
const MATH = new Set(["max", "min", "abs", "ceil", "floor", "round", "trunc", "sqrt", "pow", "random", "sign", "sin", "cos", "tan", "log", "exp"])

/** hatchValueInput: a non-callable input, proven from its written type or initializer. */
function valueInput(p: Projector, node: ts.Node | undefined, seen: Set<ts.Node>): boolean {
  const t = p.t, K = t.SyntaxKind
  if (!node || seen.has(node)) return false
  seen.add(node)
  while (t.isParenthesizedExpression(node)) node = node.expression
  switch (node.kind) {
    case K.StringLiteral: case K.NumericLiteral: case K.TrueKeyword: case K.FalseKeyword: case K.NullKeyword:
    case K.NoSubstitutionTemplateLiteral: case K.TemplateExpression: case K.ArrayLiteralExpression: case K.ObjectLiteralExpression:
      return true
  }
  if (t.isAsExpression(node) || t.isTypeAssertionExpression(node)) return SCALAR(p, node.type)
  if (t.isBinaryExpression(node)) {
    return [K.PlusToken, K.MinusToken, K.AsteriskToken, K.SlashToken, K.PercentToken, K.EqualsEqualsToken, K.EqualsEqualsEqualsToken,
      K.ExclamationEqualsToken, K.ExclamationEqualsEqualsToken, K.LessThanToken, K.GreaterThanToken, K.LessThanEqualsToken,
      K.GreaterThanEqualsToken].includes(node.operatorToken.kind)
  }
  if (t.isCallExpression(node)) {
    const callee = node.expression
    if (t.isIdentifier(callee) && ["String", "Number", "Boolean"].includes(callee.text) && !binding(t, callee, callee.text)) return true
    if (t.isPropertyAccessExpression(callee) && t.isIdentifier(callee.expression)) {
      const receiver = callee.expression, name = callee.name.text
      if (!binding(t, receiver, receiver.text)) {
        if (preludeNames.has(receiver.text) && DATA_CALLS.has(receiver.text + "." + name)) return true
        if (receiver.text === "Math" && MATH.has(name)) return true
        if (receiver.text === "Date" && name === "now") return true
        if (receiver.text === "crypto" && name === "randomUUID") return true
      }
    }
    return false
  }
  if (t.isIdentifier(node)) {
    const d = binding(t, node, node.text)
    if (d && (t.isParameter(d) || t.isVariableDeclaration(d))) {
      if (d.type && SCALAR(p, d.type)) return true
      return valueInput(p, d.initializer, seen)
    }
  }
  return false
}

/** hatchCall: the first argument stays TypeScript; a value is thunked; an async function goes through $promise. */
export function hatchCall(p: Projector, call: ts.CallExpression, e: Env): void {
  const t = p.t
  const start = p.tokenStart(call)
  const name = (call.expression as ts.Identifier).text
  const args = call.arguments
  if (args.length && name !== "callback") {
    let first: ts.Expression = args[0]
    while (t.isParenthesizedExpression(first)) first = first.expression
    const fn = t.isFunctionExpression(first) || t.isArrowFunction(first)
    if (!fn && !valueInput(p, first, new Set())) {
      const s = p.tokenStart(first)
      p.diagnostics.push({ start: s, length: first.end - s, code: CodeUnprojectedForm,
        message: "The mapper cannot decide whether this hatch argument is a function or a value. Write an annotated arrow that calls the function or returns the value." })
    }
    if (!fn) {
      p.plan.insert(p.tokenStart(args[0]), "() => (")
      p.plan.insert(args[0].end, ")")
    }
    if (fn && t.getModifiers(first as ts.ArrowFunction)?.some(m => m.kind === t.SyntaxKind.AsyncKeyword)) {
      p.plan.edits.push({ pos: start, end: call.expression.end, kind: "hatch", part: "whole", text: name, arg: "", pair: 0, fields: [], atom: false, moved: false, from: 0, to: 0 })
    }
  }
  if (args.length) p.visit(args[0], {})
  p.visitList(call.typeArguments, {})
  for (const arg of args.slice(1)) p.visit(arg, e)
  void helperRef
}

/** A try statement whose catch clause tests a type (or is followed by a second catch clause): the retired catch, EK9001. */
function retiredCatchAt(p: Projector, node: ts.TryStatement): number {
  const clause = node.catchClause
  if (!clause) return -1
  if (clause.variableDeclaration?.type) return p.tokenStart(clause)
  const after = skipTrivia(p.text, node.end)
  if (p.text.startsWith("catch", after) && !/[\w$]/.test(p.text[after + 5] ?? "")) return p.tokenStart(clause)
  return -1
}

/** End of a try statement including any chained retired catch clauses that follow it. */
function tryStatementEnd(p: Projector, node: ts.TryStatement): number {
  let end = node.end
  for (;;) {
    const after = skipTrivia(p.text, end)
    if (!p.text.startsWith("catch", after) || /[\w$]/.test(p.text[after + 5] ?? "")) return end
    let i = skipTrivia(p.text, after + 5)
    if (p.text[i] === "(") {
      let d = 0
      while (i < p.text.length) { if (p.text[i] === "(") d++; else if (p.text[i] === ")" && --d === 0) { i++; break }; i++ }
      i = skipTrivia(p.text, i)
    }
    if (p.text[i] !== "{") return end
    let d = 0
    while (i < p.text.length) { if (p.text[i] === "{") d++; else if (p.text[i] === "}" && --d === 0) { i++; break }; i++ }
    end = i
  }
}

/** The walk's hatch forms. */
export function hatchForms(p: Projector, node: ts.Node, e: Env): boolean {
  if (isHatchCall(p, node)) { hatchCall(p, node, e); return true }
  if (p.t.isTryStatement(node)) {
    if (node.tryBlock.pos === node.tryBlock.end) return true
    const at = retiredCatchAt(p, node)
    if (at >= 0) {
      p.diagnostics.push({ start: at, length: 5, code: CodeUnprojectedForm,
        message: "A catch clause no longer tests a failure's type. Catch the failure without an annotation and match on it; to recover a whole Cause, match on exit(program)." })
      return true
    }
  }
  if (isPlainHatchFunction(p, node)) { p.visitChildren(node, {}); return true }
  return false
}

const EffectTryMessage = "A try statement cannot handle a failure in effect code: a failed try never resumes the body, so its catch and finally blocks would not run. Handle failures with catch or match, and clean up with ensuring or onExit, as in try ensuring(write(x), close())."

/** checkSyntaxDiagnostics: EK1003 and EK0503, after the walk. */
export function checkSyntax(p: Projector): void {
  const t = p.t
  const inAsync = (n: ts.Node): boolean => {
    for (let q = n.parent; q; q = q.parent) {
      if (t.isFunctionLike(q)) return !!t.getModifiers(q as ts.FunctionLikeDeclaration)?.some(m => m.kind === t.SyntaxKind.AsyncKeyword)
    }
    return false
  }
  const isJavaScriptGenerator = (n: ts.Node): n is ts.FunctionLikeDeclaration =>
    (t.isFunctionDeclaration(n) || t.isFunctionExpression(n) || t.isMethodDeclaration(n)) && !!n.asteriskToken && hasJavaScriptIteratorReturn(t, n)
  const visit = (n: ts.Node): void => {
    if (isHatchCall(p, n)) { n.arguments.slice(1).forEach(visit); return }
    // D271 keeps a JavaScript generator's syntax JavaScript; nested functions keep their own rules.
    const fn = t.findAncestor(n.parent, t.isFunctionLike)
    if (fn && isJavaScriptGenerator(fn) && !t.isFunctionLike(n) && !t.isClassLike(n) && !t.isClassStaticBlockDeclaration(n)) {
      t.forEachChild(n, visit)
      return
    }
    if (isJavaScriptGenerator(n)) checkPlainGeneratorThrows(p, n) // D296
    if (t.isForOfStatement(n) && n.awaitModifier && !inAsync(n)) syntaxDiagnostic(p, n.awaitModifier, 1003, "for await is not part of VibeLang: a call already waits.")
    // A for concurrent head is the fork's reparsed declaration, which holds no await using.
    const concurrentHead = t.isForOfStatement(n.parent) && n.parent.initializer === n && p.reading.loops.get(p.tokenStart(n.parent))?.kind === "concurrent"
    if (t.isVariableDeclarationList(n) && (n.flags & t.NodeFlags.BlockScoped) === t.NodeFlags.AwaitUsing && !inAsync(n) && !concurrentHead) {
      const start = p.tokenStart(n)
      p.diagnostics.push({ start, length: 5, code: 1003, message: "await using is not part of VibeLang: a call already waits." })
    }
    if (t.isTryStatement(n) && tryInEffectCode(p, n)) {
      const start = p.tokenStart(n)
      const end = retiredCatchAt(p, n) >= 0 ? tryStatementEnd(p, n) : n.end
      p.diagnostics.push({ start, length: end - start, code: 503, message: EffectTryMessage })
    }
    t.forEachChild(n, visit)
  }
  t.forEachChild(p.file, visit)
}

function tryInEffectCode(p: Projector, n: ts.TryStatement): boolean {
  const t = p.t
  const start = p.tokenStart(n)
  if (!p.text.startsWith("try", start) || skipTrivia(p.text, start + 3) !== p.tokenStart(n.tryBlock)) return false
  for (let owner = n.parent; owner; owner = owner.parent) {
    if (t.isClassLike(owner) || t.isClassStaticBlockDeclaration(owner)) return false
    if (!t.isFunctionLike(owner)) continue
    if (p.doArrow(owner)) continue
    if (isPlainHatchFunction(p, owner)) return false
    return p.isWrittenEffect(owner)
  }
  return false
}

/** checkPlainContractEffects (D282) and checkPlainGeneratorThrows (D296), with the forms resolver (forms/plain.ts). */
export { checkPlainContract, checkPlainGeneratorThrows } from "./forms/plain.ts"
