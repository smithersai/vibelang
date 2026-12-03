// Regions (regions.go, rule 6): a block of an Effect function that runs as an Effect of its own (an interruption
// block, a block that owns a fork, a loop body that owns one). A return, break or continue that leaves it returns
// a completion record, which the generator that runs the region dispatches on.
import type { ts } from "vibelang-lang-mapper"
import { usesThis } from "./functions.ts"
import { helperRef } from "./plan.ts"
import type { Env, Frame, Projector } from "./projector.ts"
import { skipTrivia } from "./source.ts"
import { isProvideBlock } from "./provide.ts"

export interface Jump {
  readonly kind: "return" | "break" | "continue"
  readonly label: string
}

export interface RegionState {
  readonly kind: "region"
  jumps: Jump[]
  tail: boolean
  labeled: boolean
}

export const newRegion = (tail: boolean, labeled: boolean): RegionState => ({ kind: "region", jumps: [], tail, labeled })

export function addJump(r: RegionState, j: Jump): void {
  if (!r.jumps.some(x => x.kind === j.kind && x.label === j.label)) r.jumps.push(j)
}

export const regionOf = (f: Frame | undefined): RegionState | undefined => f?.region as RegionState | undefined

export function regionEnv(r: RegionState, e: Env): Env {
  return { effect: true, frame: { region: r, targets: [], expression: false }, voidFail: e.voidFail, producer: e.producer }
}

/** Whether j lands in frame f, so f jumps itself instead of returning a record. */
export function lands(f: Frame, j: Jump): boolean {
  if (j.kind === "return") return !f.region
  for (let i = f.targets.length - 1; i >= 0; i--) {
    const target = f.targets[i]
    if (j.label !== "") { if (target.label === j.label) return true }
    else if (target.label === "" && (target.loop || j.kind === "break")) return true
  }
  return false
}

/** The last statement of an Effect function's own body. */
export function isTailRegion(p: Projector, node: ts.Node, e: Env): boolean {
  const t = p.t
  if (!e.frame || e.frame.region || e.frame.targets.length) return false
  const block = node.parent
  if (!block || !t.isBlock(block) || !block.parent || !t.isFunctionLike(block.parent)) return false
  const statements = block.statements
  return statements.length > 0 && statements[statements.length - 1] === node
}

const jumpKind = (j: Jump): string => (j.kind === "break" ? "break:" : "continue:") + j.label

export function openRegion(r: RegionState, name: string): string {
  let open = r.jumps.length ? "const " + name + " = yield* " : "yield* "
  if (r.labeled) open = "{ " + open
  return open
}

export function dispatch(p: Projector, r: RegionState, name: string, normal: boolean, e: Env): string {
  let text = dispatchStatements(r, name, normal, e)
  if (r.labeled) text += " }"
  return text
}

function dispatchStatements(r: RegionState, name: string, normal: boolean, e: Env): string {
  if (r.tail) normal = false
  const out: string[] = []
  const frame = e.frame!
  r.jumps.forEach((j, i) => {
    let action: string
    const enclosing = regionOf(frame)
    if (!lands(frame, j) && enclosing) {
      addJump(enclosing, j)
      action = "return " + name
      if (j.kind === "return" && (normal || i < r.jumps.length - 1)) action = "return " + helperRef("$box") + "(" + name + ")"
    } else if (j.kind === "return") {
      action = "return " + name
      if (!normal && i === r.jumps.length - 1) action = "return " + helperRef("$unboxed") + "(" + name + ")"
    } else if (j.kind === "break") action = ("break " + j.label).trim()
    else action = ("continue " + j.label).trim()
    if (!normal && i === r.jumps.length - 1) { out.push(action); return }
    const condition = j.kind === "return" ? helperRef("$returned") + "(" + name + ")"
      : helperRef("$jumped") + "(" + name + ", " + JSON.stringify(jumpKind(j)) + ")"
    out.push("if (" + condition + ") " + action)
  })
  return out.length ? "; " + out.join("; ") : ""
}

/** freshCompletion: $c, $c_1, ... spelled by no word of the file. */
export function freshCompletion(p: Projector): string {
  for (;;) {
    p.completions++
    const name = p.completions > 1 ? "$c_" + (p.completions - 1) : "$c"
    if (!p.names.words.has(name)) return name
  }
}

export const selfPrefix = (p: Projector, block: ts.Node): string => usesThis(p, block) ? "{ self: this }, " : ""

