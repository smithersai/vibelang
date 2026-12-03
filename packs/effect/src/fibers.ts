// Fibers (VIP-17, VIP-19; project.go forkCall, join.go, fork_owners.go, for_concurrent.go): `fork x` starts x as
// a fiber the region around it owns, `fork.scoped`/`fork.detached`/`fork.in(s)` name their owner, `join f` joins
// fibers keeping their shape, and `for concurrent` runs Effect.forEach over items with a concurrency.
import type { ts } from "vibelang-lang-mapper"
import { callArguments, selfArg, usesThis } from "./functions.ts"
import { helperRef } from "./plan.ts"
import { isStatementListItem, newEffectEnv, type Env, type Projector } from "./projector.ts"
import { binding, moduleSpecifier, typeBinding, unwrapType } from "./resolver.ts"
import type { FiberMark } from "./source.ts"
import { effectSlots, isEffectTypeNode } from "./types.ts"
import { preludeNames } from "./names.ts"
import { syntaxDiagnostic } from "./loops.ts"
import { inHatch } from "./hatch.ts"
import { Printer, synthesizedChunks } from "./synth.ts"

/** A fiber form's operand: an effect block the pass parenthesized for the parser reads as itself. */
function operandOf(p: Projector, node: ts.VoidExpression): ts.Expression {
  const e = node.expression
  return p.t.isParenthesizedExpression(e) && p.reading.standInParens.has(p.tokenStart(e)) ? e.expression : e
}

/** The fiber form a `void` stand-in is. */
export function fiberOf(p: Projector, node: ts.Node): FiberMark | undefined {
  if (p.t.isVoidExpression(node)) return p.reading.fibers.get(p.tokenStart(node))
  if (!forkArrow(p, node)) return undefined
  const mark = p.reading.fibers.get(p.tokenStart(node))
  return mark?.block ? mark : undefined
}

/** The arrow a fork block's stand-in parses as: `(()=>{ … })`, or `()=> { … }` where no `)` fits after the block. */
function forkArrow(p: Projector, node: ts.Node): ts.ArrowFunction | undefined {
  const t = p.t
  if (t.isParenthesizedExpression(node) && t.isArrowFunction(node.expression)) return node.expression
  return t.isArrowFunction(node) && !t.isParenthesizedExpression(node.parent) ? node : undefined
}

/** isPreludeFork: the name fork means the prelude's (or the runtime's imported by name). */
export function isPreludeFork(p: Projector): boolean {
  const from = p.names.importedFrom.get("fork")
  if (from !== undefined) return from === "vibelang-runtime" && p.names.declarations.get("fork") === 1
  return !p.names.declared.has("fork")
}

/** isPreludeForkCall: the keyword fork, or fork(x) where the name means the prelude's. */
export function isPreludeForkCall(p: Projector, node: ts.Node): boolean {
  const mark = fiberOf(p, node)
  if (mark) return mark.kind === "fork"
  const t = p.t
  return t.isCallExpression(node) && t.isIdentifier(node.expression) && node.expression.text === "fork" && isPreludeFork(p)
}

/** forkCall: `fork x` is `(yield* $run($scoped(fork)(x)))`; the region around it owns the fiber. */
function forkCall(p: Projector, node: ts.VoidExpression, mark: FiberMark, e: Env): void {
  const start = p.tokenStart(node)
  p.guardStatementStart(start)
  p.plan.mark("run", "open", start, start, "")
  const scoped = !!e.frame
  const calleeEnd = mark.at + 4
  if (scoped) {
    p.plan.mark("scoped", "open", start, start, "")
    p.plan.witness(mark.at, helperRef("$scoped") + "(")
    p.plan.witness(calleeEnd, ")")
  }
  if (p.names.declared.has("fork") || p.names.topLevel.has("fork")) p.plan.replace(mark.at, calleeEnd, p.names.prelude("fork"))
  const operand = operandOf(p, node)
  const end = operand.end
  const bare = !mark.owner && p.tokenStart(operand) === skip(p, calleeEnd)
  if (bare) p.plan.replace(calleeEnd, p.tokenStart(operand), "(")
  p.visit(operand, e)
  if (bare) p.plan.insert(end, ")")
  if (scoped) p.plan.mark("scoped", "close", end, end, "")
  p.plan.mark("run", "close", end, end, "")
}

