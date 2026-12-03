// The executable rendering of the plan's each operations as internal iteration (render_exec.go lowerLoops, D26). A
// loop's body becomes a callback that returns the same completions as a checking region; $iterate adapts those to
// the runtime's for-of protocol, which preserves early exit, producer cleanup, and one element per pull instead of
// first collecting the entire Stream. Ordinary iterable loops use the same protocol, since syntax cannot tell which
// value a call returns.
import type { ts } from "vibelang-lang-mapper"
import { helperRef, type Edit } from "../plan.ts"
import { freshCompletion, holdsScope, isLoopStatementRegion, ownsForks, selfPrefix } from "../regions.ts"
import type { ExecLowering } from "./lowering.ts"
import { execText } from "./render.ts"

type JumpWord = "break" | "continue"
interface LoopJump { readonly kind: JumpWord; readonly label: string }

const jumpKind = (j: LoopJump): string => j.kind + ":" + j.label

/** A source jump's target before loop callbacks add function boundaries, so only jumps that leave one become records. */
function jumpTarget(t: typeof ts, n: ts.BreakOrContinueStatement): ts.Node | undefined {
  if (n.label) return labeledTarget(t, n, n.label.text)
  for (let p = n.parent; p && !t.isFunctionLike(p); p = p.parent) {
    if (t.isIterationStatement(p, false) || t.isBreakStatement(n) && t.isSwitchStatement(p)) return p
  }
  return undefined
}

/** A written label resolved lexically; a loop's label names the iteration itself. */
function labeledTarget(t: typeof ts, n: ts.Node, label: string): ts.Node | undefined {
  for (let p = n.parent; p && !t.isFunctionLike(p); p = p.parent) {
    if (t.isLabeledStatement(p) && p.label.text === label) return p.statement
  }
  return undefined
}

/** The declaration's text with its executable edits, when it moves from the loop head into the generator (VIP-20). */
function moveLoopBinding(l: ExecLowering, node: ts.Node, anchor: number): string {
  const p = l.p
  const start = p.tokenStart(node), end = node.end
  const inside = l.edits.map((e, i) => [e, i] as const).filter(([e]) => e.pos >= start && e.end <= end)
  const sorted = [...inside].sort((a, b) => a[0].pos - b[0].pos)
  let out = "", cursor = start
  for (const [e] of sorted) {
    if (e.pos < cursor) { p.unprojected(node); return p.text.slice(start, end) }
    out += p.text.slice(cursor, e.pos) + (execText(e) ?? "")
    cursor = e.end
  }
  out += p.text.slice(cursor, end)
  for (const [, i] of inside) l.edits[i] = { ...l.edits[i], kind: "syntax", part: "whole", text: "", pos: anchor, end: anchor, moved: false, atom: false }
  return out
}

export function lowerLoops(l: ExecLowering): void {
  const { p, t } = l
  const each = new Map<string, { open: number; close: number }>()
  for (const s of l.spansOf("each")) each.set(`${l.edits[s.open].pos}:${l.edits[s.close].pos}`, s)
  const rewritten = new Set<ts.Node>()
  const visit = (n: ts.Node): void => {
    t.forEachChild(n, visit)
    if (t.isForOfStatement(n)) lowerLoop(l, n, each, rewritten)
  }
  visit(p.file)
}

