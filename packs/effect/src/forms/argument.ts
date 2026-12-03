// By-name arguments and held programs (vibelangmapper forms_resolve.go Argument, annotatedMember, serviceMember;
// program_values.go holdsProgram; factory.go factoryEffectType): whether an expression stands where a program is
// taken (D147, D265, D269), so building it runs nothing where it stands.
import type { ts } from "vibelang-lang-mapper"
import { inHatch } from "../hatch.ts"
import { candidates, dropSelf, isBoundary, nameChain, propertyName, skipParens, unwrapType, type Callee, type Resolver } from "./resolve.ts"
import { classMember, isServiceClass, serviceShape, shapeMember } from "./services.ts"
import { classAtPath, ClassEffectFn, ClassPlainFn, ClassProgram, paramOf, type Class, type PathStep } from "./table.ts"

const PROVIDER_CALLEES: ReadonlyMap<string, number> = new Map([
  ["effect/Layer#succeed", 0], ["effect/Layer#sync", 0], ["effect/Layer#effect", 0], ["effect/Context#make", 0],
  ["effect/Context#add", 1], ["effect/Effect#provideService", 1], ["effect/Effect#provideServiceEffect", 1],
  ["effect/Stream#provideService", 1], ["vibelang-runtime#$provideService", 0],
])

/** formsOwnerCall: the call whose arguments hold node, the argument's index, and the steps down to node. */
export function ownerCall(t: typeof ts, node: ts.Node): { call: ts.CallExpression; arg: number; steps: PathStep[] } | undefined {
  const steps: PathStep[] = []
  for (let parent = node.parent; parent; node = parent, parent = parent.parent) {
    if (t.isParenthesizedExpression(parent) || t.isAsExpression(parent) || t.isSatisfiesExpression(parent) || t.isNonNullExpression(parent)) continue
    if (t.isObjectLiteralExpression(parent)) {
      if (t.isMethodDeclaration(node)) {
        const name = propertyName(t, node)
        if (name === undefined) return undefined
        steps.push({ element: false, property: name })
      }
      continue
    }
    if (t.isArrayLiteralExpression(parent)) { steps.push({ element: true, property: "" }); continue }
    if (t.isShorthandPropertyAssignment(parent)) {
      if (parent.name !== node) return undefined
      steps.push({ element: false, property: parent.name.text })
      continue
    }
    if (t.isPropertyAssignment(parent)) {
      const name = propertyName(t, parent)
      if (parent.initializer !== node || name === undefined) return undefined
      steps.push({ element: false, property: name })
      continue
    }
    if (t.isCallExpression(parent)) {
      const arg = parent.arguments.indexOf(node as ts.Expression)
      if (arg >= 0) return { call: parent, arg, steps: steps.reverse() }
    }
    return undefined
  }
  return undefined
}

/** formsHoldsCall: expr calls something outside the functions nested in it. */
export function holdsCall(t: typeof ts, expr: ts.Node): boolean {
  if (t.isCallExpression(expr) || t.isTaggedTemplateExpression(expr)) return true
  if (isBoundary(t, expr)) return false
  const visit = (n: ts.Node): boolean => {
    if (isBoundary(t, n)) return false
    if (t.isCallExpression(n) || t.isTaggedTemplateExpression(n)) return true
    return !!t.forEachChild(n, visit)
  }
  return !!t.forEachChild(expr, visit)
}

/** classAt: the class at argument arg and steps of call. */
function classAt(r: Resolver, call: ts.CallExpression, callee: Callee, arg: number, steps: readonly PathStep[]): Class {
  const t = r.t
  const sigs = r.signaturesOf(callee)
  if (!sigs.length) {
    const e = skipParens(t, call.expression)
    if ((callee.kind === "none" || callee.kind === "table") && t.isPropertyAccessExpression(e) && t.isIdentifier(e.name)) {
      const path = callee.canonical.slice(callee.canonical.indexOf("#") + 1)
      if (callee.kind !== "table" || path.includes(".")) return methodClassAt(r, e.name.text, call, arg, steps)
    }
    return 0
  }
  const { chosen, fit, ambiguous } = r.shapeFit(candidates(sigs, call.arguments.length), call.arguments)
  if (fit === "none" || fit === "loose" && ambiguous(arg, steps)) return 0
  return classAtPath(paramOf(chosen!, arg), steps)
}

