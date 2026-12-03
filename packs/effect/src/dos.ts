// Do expressions (VIP-2) as the TS7 mapper reads them (parser vibelang_do.go with VibeLangDoAsFunction): each
// stays the function the parser writes, `(() => { … return completion })()`, printed from its parts (synth.ts);
// its last value-producing statement returns. A return, var, jump, await or yield that would leave the function
// is EK0204; the block's early errors (EK0201, EK0203, EK0205) are the parser's.
import type { ts } from "vibelang-lang-mapper"
import type { Env, Projector } from "./projector.ts"
import { skipTrivia } from "./source.ts"
import { synthesized } from "./synth.ts"

const BoundaryMessage = (keyword: string): string =>
  `${keyword} cannot leave this do expression: VibeLang still compiles every do expression for the TS7 mapper to a function. Move the do expression into a statement of its own.`

/** The arrow of a do expression's call. */
export function doArrowOf(p: Projector, call: ts.CallExpression): ts.ArrowFunction {
  return (call.expression as ts.ParenthesizedExpression).expression as ts.ArrowFunction
}

/** mapperCompletion: the last statement that is not empty returns its value. */
function markCompletion(p: Projector, statements: readonly ts.Statement[]): void {
  let i = statements.length - 1
  while (i > 0 && p.t.isEmptyStatement(statements[i])) i--
  if (i >= 0) markCompletionOf(p, statements[i])
}

function markCompletionOf(p: Projector, statement: ts.Statement): void {
  const t = p.t
  if (t.isExpressionStatement(statement)) { p.completions_.add(statement); return }
  if (t.isForOfStatement(statement) && p.reading.loops.get(p.tokenStart(statement))?.kind === "concurrent") { p.completions_.add(statement); return }
  // An interruption block's statements follow the parser's marker call, which is its last statement when it is empty.
  if (t.isBlock(statement)) { if (statement.statements.length) markCompletion(p, statement.statements); return }
  if (t.isIfStatement(statement)) {
    if (statement.elseStatement) { markCompletionOf(p, statement.thenStatement); markCompletionOf(p, statement.elseStatement) }
    return
  }
  if (t.isTryStatement(statement)) {
    markCompletionOf(p, statement.tryBlock)
    if (statement.catchClause) markCompletionOf(p, statement.catchClause.block)
  }
}

/** Marks every do expression's completion, and reports the parser's do diagnostics, inner do expressions first. */
export function prepareDos(p: Projector): void {
  const calls = [...p.doCalls.values()].sort((a, b) => a.end - b.end || b.pos - a.pos)
  for (const call of calls) {
    const block = doArrowOf(p, call).body as ts.Block
    if (block.statements.length) markCompletion(p, block.statements)
  }
  for (const call of calls) {
    const from = p.doDiagnostics.length
    checkDo(p, call)
    for (const d of p.doDiagnostics.slice(from)) d.emit = call.end
  }
}

const span = (p: Projector, node: ts.Node): [number, number] => {
  const start = skipTrivia(p.parseText, node.pos)
  return [start, node.end - start]
}

function doError(p: Projector, node: ts.Node, code: number, message: string): void {
  const [start, length] = span(p, node)
  p.doDiagnostics.push({ start, length, code, message })
}

function isDoArrow(p: Projector, n: ts.Node): boolean {
  return p.t.isArrowFunction(n) && p.doArrow(n)
}

/** Each node of block's statements, not entering functions (nor classes); through do arrows when asked. */
function forEachIn(p: Projector, block: ts.Node, f: (n: ts.Node) => void, throughDos: boolean): void {
  const t = p.t
  const visit = (n: ts.Node): void => {
    if (t.isClassLike(n) || t.isFunctionLike(n) && !(throughDos && isDoArrow(p, n))) return
    f(n)
    t.forEachChild(n, visit)
  }
  t.forEachChild(block, visit)
}

/** Whether a break or continue targets a statement inside within. */
function targetWithin(p: Projector, jump: ts.BreakOrContinueStatement, within: ts.Node): boolean {
  const t = p.t
  for (let n = jump.parent; n && n !== within; n = n.parent) {
    if (jump.label) { if (t.isLabeledStatement(n) && n.label.text === jump.label.text) return true }
    else if (t.isIterationStatement(n, false) || t.isBreakStatement(jump) && t.isSwitchStatement(n)) return true
  }
  return false
}