/** fork { … }: the mapper's parse reads the block as fork(() => { … }), whose program lambda runs in the fiber. */
function forkBlock(p: Projector, fn: ts.ArrowFunction, mark: FiberMark, e: Env, run: boolean): void {
  const start = mark.at, calleeEnd = mark.at + 4
  if (run) {
    p.guardStatementStart(start)
    p.plan.mark("run", "open", start, start, "")
  }
  const scoped = run && !!e.frame
  if (scoped) {
    p.plan.mark("scoped", "open", start, start, "")
    p.plan.witness(mark.at, helperRef("$scoped") + "(")
    p.plan.witness(calleeEnd, ")")
  }
  if (p.names.declared.has("fork") || p.names.topLevel.has("fork")) p.plan.replace(mark.at, calleeEnd, p.names.prelude("fork"))
  const body = fn.body as ts.Block, open = p.tokenStart(body), end = body.end
  p.plan.insert(open, "(")
  const arg = usesThis(p, body) ? "self" : ""
  p.plan.mark("program", "open", open, open, arg)
  p.visitList(body.statements, newEffectEnv())
  p.plan.mark("program", "close", end, end, arg)
  p.plan.insert(end, ")")
  if (scoped) p.plan.mark("scoped", "close", end, end, "")
  if (run) p.plan.mark("run", "close", end, end, "")
}

const skip = (p: Projector, pos: number): number => {
  let i = pos
  for (;;) {
    const c = p.parseText[i]
    if (c === " " || c === "\t" || c === "\n" || c === "\r") { i++; continue }
    if (c === "/" && p.parseText[i + 1] === "/") { while (i < p.parseText.length && p.parseText[i] !== "\n") i++; continue }
    if (c === "/" && p.parseText[i + 1] === "*") { const end = p.parseText.indexOf("*/", i + 2); i = end < 0 ? p.parseText.length : end + 2; continue }
    return i
  }
}

/** forkOwner: Effect's own operation at the source position (fork.scoped, fork.detached). */
function forkOwner(p: Projector, node: ts.VoidExpression, mark: FiberMark, e: Env): void {
  if (!e.effect) { p.formChoice(node, "A fork must run in an Effect body; move it into an Effect function with an explicit contract."); return }
  const operand = operandOf(p, node)
  const end = operand.end
  const start = p.tokenStart(node)
  p.guardStatementStart(start)
  p.plan.mark("run", "open", start, start, "")
  const effect = p.names.prelude("Effect")
  const scope = p.forkScopes.get(start)
  if (mark.kind === "forkIn" && scope) {
    p.plan.replace(start, p.tokenStart(scope), effect + ".forkIn(")
    p.visit(scope, e)
    p.plan.replace(scope.end, p.tokenStart(operand), ")(")
  } else p.plan.replace(start, p.tokenStart(operand), effect + (mark.kind === "forkScoped" ? ".forkScoped(" : ".forkDetach("))
  p.visit(operand, e)
  p.plan.insert(end, ")")
  p.plan.mark("run", "close", end, end, "")
}

