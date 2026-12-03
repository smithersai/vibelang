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

/** A try statement whose catch clause tests a type: the retired catch, EK9001. */
function isRetiredCatch(p: Projector, node: ts.Node): node is ts.TryStatement {
  const v = p.t.isTryStatement(node) ? node.catchClause?.variableDeclaration : undefined
  return !!v?.type
}

/** The walk's hatch forms. */
export function hatchForms(p: Projector, node: ts.Node, e: Env): boolean {
  if (isHatchCall(p, node)) { hatchCall(p, node, e); return true }
  if (isRetiredCatch(p, node)) {
    const clause = node.catchClause!
    p.diagnostics.push({ start: p.tokenStart(clause), length: 5, code: CodeUnprojectedForm,
      message: "A catch clause no longer tests a failure's type. Catch the failure without an annotation and match on it; to recover a whole Cause, match on exit(program)." })
    return true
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
  const visit = (n: ts.Node): void => {
    if (isHatchCall(p, n)) { n.arguments.slice(1).forEach(visit); return }
    if (t.isForOfStatement(n) && n.awaitModifier && !inAsync(n)) syntaxDiagnostic(p, n.awaitModifier, 1003, "for await is not part of VibeLang: a call already waits.")
    if (t.isVariableDeclarationList(n) && (n.flags & t.NodeFlags.BlockScoped) === t.NodeFlags.AwaitUsing && !inAsync(n)) {
      const start = p.tokenStart(n)
      p.diagnostics.push({ start, length: 5, code: 1003, message: "await using is not part of VibeLang: a call already waits." })
    }
    if (t.isTryStatement(n) && tryInEffectCode(p, n)) {
      const start = p.tokenStart(n)
      p.diagnostics.push({ start, length: n.end - start, code: 503, message: EffectTryMessage })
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

const RUNS_NOTHING = /^(run|is|make|unsafe|fn|gen$|tag$|Tag$|Service$)/

/** A named Effect operation: an Effect or Console member, or an unprefixed Effect function, of the prelude. */
function effectOperation(p: Projector, call: ts.CallExpression): boolean {
  const t = p.t
  const callee = call.expression
  const preludeModule = (id: ts.Identifier): boolean => {
    const d = binding(t, id, id.text)
    if (!d) return preludeNames.has(id.text)
    return t.isImportSpecifier(d) && (d.parent.parent.parent as ts.ImportDeclaration).moduleSpecifier.getText().slice(1, -1) === "effect"
  }
  if (t.isPropertyAccessExpression(callee) && t.isIdentifier(callee.expression) && ["Effect", "Console"].includes(callee.expression.text)) {
    return preludeModule(callee.expression) && !RUNS_NOTHING.test(callee.name.text)
  }
  return t.isIdentifier(callee) && D151.has(callee.text) && !binding(t, callee, callee.text)
}

const D151 = new Set("all die exit forEach interrupt yieldNow log logDebug logError logInfo logWarning race repeat retry sleep timeout withSpan".split(" "))

/** checkPlainContractEffects (D282): a plain contract never fails and needs nothing. */
export function checkPlainContract(p: Projector, fn: ts.SignatureDeclaration): void {
  const t = p.t
  const body = (fn as ts.FunctionLikeDeclaration).body
  if (!body) return
  const caught = new Set<ts.Node>()
  const invoked = (n: ts.Node): boolean => t.isArrowFunction(n) && p.doArrow(n)
  const throwCaught = (node: ts.Node): boolean => {
    for (let n = node.parent; n && n !== fn; n = n.parent) {
      if (caught.has(n)) return true
      if ((t.isFunctionLike(n) || t.isClassLike(n)) && !invoked(n)) return false
    }
    return false
  }
  const visit = (node: ts.Node): void => {
    if (invoked(node)) { t.forEachChild((node as ts.ArrowFunction).body, visit); return }
    if (t.isFunctionLike(node) || t.isClassLike(node)) return
    if (t.isTryStatement(node) && node.catchClause) caught.add(node.tryBlock)
    const throwExpression = t.isVoidExpression(node) && p.reading.throws.has(p.tokenStart(node))
    if ((t.isThrowStatement(node) || throwExpression) && !throwCaught(node)) {
      const start = p.tokenStart(node)
      p.diagnostics.push({ start, length: node.end - start, code: 9203,
        message: "A plain function can't throw: its return annotation makes it a plain function, which never fails. Make it an Effect function, A!E!; or fail with a defect instead, die(error), annotated A!!; or escape to TypeScript in a .ts file or a module block." })
      return
    }
    // An argument or a field's value is taken by name or held (D147, D265): constructing it runs nothing.
    if ((t.isCallExpression(node.parent) || t.isNewExpression(node.parent)) && node.parent.arguments?.includes(node as ts.Expression) ||
      t.isPropertyAssignment(node.parent) && node.parent.initializer === node) return
    if (t.isCallExpression(node) && effectOperation(p, node)) {
      const start = p.tokenStart(node)
      p.diagnostics.push({ start, length: node.end - start, code: 9203, message: "A function with a plain return contract cannot run an Effect. Write an Effect return contract instead." })
      return
    }
    t.forEachChild(node, visit)
  }
  visit(body)
}