function checkDo(p: Projector, call: ts.CallExpression): void {
  const t = p.t
  const arrow = doArrowOf(p, call)
  const block = arrow.body as ts.Block
  const bad = endsBadly(p, block.statements, [], true)
  if (bad) {
    let what = "a declaration", fix = "End it with the value, after the declaration."
    if (t.isIterationStatement(bad, false)) { what = "a loop"; fix = "End it with the value, after the loop." }
    else if (t.isIfStatement(bad)) { what = "an if without an else"; fix = "Give the if an else with the value it has otherwise." }
    doError(p, bad, 201, `A do expression's value is its last statement's, so the block cannot end with ${what}. ${fix}`)
  }
  const loopHeadJumps = checkLoopHead(p, call, block)
  const inParameter = checkParameterVar(p, call, block)
  forEachIn(p, block, n => {
    let keyword = ""
    if (t.isReturnStatement(n)) keyword = "return"
    else if (t.isVariableDeclarationList(n)) { if (!(n.flags & t.NodeFlags.BlockScoped) && !inParameter) keyword = "var" }
    else if (t.isBreakStatement(n) || t.isContinueStatement(n)) {
      if (!targetWithin(p, n, arrow) && !loopHeadJumps.has(n)) keyword = t.isBreakStatement(n) ? "break" : "continue"
    } else if (t.isAwaitExpression(n)) keyword = "await"
    else if (t.isYieldExpression(n)) keyword = "yield"
    if (!keyword) return
    // The mapper's parse sees no effect word (it is blanked), so the parser's VIP-21 yield placement,
    // effect block jump and producer return exemptions never apply there: only the loop items' do.
    if (forTryItemJump(p, arrow, n) || concurrentItemJump(p, arrow, n)) return
    doError(p, n, 204, BoundaryMessage(keyword))
  }, false)
}

/** EK0205: a jump in a do expression in a loop's head that leaves it unlabeled, or targets that loop. */
function checkLoopHead(p: Projector, call: ts.CallExpression, block: ts.Block): Set<ts.Node> {
  const t = p.t
  const jumps = new Set<ts.Node>()
  let loop: ts.Node | undefined
  for (let child: ts.Node = call, n = call.parent; n; child = n, n = n.parent) {
    if (t.isClassLike(n) || t.isFunctionLike(n) && !isDoArrow(p, n)) break
    if (t.isIterationStatement(n, false)) {
      if (child !== (n as ts.IterationStatement).statement) loop = n
      break
    }
  }
  if (!loop) return jumps
  for (let n = call.parent; n && n !== loop; n = n.parent) if (isDoArrow(p, n)) return jumps
  let outer = loop
  while (outer.parent && t.isLabeledStatement(outer.parent)) outer = outer.parent
  const labels: string[] = []
  for (let n: ts.Node = outer; t.isLabeledStatement(n); n = n.statement) labels.push(n.label.text)
  forEachIn(p, block, n => {
    if (!t.isBreakStatement(n) && !t.isContinueStatement(n) || targetWithin(p, n, block)) return
    if (!n.label || labels.includes(n.label.text)) {
      doError(p, n, 205, `${t.isBreakStatement(n) ? "break" : "continue"} cannot leave a do expression that stands in a loop's head unless a label names an outer statement.`)
      jumps.add(n)
    }
  }, true)
  return jumps
}

/** EK0203, and whether the do expression stands in a parameter list. */
function checkParameterVar(p: Projector, call: ts.CallExpression, block: ts.Block): boolean {
  const t = p.t
  let inParameter = false, nested = false
  for (let n = call.parent; n; n = n.parent) {
    if (t.isClassLike(n) || t.isFunctionLike(n) && !isDoArrow(p, n)) break
    if (isDoArrow(p, n)) nested = true
    if (t.isParameter(n)) { inParameter = true; break }
  }
  if (!inParameter) return false
  if (!nested) {
    forEachIn(p, block, n => {
      if (t.isVariableDeclarationList(n) && !(n.flags & t.NodeFlags.BlockScoped)) doError(p, n, 203, "A do expression in a parameter list cannot declare var. Use let or const.")
    }, true)
  }
  return true
}

/** EndsInIterationOrBareIfOrDeclaration of a statement list: the statement that makes it true. */
function endsBadly(p: Projector, list: readonly ts.Statement[], labels: string[], isLast: boolean): ts.Statement | undefined {
  if (!list.length) return undefined
  const item = list[list.length - 1], rest = list.slice(0, -1)
  if (!rest.length) return endsBadlyStatement(p, item, labels, isLast)
  if (isEmptyStatement(p, item, [])) return endsBadly(p, rest, labels, isLast)
  if (isBreak(p, item, labels)) return endsBadly(p, rest, labels, true)
  return endsBadly(p, rest, labels, false) ?? endsBadlyStatement(p, item, labels, isLast)
}