/** join: `$join(operand)`, run where it stands; its operand must be known to hold fibers. */
function join(p: Projector, node: ts.VoidExpression, e: Env): void {
  if (inHatch(p, node)) { p.report(node, 4612, "join is VibeLang syntax, but a hatch body is plain TypeScript. Move the join out of the hatch."); return }
  if (!e.effect) { p.formChoice(node, "A join must run in an Effect body; move it into an Effect function with an explicit contract."); return }
  const operand = operandOf(p, node)
  const end = operand.end
  const [valid, known] = joinValue(p, operand, 0, 0)
  if (!known) p.formChoice(operand, "The mapper cannot determine whether this join operand holds fibers. Add an explicit Fiber annotation, or an array or object annotation with Fiber elements.")
  else if (!valid) p.report(operand, 1704, "join cannot read a Fiber result from this operand. Annotate the operand with its Fiber type.")
  const start = p.tokenStart(node)
  p.guardStatementStart(start)
  p.plan.mark("run", "open", start, start, "")
  p.plan.replace(start, p.tokenStart(operand), helperRef("$join") + "(")
  p.visit(operand, e)
  p.plan.insert(end, ")")
  p.plan.mark("run", "close", end, end, "")
}

const skipParens = (p: Projector, n: ts.Expression): ts.Expression => {
  while (p.t.isParenthesizedExpression(n)) n = n.expression
  return n
}

const LIB_RECEIVERS = new Set(["Array", "ReadonlyArray", "Map", "ReadonlyMap", "Set", "ReadonlySet", "Promise"])

/** The effect or lib module a type names, as `Fiber.Fiber` names effect/Fiber or `Promise<T>` names lib/Promise. */
function typeModule(p: Projector, type: ts.TypeNode | undefined): string {
  const t = p.t
  const u = unwrapType(t, type)
  if (!u || !t.isTypeReferenceNode(u)) return ""
  if (t.isIdentifier(u.typeName)) {
    return LIB_RECEIVERS.has(u.typeName.text) && !binding(t, u.typeName, u.typeName.text) && !typeBinding(t, u.typeName, u.typeName.text) ? "lib/" + u.typeName.text : ""
  }
  if (!t.isQualifiedName(u.typeName) || !t.isIdentifier(u.typeName.left)) return ""
  const left = u.typeName.left, right = u.typeName.right.text
  return moduleOfName(p, left) === "effect/" + right ? "effect/" + right : ""
}

/** The effect module an identifier names: the prelude's, or an import of it. */
function moduleOfName(p: Projector, id: ts.Identifier): string {
  const t = p.t
  const decl = binding(t, id, id.text) ?? typeBinding(t, id, id.text)
  if (!decl) return preludeNames.has(id.text) ? "effect/" + id.text : ""
  if (t.isNamespaceImport(decl)) {
    const spec = moduleSpecifier(t, decl)
    return spec.startsWith("effect/") ? spec : ""
  }
  if (t.isImportSpecifier(decl) && moduleSpecifier(t, decl) === "effect") return "effect/" + (decl.propertyName?.text ?? id.text)
  return ""
}

const FORKS = new Set(["fork", "forkChild", "forkDaemon", "forkDetach", "forkIn", "forkScoped"])