/** methodClassAt: the forms every receiver scope names with a method of that name accepts there. */
function methodClassAt(r: Resolver, name: string, call: ts.CallExpression, arg: number, steps: readonly PathStep[]): Class {
  const { receivers, module } = r.receiversOf(call, name)
  if (module === "") return 0
  let cls = ClassProgram | ClassEffectFn | ClassPlainFn, seen = 0
  for (const m of receivers) {
    const { chosen, fit } = r.shapeFit(candidates(m.self ? dropSelf(m.sigs) : m.sigs, call.arguments.length), call.arguments)
    if (fit !== "ok") continue
    const c = classAtPath(paramOf(chosen!, arg), steps)
    if (c === 0) continue
    seen++
    cls &= c
  }
  return seen === 0 ? 0 : cls
}

/** Argument: whether expr, an argument expression that is not a lambda, is passed by name, and its class. */
export function argument(r: Resolver, expr: ts.Node): { cls: Class; byName: boolean } {
  const t = r.t
  if (inHatchExpression(r, expr)) return { cls: 0, byName: false }
  let cls = 0
  const owner = ownerCall(t, expr)
  if (owner) cls = classAt(r, owner.call, r.callee(owner.call), owner.arg, owner.steps)
  if (cls === 0) cls = annotatedMember(r, expr) ?? serviceMember(r, expr) ?? 0
  return { cls, byName: (cls & ClassProgram) !== 0 && holdsCall(t, expr) }
}

/** Resolver.inHatch: node inside a hatch's first argument (the argument itself only for callback). */
const inHatchExpression = (r: Resolver, node: ts.Node): boolean => inHatch(r.p, node)

/** annotatedMember: a member of an object literal whose type is written. */
export function annotatedMember(r: Resolver, fn: ts.Node): Class | undefined {
  const t = r.t
  let member: ts.Node = fn, obj = fn.parent
  if (obj && (t.isPropertyAssignment(obj) && obj.initializer === fn || t.isShorthandPropertyAssignment(obj) && obj.name === fn)) { member = obj; obj = obj.parent }
  if (!obj || !t.isObjectLiteralExpression(obj)) return undefined
  const name = propertyName(t, member)
  if (name === undefined) return undefined
  let written = writtenTypeOf(r, obj)
  if (!written) return undefined
  const contract = unwrapType(t, written)
  if (contract && r.isContract(contract)) written = bangResult(r, contract)
  const type = unwrapType(t, written)
  if (!type) return undefined
  let m: ts.Node | undefined
  if (t.isTypeReferenceNode(type) && t.isIdentifier(type.typeName)) {
    const d = r.binding(type.typeName, type.typeName.text)
    if (d && isServiceClass(r, d)) m = classMember(r, d, name)
  }
  if (t.isTypeReferenceNode(type) && t.isQualifiedName(type.typeName)) {
    const q = type.typeName
    if (t.isIdentifier(q.left) && q.right.text === "Shape") {
      const d = r.binding(q.left, q.left.text)
      if (d && isServiceClass(r, d)) m = classMember(r, d, name)
    }
  }
  if (!m) {
    const lit = r.typeLiteral(type, 0)
    if (lit) m = shapeMember(r, lit, name)
  }
  return m ? memberDeclClass(r, m, false) : undefined
}

/** The success type A of a contract A!E!R. */
function bangResult(r: Resolver, node: ts.TypeNode): ts.TypeNode {
  const start = r.p.tokenStart(node)
  return r.p.bangTypes.get(start)?.result ?? node
}

/** The class of a member declaration: a method's by its result, a property's by its function type or type. */
function memberDeclClass(r: Resolver, m: ts.Node, service: boolean): Class | undefined {
  const t = r.t
  if (t.isMethodDeclaration(m) || t.isMethodSignature(m)) {
    if (!m.type && !service) return undefined
    return r.memberClass(m.type)
  }
  if (t.isPropertyDeclaration(m) || t.isPropertySignature(m)) {
    const mt = unwrapType(t, m.type)
    if (mt && t.isFunctionTypeNode(mt)) return r.memberClass(mt.type)
    return r.classOfType(m.type, 0)
  }
  return undefined
}