function endsBadlyStatement(p: Projector, s: ts.Statement, labels: string[], isLast: boolean): ts.Statement | undefined {
  const t = p.t, K = t.SyntaxKind
  const when = (b: boolean): ts.Statement | undefined => b ? s : undefined
  if (t.isForOfStatement(s) && p.reading.loops.get(p.tokenStart(s))?.kind === "concurrent") {
    if (isLast || isBreak(p, s.statement, labels)) return s
    return endsBadlyStatement(p, s.statement, labels, isLast)
  }
  switch (s.kind) {
    case K.EmptyStatement: case K.ExpressionStatement: case K.ContinueStatement: case K.BreakStatement:
    case K.ReturnStatement: case K.ThrowStatement: case K.DebuggerStatement:
      return undefined
    case K.VariableStatement: return when(isLast)
  }
  if (t.isBlock(s)) return p.maskWordOf(s) ? undefined : endsBadly(p, s.statements, labels, isLast)
  if (t.isIfStatement(s)) {
    if (!s.elseStatement) return isLast ? s : endsBadlyStatement(p, s.thenStatement, labels, isLast)
    return endsBadlyStatement(p, s.thenStatement, labels, isLast) ?? endsBadlyStatement(p, s.elseStatement, labels, isLast)
  }
  if (t.isIterationStatement(s, false)) {
    if (isLast) return s
    const body = (s as ts.IterationStatement).statement
    if (isBreak(p, body, labels)) return s
    return endsBadlyStatement(p, body, labels, isLast)
  }
  if (t.isWithStatement(s)) return endsBadlyStatement(p, s.statement, labels, isLast)
  if (t.isLabeledStatement(s)) {
    return isLast ? endsBadlyStatement(p, s.statement, [...labels, s.label.text], true) : endsBadlyStatement(p, s.statement, labels, isLast)
  }
  if (t.isSwitchStatement(s)) {
    const caseLabels = isLast ? [...labels, ""] : labels.filter(l => l !== "")
    const clauses = s.caseBlock.clauses
    for (let i = clauses.length - 1; i >= 0; i--) {
      const clause = clauses[i].statements
      if (isEmptyList(p, clause, [])) continue
      const bad = endsBadly(p, clause, caseLabels, isLast)
      if (bad) return bad
      isLast = isBreakList(p, clause, caseLabels)
    }
    return undefined
  }
  if (t.isTryStatement(s)) {
    return endsBadlyStatement(p, s.tryBlock, labels, isLast) ?? (s.catchClause ? endsBadlyStatement(p, s.catchClause.block, labels, isLast) : undefined)
  }
  return when(isLast)
}

function isEmptyList(p: Projector, list: readonly ts.Statement[], labels: string[]): boolean {
  for (let i = 0; i < list.length; i++) {
    if (i > 0 && isBreakList(p, list.slice(0, i), labels)) return true
    if (!isEmptyStatement(p, list[i], labels)) return false
  }
  return true
}

function isEmptyStatement(p: Projector, s: ts.Statement, labels: string[]): boolean {
  const t = p.t
  if (t.isEmptyStatement(s) || t.isDebuggerStatement(s)) return true
  if (t.isBlock(s)) return isEmptyList(p, s.statements, labels)
  if (t.isBreakStatement(s)) return isBreak(p, s, labels)
  if (t.isLabeledStatement(s)) return isEmptyStatement(p, s.statement, [...labels, s.label.text])
  return false
}

function isBreakList(p: Projector, list: readonly ts.Statement[], labels: string[]): boolean {
  for (const s of list) {
    if (isBreak(p, s, labels)) return true
    if (!isEmptyStatement(p, s, [])) return false
  }
  return false
}

function isBreak(p: Projector, s: ts.Statement, labels: string[]): boolean {
  const t = p.t
  if (t.isBreakStatement(s)) return labels.includes(s.label ? s.label.text : "")
  if (t.isBlock(s)) return isBreakList(p, s.statements, labels)
  if (t.isLabeledStatement(s)) return isBreak(p, s.statement, labels)
  return false
}

/** A computed member name or a decorator runs where its class is defined, so a walk passes through its member. */
function transparent(p: Projector, n: ts.Node, child: ts.Node): boolean {
  const name = (n as ts.Node & { name?: ts.Node }).name
  return name === child && p.t.isComputedPropertyName(child) || p.t.isDecorator(child)
}

const loopKind = (p: Projector, n: ts.Node): string | undefined =>
  p.t.isForOfStatement(n) ? p.reading.loops.get(p.tokenStart(n))?.kind : undefined