/** joinValue: follows initializers and annotations; containers only at the outer level (D228). */
function joinValue(p: Projector, n: ts.Expression | undefined, level: number, depth: number): [boolean, boolean] {
  const t = p.t
  if (!n || depth > 16) return [false, false]
  if (fiberOf(p, n)) return [true, true]
  n = skipParens(p, n)
  if (t.isAsExpression(n) || t.isSatisfiesExpression(n)) return joinType(p, n.type, level, depth + 1)
  if (t.isNonNullExpression(n)) return joinValue(p, n.expression, level, depth + 1)
  if (t.isIdentifier(n)) {
    const d = binding(t, n, n.text) as (ts.Node & { type?: ts.TypeNode; name?: ts.Node; initializer?: ts.Expression }) | undefined
    if (d) {
      if (d.type) return joinType(p, d.type, level, depth + 1)
      if (d.name && t.isIdentifier(d.name) && d.name.text === n.text) return joinValue(p, d.initializer, level, depth + 1)
    }
    return [false, false]
  }
  if (t.isArrayLiteralExpression(n) || t.isObjectLiteralExpression(n)) {
    if (level > 0) return [false, true]
    const elements: readonly ts.Node[] = t.isObjectLiteralExpression(n) ? n.properties : n.elements
    let valid = !t.isObjectLiteralExpression(n) || elements.length > 0, known = true
    for (const element of elements) {
      let v: ts.Node = element
      if (t.isPropertyAssignment(element)) v = element.initializer
      if (t.isShorthandPropertyAssignment(element)) v = element.name
      if (t.isSpreadElement(element) || t.isSpreadAssignment(element)) return [false, false]
      const [ok, certain] = joinValue(p, v as ts.Expression, level + 1, depth + 1)
      valid = valid && ok
      known = known && certain
    }
    return [valid, known]
  }
  if (fiberOf(p, n)) return [fiberOf(p, n)!.kind !== "join", true]
  if (t.isCallExpression(n)) {
    const callee = skipParens(p, n.expression)
    if (t.isPropertyAccessExpression(callee) && t.isIdentifier(callee.expression)) {
      const module = moduleOfName(p, callee.expression)
      if (module === "effect/Fiber") return [true, true]
    }
    if (t.isIdentifier(callee)) {
      const name = callee.text
      const d = binding(t, callee, name)
      if (!d && (name === "fork" || name === "detach" || name === "forkIn")) return [true, true]
      if (d && t.isFunctionLike(d) && d.type) {
        let type: ts.TypeNode | undefined = unwrapType(t, d.type)
        if (isEffectTypeNode(p, type, 0)) {
          const slots = effectSlots(p, type!)
          if (!slots.length) return [false, false]
          type = slots[0]
        }
        return joinType(p, type, level, depth + 1)
      }
    }
    return [false, false]
  }
  if (t.isLiteralExpression(n) || n.kind === t.SyntaxKind.TrueKeyword || n.kind === t.SyntaxKind.FalseKeyword ||
    n.kind === t.SyntaxKind.NullKeyword || t.isArrowFunction(n) || t.isFunctionExpression(n)) return [false, true]
  return [false, false]
}

function localType(p: Projector, ref: ts.TypeReferenceNode): ts.Node | undefined {
  const t = p.t
  if (!t.isIdentifier(ref.typeName)) return undefined
  const d = typeBinding(t, ref.typeName, ref.typeName.text)
  return d && (t.isTypeAliasDeclaration(d) || t.isInterfaceDeclaration(d)) && !d.typeParameters?.length ? d : undefined
}

function elementType(p: Projector, type: ts.TypeNode | undefined): ts.TypeNode | undefined {
  const t = p.t
  const u = unwrapType(t, type)
  if (!u) return undefined
  if (t.isArrayTypeNode(u)) return u.elementType
  if (t.isTypeReferenceNode(u) && t.isIdentifier(u.typeName) && u.typeArguments?.length === 1 &&
    ["Array", "ReadonlyArray", "Iterable", "NonEmptyArray", "NonEmptyReadonlyArray"].includes(u.typeName.text)) return u.typeArguments[0]
  return undefined
}

/** joinType: written Fiber leaves, unions, and one outer container. */
function joinType(p: Projector, type: ts.TypeNode | undefined, level: number, depth: number): [boolean, boolean] {
  const t = p.t
  let u: ts.Node | undefined = unwrapType(t, type)
  if (!u || depth > 16) return [false, false]
  if (typeModule(p, u as ts.TypeNode) === "effect/Fiber") return [true, true]
  if (u.kind === t.SyntaxKind.AnyKeyword || u.kind === t.SyntaxKind.UnknownKeyword) return [false, false]
  if (t.isUnionTypeNode(u)) {
    let valid = true, known = true
    for (const member of u.types) { const [v, k] = joinType(p, member, level, depth + 1); valid &&= v; known &&= k }
    return [valid, known]
  }
  if (t.isTypeReferenceNode(u)) {
    const alias = localType(p, u)
    if (alias) {
      if (t.isTypeAliasDeclaration(alias)) return joinType(p, alias.type, level, depth + 1)
      u = alias
    }
  }
  if (level === 0) {
    const element = elementType(p, u as ts.TypeNode)
    if (element) return joinType(p, element, 1, depth + 1)
    if (t.isTupleTypeNode(u)) {
      let valid = true, known = true
      for (const element of u.elements) { const [v, k] = joinType(p, element, 1, depth + 1); valid &&= v; known &&= k }
      return [valid, known]
    }
    if (t.isTypeLiteralNode(u) || t.isInterfaceDeclaration(u)) {
      const members = u.members
      let valid = members.length > 0, known = true
      for (const member of members) {
        const [v, k] = joinType(p, (member as ts.PropertySignature).type, 1, depth + 1)
        valid &&= v
        known &&= k
      }
      return [valid, known]
    }
  }
  if (t.isTypeReferenceNode(u) && typeModule(p, u) === "") return [false, false]
  return [false, true]
}