/** writtenTypeOf: the annotation of the variable expr initializes, or the return type of its function. */
export function writtenTypeOf(r: Resolver, expr: ts.Node): ts.TypeNode | undefined {
  const t = r.t
  let up = expr.parent
  while (up && (t.isParenthesizedExpression(up) || t.isSatisfiesExpression(up))) {
    if (t.isSatisfiesExpression(up)) return up.type
    expr = up
    up = up.parent
  }
  if (up && t.isCallExpression(up) && identityArgument(r, up, expr)) return writtenTypeOf(r, up)
  if (!up) return undefined
  if (t.isVariableDeclaration(up) && up.type) return up.type
  if (t.isReturnStatement(up)) {
    for (let fn: ts.Node | undefined = up.parent; fn; fn = fn.parent) {
      if (isBoundary(t, fn)) return t.isFunctionLike(fn) ? fn.type : undefined
    }
    return undefined
  }
  if (t.isArrowFunction(up) && skipParens(t, up.body) === skipParens(t, expr)) return up.type
  return undefined
}

/** identityArgument: a generic parameter that carries the expected result unchanged, or Object.freeze's. */
function identityArgument(r: Resolver, call: ts.CallExpression, argument: ts.Node): boolean {
  const t = r.t
  const callee = skipParens(t, call.expression)
  if (t.isPropertyAccessExpression(callee) && t.isIdentifier(callee.expression) && callee.expression.text === "Object" &&
    callee.name.text === "freeze" && !r.binding(callee.expression, "Object")) return call.arguments.length === 1 && call.arguments[0] === argument
  if (!t.isIdentifier(callee)) return false
  let fn = r.binding(callee, callee.text)
  if (fn && t.isVariableDeclaration(fn) && fn.initializer) fn = skipParens(t, fn.initializer)
  if (!fn || !t.isFunctionLike(fn) || !fn.typeParameters?.length) return false
  let result = unwrapType(t, fn.type)
  if (!result || !t.isTypeReferenceNode(result)) return false
  if (t.isIdentifier(result.typeName) && result.typeName.text === "Readonly" && !r.binding(result.typeName, "Readonly") && result.typeArguments?.length === 1) {
    result = unwrapType(t, result.typeArguments[0])
  }
  if (!result || !t.isTypeReferenceNode(result) || !t.isIdentifier(result.typeName)) return false
  const name = result.typeName.text
  if (!fn.typeParameters.some(p => p.name.text === name)) return false
  const i = call.arguments.indexOf(argument as ts.Expression)
  if (i < 0 || i >= fn.parameters.length) return false
  const parameter = unwrapType(t, fn.parameters[i].type)
  return !!parameter && t.isTypeReferenceNode(parameter) && t.isIdentifier(parameter.typeName) && parameter.typeName.text === name
}

/** serviceMember: a member of an object literal a provider call takes, or a provider's program returns. */
export function serviceMember(r: Resolver, fn: ts.Node): Class | undefined {
  const t = r.t
  let member: ts.Node = fn, obj = fn.parent
  if (obj && (t.isPropertyAssignment(obj) && obj.initializer === fn || t.isShorthandPropertyAssignment(obj) && obj.name === fn)) { member = obj; obj = obj.parent }
  while (obj && t.isParenthesizedExpression(obj)) obj = obj.parent
  if (!obj || !t.isObjectLiteralExpression(obj)) return undefined
  const name = propertyName(t, member)
  if (name === undefined) return undefined
  const key = providedKey(r, obj)
  if (!key) return undefined
  const named = nameChain(t, key)
  if (named && !named.chain.length) {
    const d = r.binding(named.root, named.root.text)
    if (d && isServiceClass(r, d)) {
      const m = classMember(r, d, name)
      if (m) {
        const c = memberDeclClass(r, m, true)
        if (c !== undefined) return c
      }
    }
    if (d && t.isClassDeclaration(d)) {
      const shape = r.typeLiteral(serviceShape(r, d), 0)
      const m = shape && shapeMember(r, shape, name)
      if (m && (t.isMethodSignature(m) || t.isPropertySignature(m))) return memberDeclClass(r, m, true)
    }
  }
  if (named) {
    const d = r.binding(named.root, named.root.text)
    if (d && (t.isImportSpecifier(d) || t.isNamespaceImport(d) || t.isImportClause(d))) {
      let n: ts.Node | undefined = d
      while (n && !t.isImportDeclaration(n)) n = n.parent
      const spec = n && t.isStringLiteral(n.moduleSpecifier) ? n.moduleSpecifier.text : ""
      if (spec.startsWith(".") && spec.endsWith(".vibe")) return ClassEffectFn
    }
  }
  return undefined
}