export function generatorOpen(p: Projector, block: ts.Block): string {
  let open = helperRef("$gen") + "(" + selfPrefix(p, block) + "function* () "
  if (holdsScope(p, regionStatements(p, block))) open = helperRef("$scopedBody") + "(" + open
  return open
}

export function generatorClose(p: Projector, block: ts.Block): string {
  return holdsScope(p, regionStatements(p, block)) ? "))" : ")"
}

/** A block's statements as the parser gives them (an interruption block's marker is not one here). */
const regionStatements = (_p: Projector, block: ts.Block): readonly ts.Statement[] => block.statements

/** canCompleteNormally, from syntax; it errs toward true. */
export function canCompleteNormally(p: Projector, statements: readonly ts.Statement[]): boolean {
  return statements.every(s => completes(p, s))
}

function completes(p: Projector, statement: ts.Statement): boolean {
  const t = p.t
  if (p.completions_.has(statement)) return false
  if (t.isReturnStatement(statement) || t.isThrowStatement(statement) || t.isBreakStatement(statement) || t.isContinueStatement(statement)) return false
  if (t.isBlock(statement)) return canCompleteNormally(p, statement.statements)
  if (t.isIfStatement(statement)) return !statement.elseStatement || completes(p, statement.thenStatement) || completes(p, statement.elseStatement)
  if (t.isTryStatement(statement)) {
    let normal = completes(p, statement.tryBlock)
    if (statement.catchClause) normal = normal || completes(p, statement.catchClause.block)
    return normal && (!statement.finallyBlock || completes(p, statement.finallyBlock))
  }
  if (t.isSwitchStatement(statement)) {
    const clauses = statement.caseBlock.clauses
    let hasDefault = false, fallsThrough = true
    for (let i = clauses.length - 1; i >= 0; i--) {
      const clause = clauses[i]
      hasDefault = hasDefault || t.isDefaultClause(clause)
      if (breaksSwitch(p, clause)) return true
      fallsThrough = canCompleteNormally(p, clause.statements) && fallsThrough
      if (fallsThrough) return true
    }
    return !hasDefault
  }
  return true
}

function breaksSwitch(p: Projector, node: ts.Node): boolean {
  const t = p.t
  if (t.isFunctionLike(node) || t.isIterationStatement(node, false) || t.isSwitchStatement(node)) return false
  if (t.isBreakStatement(node)) return !node.label
  return !!t.forEachChild(node, n => breaksSwitch(p, n) || undefined)
}

/** The interruption word of a block (maskWord), or "". */
export function maskWord(p: Projector, node: ts.Node): string {
  if (!p.t.isBlock(node)) return ""
  return p.reading.masks.get(p.tokenStart(node))?.word ?? ""
}

/** The position the parser gives a block: an interruption block starts at its word. */
export function blockStart(p: Projector, node: ts.Node): number {
  const start = p.tokenStart(node)
  return p.t.isBlock(node) ? p.reading.masks.get(start)?.at ?? start : start
}

/** maskBlock: `uninterruptible { body }` runs as `uninterruptible(program)` (D179, D180). */
export function maskBlock(p: Projector, node: ts.Block, word: string, e: Env): void {
  const start = blockStart(p, node)
  const brace = skipTrivia(p.text, start + word.length)
  const closing = node.end - 1
  if (!p.text.startsWith(word, start) || brace >= p.text.length || p.text[brace] !== "{" || p.text[closing] !== "}") {
    p.unprojectedAt(start, node.end)
    return
  }
  const r = newRegion(isTailRegion(p, node, e), !!node.parent && p.t.isLabeledStatement(node.parent))
  const name = freshCompletion(p)
  const body = node.statements
  p.visitList(body, regionEnv(r, e))
  const normal = canCompleteNormally(p, body)
  if (normal && r.jumps.length && !r.tail) p.plan.markText("record", "whole", closing, closing, "; return " + helperRef("$end") + " ")
  p.plan.markText("region", "open", start, brace, openRegion(r, name) + p.names.prelude(word) + "(" + generatorOpen(p, node))
  p.plan.markText("region", "close", node.end, node.end, generatorClose(p, node) + ")")
  p.plan.markText("dispatch", "whole", node.end, node.end, dispatch(p, r, name, normal, e))
}