/** An item of a for concurrent or for try loop: its head's binding or its body (the parser's item function). */
const itemOf = (p: Projector, n: ts.Node, child: ts.Node, kind: string): boolean =>
  loopKind(p, n) === kind && ((n as ts.ForOfStatement).statement === child || (n as ts.ForOfStatement).initializer === child)

/** doForTryItemJump: a per-item jump of a for try loop belongs to VIP-20 (EK2002/EK2003). */
function forTryItemJump(p: Projector, boundary: ts.Node, jump: ts.Node): boolean {
  const t = p.t
  if (!t.isReturnStatement(jump) && !((t.isBreakStatement(jump) || t.isContinueStatement(jump)) && jump.label)) return false
  let loop: ts.Node | undefined
  for (let child = boundary, n = boundary.parent; n; child = n, n = n.parent) {
    if (t.isFunctionLike(n) || t.isClassElement(n)) {
      if (transparent(p, n, child) || isDoArrow(p, n)) continue
      return false
    }
    if (t.isClassStaticBlockDeclaration(n) || t.isEnumDeclaration(n)) return false
    if (itemOf(p, n, child, "try")) { loop = n; break }
  }
  if (!loop) return false
  if (t.isReturnStatement(jump)) return true
  const label = (jump as ts.BreakOrContinueStatement).label!.text
  for (let child: ts.Node = jump, n = jump.parent; n; child = n, n = n.parent) {
    if (t.isFunctionLike(n) || t.isClassElement(n)) {
      if (transparent(p, n, child) || isDoArrow(p, n)) continue
      return false
    }
    if (t.isClassStaticBlockDeclaration(n) || t.isEnumDeclaration(n)) return false
    if (!t.isLabeledStatement(n) || n.label.text !== label) continue
    let target: ts.Node = n.statement
    while (t.isLabeledStatement(target)) target = target.statement
    if (target === loop) return false
    for (let parent: ts.Node | undefined = n; parent; parent = parent.parent) if (parent === loop) return false
    return true
  }
  return false
}

/** doConcurrentItemJump: a jump leaving a for concurrent item belongs to EK1903/EK1904/EK1905. */
function concurrentItemJump(p: Projector, boundary: ts.Node, jump: ts.Node): boolean {
  const t = p.t
  if (!t.isReturnStatement(jump) && !t.isBreakStatement(jump) && !t.isContinueStatement(jump)) return false
  if (t.isContinueStatement(jump) && !jump.label) return false
  let item: ts.Node | undefined
  for (let child = boundary, n = boundary.parent; n; child = n, n = n.parent) {
    if (!t.isReturnStatement(jump) && loopKind(p, n) === "try") return false
    if (itemOf(p, n, child, "concurrent")) { item = n; break }
    if (t.isFunctionLike(n)) {
      if (isDoArrow(p, n) || transparent(p, n, child)) continue
      return false
    }
    if (t.isClassElement(n)) {
      if (transparent(p, n, child)) continue
      return false
    }
  }
  if (!item) return false
  if (t.isReturnStatement(jump)) return true
  const label = (jump as ts.BreakOrContinueStatement).label?.text
  let outside = false
  for (let child: ts.Node = jump, n = jump.parent; n; child = n, n = n.parent) {
    if (loopKind(p, n) === "concurrent") {
      if (itemOf(p, n, child, "concurrent") && n === item) {
        outside = true
        if (label === undefined) return true
      }
      continue
    }
    if (t.isFunctionLike(n)) {
      if (isDoArrow(p, n) || transparent(p, n, child)) continue
      return false
    }
    if (t.isClassElement(n)) {
      if (transparent(p, n, child)) continue
      return false
    }
    if (label === undefined) {
      if (t.isIterationStatement(n, false) || t.isSwitchStatement(n)) return false
      continue
    }
    if (!t.isLabeledStatement(n) || n.label.text !== label) continue
    let target: ts.Node = n.statement
    while (t.isLabeledStatement(target)) target = target.statement
    if (t.isBreakStatement(jump)) return outside
    if (loopKind(p, target) === "concurrent") return outside && target !== item
    if (t.isIterationStatement(target, false)) return outside
    return false
  }
  return false
}

/** The walk's do form: a do expression's call prints from its parts. */
export function doForm(p: Projector, node: ts.Node, e: Env): boolean {
  if (!p.t.isCallExpression(node) || !p.doCallAt(node)) return false
  synthesized(p, node, p.tokenStart(node), node.end, e)
  return true
}