/** providedKey: the expression naming the service obj implements, or undefined. */
function providedKey(r: Resolver, obj: ts.Node): ts.Node | undefined {
  const t = r.t
  let up = obj.parent
  while (up && t.isParenthesizedExpression(up)) up = up.parent
  if (!up) return undefined
  if (t.isCallExpression(up)) return providerKeyArgument(r, up, obj)
  if (t.isReturnStatement(up) || isBoundary(t, up) && (up as ts.FunctionLikeDeclaration).body === obj) {
    let fn: ts.Node | undefined = up
    while (fn && !isBoundary(t, fn)) fn = fn.parent
    if (!fn || !(t.isArrowFunction(fn) || t.isFunctionExpression(fn))) return undefined
    const owner = ownerCall(t, fn)
    if (owner && !owner.steps.length) return providerKeyArgument(r, owner.call, fn)
  }
  return undefined
}

function providerKeyArgument(r: Resolver, call: ts.CallExpression, arg: ts.Node): ts.Node | undefined {
  const t = r.t
  const args = call.arguments
  let index = -1
  args.forEach((a, i) => { if (skipParens(t, a) === arg || a === arg) index = i })
  if (index < 0) return undefined
  const e = skipParens(t, call.expression)
  if (t.isPropertyAccessExpression(e) && e.name.text === "of" && index === 0) return e.expression
  const c = r.callee(call)
  if (c.kind !== "table") return undefined
  let at = PROVIDER_CALLEES.get(c.canonical)
  if (at === undefined) return undefined
  if (at >= args.length || at >= index) at = index - 1
  return at < 0 ? undefined : skipParens(t, args[at])
}

/** holdsProgram: a declared const (D269) or a field (D265) whose type takes a program; only its call is cold. */
export function holdsProgram(r: Resolver, expr: ts.Node): boolean {
  const t = r.t
  const decl = heldConstDeclaration(r, expr)
  if (decl) return factoryEffectType(r, decl.type, 0) !== undefined
  let node = expr
  while (node.parent && t.isParenthesizedExpression(node.parent)) node = node.parent
  const field = node.parent
  if (!field || !t.isPropertyAssignment(field) || field.initializer !== node) return false
  if (argument(r, node).cls === ClassProgram) return true
  if (annotatedMember(r, node) === ClassProgram) return true
  return serviceMember(r, node) === ClassProgram
}

/** HeldConstDeclaration: the typed const whose initializer is expr, through outer expressions and branches. */
function heldConstDeclaration(r: Resolver, expr: ts.Node): ts.VariableDeclaration | undefined {
  const t = r.t
  if (r.p.isTried(expr)) return undefined
  let node = expr
  for (let parent = node.parent; parent; parent = node.parent) {
    if (r.p.isTried(parent)) return undefined
    if (t.isParenthesizedExpression(parent) || t.isAsExpression(parent) || t.isTypeAssertionExpression(parent) ||
      t.isSatisfiesExpression(parent) || t.isNonNullExpression(parent) ||
      t.isConditionalExpression(parent) && parent.condition !== node) {
      node = parent
      continue
    }
    break
  }
  const decl = node.parent
  if (!decl || !t.isVariableDeclaration(decl) || decl.initializer !== node || !decl.type) return undefined
  const list = decl.parent
  return list && t.isVariableDeclarationList(list) && list.flags & t.NodeFlags.Const ? decl : undefined
}

/** factoryEffectType: a written Effect type, through local non-generic aliases. */
function factoryEffectType(r: Resolver, type: ts.TypeNode | undefined, depth: number): ts.TypeNode | undefined {
  const t = r.t
  const u = unwrapType(t, type)
  if (!u || depth > 5) return undefined
  if (r.isEffectTypeNode(u, 0)) return u
  if (t.isTypeReferenceNode(u)) {
    const alias = r.localType(u)
    if (alias && t.isTypeAliasDeclaration(alias)) return factoryEffectType(r, alias.type, depth + 1)
  }
  return undefined
}