function lowerLoop(l: ExecLowering, n: ts.ForOfStatement, each: ReadonlyMap<string, { open: number; close: number }>, rewritten: Set<ts.Node>): void {
  const { p, t } = l
  const init = n.initializer
  // A partially written loop can have a declaration list with no binding; leave it for diagnostics.
  if (t.isVariableDeclarationList(init) && !init.declarations.length) { p.unprojected(n); return }
  const s = each.get(`${p.tokenStart(n.expression)}:${n.expression.end}`)
  if (!s) return
  const stream = l.edits[s.open].arg === "stream"
  l.set(s.open, "")
  l.set(s.close, "")
  let start = p.tokenStart(n)
  let label = ""
  if (t.isLabeledStatement(n.parent)) { label = n.parent.label.text; start = p.tokenStart(n.parent) }
  if (stream) {
    l.edits.forEach((e, i) => {
      if (e.kind === "witness" && e.pos === p.tokenStart(n) + "for".length && e.end === p.tokenStart(init)) l.edits[i] = { ...e, kind: "syntax", text: "", pos: start, end: start }
    })
  }
  const value = l.freshWord("$item")
  const completion = freshCompletion(p)
  const bindingText = stream ? moveLoopBinding(l, init, start) : p.text.slice(p.tokenStart(init), init.end)
  let binding = bindingText + " = " + value + "; "
  const using = t.isVariableDeclarationList(init) && (init.flags & t.NodeFlags.Using) !== 0
  let hoist = ""
  if (t.isVariableDeclarationList(init)) {
    const name = init.declarations[0].name
    const nameText = p.text.slice(p.tokenStart(name), name.end)
    if (using) binding = "const " + nameText + " = (yield* " + helperRef("$acquire") + "(" + helperRef("$scope") + ", " + value + ")); "
    else if ((init.flags & t.NodeFlags.BlockScoped) === 0) { hoist = "var " + nameText + "; "; binding = nameText + " = " + value + "; " }
  }
  const helper = stream ? "$iterateStream" : "$iterate"
  l.replace(start, p.tokenStart(n.expression), "{ " + hoist + "const " + completion + " = yield* " + helperRef(helper) + "(")
  let callback = ", (" + value + ") => "
  if (using) callback += helperRef("$region") + "((" + helperRef("$scope") + ") => "
  callback += helperRef("$gen") + "(" + selfPrefix(p, n) + "function* () { " + binding
  l.replace(n.expression.end, p.tokenStart(n.statement), callback)
  let closing = "; return " + helperRef("$end") + "; })"
  if (using) closing += ")"
  closing += ", " + JSON.stringify(label) + "); if (" + helperRef("$returned") + "(" + completion + ")) return " + completion + "; "
  const escapes: LoopJump[] = []
  const jumps = (c: ts.Node): void => {
    if (t.isFunctionLike(c) || t.isClassLike(c)) return
    if (t.isBreakStatement(c) || t.isContinueStatement(c)) {
      let target = jumpTarget(t, c)
      if (stream) while (target && t.isLabeledStatement(target)) target = target.statement
      if (target && (target === n || target.pos < n.pos || target.end > n.end)) {
        const j: LoopJump = { kind: t.isBreakStatement(c) ? "break" : "continue", label: c.label?.text ?? "" }
        if (target !== n && !escapes.some(x => x.kind === j.kind && x.label === j.label)) escapes.push(j)
        // Checking regions dispatch in the original loop's frame. That frame is now this callback, so their jumps
        // crossing it must return the completion too.
        const action = (j.kind + " " + j.label).trim()
        l.edits.forEach((e: Edit, i) => {
          if (e.kind !== "dispatch" || e.pos < p.tokenStart(n.statement) || e.pos > n.statement.end) return
          let text = e.text
          for (const prefix of ["; ", ") "]) {
            const from = prefix + action, to = prefix + "return " + helperRef("$jump") + "(" + JSON.stringify(jumpKind(j)) + ")"
            if (text.endsWith(from)) text = text.slice(0, -from.length) + to
            text = text.split(from + ";").join(to + ";")
          }
          l.edits[i].text = text
        })
        if (!rewritten.has(c)) {
          // A checking region may already have recorded this jump.
          const recorded = l.edits.some(e => e.pos === p.tokenStart(c) && e.end === c.end)
          if (!recorded) l.replace(p.tokenStart(c), c.end, "return " + helperRef("$jump") + "(" + JSON.stringify(jumpKind(j)) + ");")
          rewritten.add(c)
        }
      }
    }
    t.forEachChild(c, jumps)
  }
  jumps(n.statement)
  for (const j of escapes) {
    let action = (j.kind + " " + j.label).trim()
    const target = labeledTarget(t, n, j.label)
    const record = "return " + helperRef("$jump") + "(" + JSON.stringify(jumpKind(j)) + ")"
    if (target && t.isForOfStatement(target)) action = record
    for (let parent = n.parent; parent && parent !== target; parent = parent.parent) {
      if (t.isForOfStatement(parent) || t.isTryStatement(parent) ||
        t.isBlock(parent) && parent.parent && !t.isFunctionLike(parent.parent) && ownsForks(p, parent) && holdsScope(p, parent.statements) ||
        isLoopStatementRegion(p, parent)) { action = record; break }
    }
    closing += "if (" + helperRef("$jumped") + "(" + completion + ", " + JSON.stringify(jumpKind(j)) + ")) " + action + "; "
  }
  l.insert(n.end, closing + "}")
}