/** forConcurrent: `Effect.forEach(items, ($concurrentItem) => program, { concurrency, discard: true })`. */
function forConcurrent(p: Projector, node: ts.ForOfStatement, limit: readonly [number, number] | undefined, e: Env): void {
  const t = p.t
  const start = p.tokenStart(node)
  if (!e.effect) {
    const end = start + 3
    p.diagnostics.push({ start, length: end - start, code: 1902, message: "For concurrent outside effect code. Iterate an Iterable inside effect code, and use continue to end an item." })
    return
  }
  const items = node.expression
  const body = node.statement
  const bodyStart = p.tokenStart(body)
  if (bodyStart >= p.text.length) { p.unprojected(node); return }
  p.statementStarts.delete(start)
  if (isStatementListItem(t, node)) p.plan.insert(start, ";")
  let limitName = ""
  if (limit) {
    limitName = p.names.fresh("$concurrency")
    p.plan.insert(start, "{ const " + limitName + " = ")
    const expression = p.limits.get(start)
    if (expression) concurrentCopy(p, expression, start, e)
    else p.plan.move(start, p.text, limit[0], limit[1])
    p.plan.insert(start, "; ")
  }
  p.plan.mark("run", "open", start, start, "")
  p.plan.replace(start, p.tokenStart(items), p.names.prelude("Effect") + ".forEach(")
  p.visit(items, e)
  const at = items.end
  const itemName = p.names.fresh("$concurrentItem")
  p.plan.insert(at, ", (" + itemName + ") => ")
  p.plan.replace(at, bodyStart, "")
  const continues = concurrentJumps(p, node, body)
  for (const c of continues) p.concurrentContinues.add(c)
  p.plan.mark("program", "open", bodyStart, bodyStart, selfArg(p, body))
  const init = node.initializer
  const declaration = t.isVariableDeclarationList(init) ? init.declarations[0] : undefined
  const kind = t.isVariableDeclarationList(init) && init.flags & t.NodeFlags.Let ? "let" : "const"
  p.plan.insert(bodyStart, "{ " + kind + " ")
  const pattern = declaration?.name ?? init
  // A head that assigns no declared name (a pattern, a member) is the fork's reparsed node (EK9001).
  if (!declaration && !t.isIdentifier(init)) p.unprojected(init)
  concurrentCopy(p, pattern, bodyStart, newEffectEnv())
  p.plan.insert(bodyStart, " = " + itemName + "; ")
  const braced = p.text[bodyStart] === "{"
  if (braced && t.isBlock(body)) p.visitList(body.statements, newEffectEnv())
  else {
    const w = new Printer(p)
    w.write("{ ")
    w.blockContents([body], newEffectEnv())
    w.write(" }")
    synthesizedChunks(p, node, w.chunks, bodyStart, body.end)
  }
  for (const c of continues) { const cs = p.tokenStart(c); p.plan.replace(cs, cs + "continue".length, "return") }
  p.plan.insert(body.end, " }")
  p.plan.mark("program", "close", body.end, body.end, "")
  p.plan.insert(node.end, ", { concurrency: " + (limitName || "\"unbounded\"") + ", discard: true })")
  p.plan.mark("run", "close", node.end, node.end, "")
  p.plan.insert(node.end, limitName ? "; }" : ";")
}