/** scopeBlock: a block holding a fork it owns runs under $scopedBody, its Scope ending with it. */
export function scopeBlock(p: Projector, node: ts.Block, e: Env): void {
  const start = p.tokenStart(node)
  const closing = node.end - 1
  if (start >= p.text.length || p.text[start] !== "{" || p.text[closing] !== "}") { p.visitList(node.statements, e); return }
  const r = newRegion(isTailRegion(p, node, e), !!node.parent && p.t.isLabeledStatement(node.parent))
  const name = freshCompletion(p)
  const opening = p.plan.reserve("scopeRegion", "open", start, start)
  p.visitList(node.statements, regionEnv(r, e))
  const normal = canCompleteNormally(p, node.statements)
  if (normal && r.jumps.length && !r.tail) p.plan.markText("record", "whole", closing, closing, "; return " + helperRef("$end") + " ")
  p.plan.edits[opening].text = openRegion(r, name) + helperRef("$scopedBody") + "(" + helperRef("$gen") + "(" + selfPrefix(p, node) + "function* () "
  p.plan.markText("scopeRegion", "close", node.end, node.end, "))")
  p.plan.markText("dispatch", "whole", node.end, node.end, dispatch(p, r, name, normal, e))
}

/** scopeStatement: a scope region that stands as a loop's, label's or condition's one statement gets braces. */
export function scopeStatement(p: Projector, node: ts.Block, e: Env): void {
  const t = p.t
  const parent = node.parent
  const embedded = !(parent && (t.isBlock(parent) || t.isSourceFile(parent) || t.isCaseClause(parent) || t.isDefaultClause(parent) || t.isModuleBlock(parent)))
  if (embedded) p.plan.insert(p.tokenStart(node), "{ ")
  scopeBlock(p, node, e)
  if (embedded) p.plan.insert(node.end, " }")
}

/** scopeLoopStatement: a loop body without braces that owns a fork, as one iteration's region (D408). */
export function scopeLoopStatement(p: Projector, node: ts.Statement, e: Env): void {
  const start = p.tokenStart(node)
  const r = newRegion(isTailRegion(p, node, e), false)
  const name = freshCompletion(p)
  p.plan.insert(start, "{ ")
  const opening = p.plan.reserve("scopeRegion", "open", start, start)
  const saved = p.loopRegion
  p.loopRegion = node
  p.visitList([node], regionEnv(r, e))
  p.loopRegion = saved
  const normal = canCompleteNormally(p, [node])
  if (normal && r.jumps.length && !r.tail) p.plan.markText("record", "whole", node.end, node.end, "; return " + helperRef("$end") + " ")
  p.plan.edits[opening].text = openRegion(r, name) + helperRef("$scopedBody") + "(" + helperRef("$gen") + "(" + selfPrefix(p, node) + "function* () { "
  p.plan.markText("scopeRegion", "close", node.end, node.end, " }))")
  p.plan.markText("dispatch", "whole", node.end, node.end, dispatch(p, r, name, normal, e))
  p.plan.insert(node.end, " }")
}

/** A loop body that is not a block and owns a fork. */
export function isLoopStatementRegion(p: Projector, node: ts.Node): boolean {
  const t = p.t
  const parent = node.parent
  return !t.isBlock(node) && !!parent && t.isIterationStatement(parent, false) && (parent as ts.IterationStatement).statement === node &&
    holdsScopeFrom(p, node, node)
}

/** holdsScope: a region's statements hold a prelude fork call the region owns (D408). */
export function holdsScope(p: Projector, statements: readonly ts.Node[]): boolean {
  return statements.some(s => holdsScopeFrom(p, s, undefined))
}

export function holdsScopeFrom(p: Projector, node: ts.Node, root: ts.Node | undefined): boolean {
  const t = p.t
  let found = false
  const visit = (n: ts.Node): boolean => {
    if (found) return true
    if (t.isFunctionLike(n) && !p.isRegionTransparent(n) || t.isClassLike(n) || n !== root && ownsForks(p, n)) return false
    if (t.isCallExpression(n) || t.isVoidExpression(n)) {
      if (p.isPreludeForkCall(n)) { found = true; return true }
    }
    return !!t.forEachChild(n, visit)
  }
  return visit(node)
}

/** ownsForks: a loop body, a try/catch block, or an interruption block is a region of its own. */
export function ownsForks(p: Projector, node: ts.Node): boolean {
  const t = p.t
  const parent = node.parent
  if (!parent) return false
  if (t.isIterationStatement(parent, false)) return (parent as ts.IterationStatement).statement === node
  if (isProvideBlock(p, node)) return true
  if (!t.isBlock(node)) return false
  if (t.isTryStatement(parent) || t.isCatchClause(parent)) return true
  return maskWord(p, node) !== ""
}