/** concurrentCopy: a lowered header subtree moved to its helper argument, its source text keeping its mapping. */
function concurrentCopy(p: Projector, node: ts.Node, at: number, e: Env): void {
  const first = p.plan.edits.length
  p.visit(node, e)
  const edits = p.plan.edits.splice(first).map((ed, i) => [ed, i] as const).sort(([a, i], [b, j]) => a.pos - b.pos || i - j).map(([ed]) => ed)
  let cursor = p.tokenStart(node)
  for (const ed of edits) {
    if (ed.pos > cursor) p.plan.move(at, p.text, cursor, ed.pos)
    cursor = ed.end
    if (ed.atom && !ed.moved) { ed.moved = true; ed.from = ed.pos; ed.to = ed.end }
    ed.pos = at
    ed.end = at
    p.plan.edits.push(ed)
  }
  if (cursor < node.end) p.plan.move(at, p.text, cursor, node.end)
}

/** The continues that end an item (returns in the parser's reading); a break or return is an error. */
function concurrentJumps(p: Projector, loopNode: ts.ForOfStatement, body: ts.Node): ts.ContinueStatement[] {
  const t = p.t
  const ownLabels = new Set<string>()
  for (let q = loopNode.parent; q && t.isLabeledStatement(q); q = q.parent) ownLabels.add(q.label.text)
  const continues: ts.ContinueStatement[] = []
  const visit = (node: ts.Node, loops: number, switches: number): void => {
    if (t.isFunctionLike(node) || t.isClassLike(node)) return
    if (t.isForOfStatement(node) && p.reading.loops.has(p.tokenStart(node))) return
    if (t.isBreakStatement(node) && !node.label && loops === 0 && switches === 0) {
      p.report(node, 1903, "break cannot leave a for concurrent loop: each item runs in its own fiber. Use continue to end this item, or throw to stop every item.")
    } else if (t.isContinueStatement(node) && (!node.label && loops === 0 || !!node.label && ownLabels.has(node.label.text))) continues.push(node)
    else if (t.isReturnStatement(node)) {
      p.report(node, 1904, "return cannot leave a for concurrent loop: each item runs in its own fiber. Use continue to end this item.")
    }
    const loop = t.isIterationStatement(node, false) ? 1 : 0, sw = t.isSwitchStatement(node) ? 1 : 0
    t.forEachChild(node, child => visit(child, loops + loop, switches + sw))
  }
  visit(body, 0, 0)
  return continues
}

/** The walk's fiber forms: fork, its owners and join (the `void` stand-ins), and for concurrent. */
export function fiberForms(p: Projector, node: ts.Node, e: Env): boolean {
  const t = p.t
  const mark = fiberOf(p, node)
  if (mark?.block) {
    // Outside an Effect body the call stays fork(program): the keyword's legacy reading.
    forkBlock(p, forkArrow(p, node)!, mark, e, Boolean(e.effect))
    return true
  }
  if (mark && t.isVoidExpression(node)) {
    if (mark.kind === "join") join(p, node, e)
    else if (mark.kind === "fork") {
      if (e.effect) forkCall(p, node, mark, e)
      else { p.visit(node.expression, e) }
    } else forkOwner(p, node, mark, e)
    return true
  }
  if (t.isForOfStatement(node)) {
    const loop = p.reading.loops.get(p.tokenStart(node))
    if (loop?.kind === "concurrent") { forConcurrent(p, node, loop.limit, e); return true }
    if (loop?.kind === "try" && !e.effect) {
      syntaxDiagnostic(p, node, 2001, "for try consumes a Stream inside effect code; move this loop into an effect function or block.")
      p.plan.replace(p.tokenStart(node) + 3, p.tokenStart(node.initializer), " (")
      p.visitChildren(node, e)
      return true
    }
  }
  void callArguments
  return false
}
