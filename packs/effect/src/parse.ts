// Parsing VibeLang text with stock TypeScript. A do expression (VIP-2) has no TypeScript stand-in of its own
// length, so its region reads as a placeholder (`_` and spaces) and its block is parsed in a frame of its own,
// `x=(()=>{ … })()` at the block's own offsets; the frame's call replaces the placeholder in the tree, its range
// widened to the do expression's, as the fork parser writes `(() => block)()` (vibelang_blocks.go).
import type { ts } from "vibelang-lang-mapper"
import { parseFile, type SourceToken } from "./source.ts"

/** A do expression: the keyword, its block's brace, and the block's end. */
export interface DoRegion {
  readonly at: number
  readonly open: number
  readonly end: number
}

/** The do expressions of the source: `do {` whose block no `while` follows (that is a do statement). */
export function doRegions(t: typeof ts, tokens: readonly SourceToken[]): DoRegion[] {
  const K = t.SyntaxKind
  const out: DoRegion[] = []
  for (let i = 0; i + 1 < tokens.length; i++) {
    const token = tokens[i], brace = tokens[i + 1]
    if (token.kind !== K.DoKeyword || brace.kind !== K.OpenBraceToken || brace.match < 0) continue
    const prev = tokens[i - 1]
    if (prev && (prev.kind === K.DotToken || prev.kind === K.QuestionDotToken)) continue
    const after = tokens[brace.match + 1]
    if (after?.kind === K.WhileKeyword) continue
    out.push({ at: token.start, open: brace.start, end: tokens[brace.match].end })
  }
  return out
}

const PREFIX = "x=(()=>"

/** The calls that stand for do expressions in a tree parseVibe built, by the do keyword's position. */
export type DoCalls = Map<number, ts.CallExpression>

/** Parses text with each do expression read from its own frame. */
export function parseVibe(t: typeof ts, text: string, dos: readonly DoRegion[], jsx: boolean, calls?: DoCalls): ts.SourceFile {
  const outer: DoRegion[] = []
  let reach = -1
  for (const r of [...dos].sort((a, b) => a.at - b.at)) {
    if (r.at < reach || r.end > text.length || r.open < PREFIX.length || !text.startsWith("do", r.at)) continue
    outer.push(r)
    reach = r.end
  }
  let main = text
  for (const r of outer) main = main.slice(0, r.at) + "_" + main.slice(r.at + 1, r.end).replace(/[^\r\n]/g, " ") + main.slice(r.end)
  const file = parseFile(t, main, jsx)
  if (!outer.length) return file
  const placeholders = new Map<number, ts.Identifier>()
  // A node whose leading trivia starts after a placeholder starts after its do expression.
  const follows = new Map<number, ts.Node[]>(outer.map(r => [r.at + 1, []]))
  const find = (node: ts.Node): void => {
    if (t.isIdentifier(node) && node.text === "_" && node.end - 1 >= 0) {
      const start = node.end - 1
      if (outer.some(r => r.at === start)) placeholders.set(start, node)
    }
    follows.get(node.pos)?.push(node)
    t.forEachChild(node, find)
  }
  find(file)
  for (const r of outer) {
    const placeholder = placeholders.get(r.at)
    if (!placeholder) continue
    const inner = dos.filter(d => d.at > r.at && d.end <= r.end)
    const frameText = " ".repeat(r.open - PREFIX.length) + PREFIX + text.slice(r.open, r.end) + ")()"
    const frame = parseVibe(t, frameText, inner, jsx, calls)
    const statement = frame.statements[0]
    if (!statement || !t.isExpressionStatement(statement) || !t.isBinaryExpression(statement.expression)) continue
    const call = statement.expression.right
    if (!t.isCallExpression(call) || !t.isParenthesizedExpression(call.expression) || !t.isArrowFunction(call.expression.expression) || !t.isBlock(call.expression.expression.body)) continue
    const paren = call.expression, arrow = call.expression.expression
    set(call, "pos", placeholder.pos); set(call, "end", r.end)
    set(paren, "pos", r.at); set(paren, "end", r.end)
    set(arrow, "pos", r.at); set(arrow, "end", r.end)
    set(call.arguments, "pos", r.end); set(call.arguments, "end", r.end)
    replaceChild(placeholder.parent, placeholder, call)
    for (const n of follows.get(r.at + 1) ?? []) if (n !== placeholder) set(n, "pos", r.end)
    // Nodes that ended with the placeholder end with the do expression.
    for (let n: ts.Node | undefined = placeholder.parent; n && n.end === placeholder.end; n = n.parent) set(n, "end", r.end)
    set(call, "parent", placeholder.parent)
    calls?.set(r.at, call)
  }
  return file
}

function set(target: object, key: string, value: unknown): void {
  Object.defineProperty(target, key, { value, writable: true, configurable: true, enumerable: true })
}

/** Replaces child under parent, wherever parent holds it (a property or a node array). */
function replaceChild(parent: ts.Node, child: ts.Node, replacement: ts.Node): void {
  const record = parent as unknown as Record<string, unknown>
  for (const key of Object.keys(record)) {
    if (key === "parent") continue
    const value = record[key]
    if (value === child) { set(parent, key, replacement); return }
    if (Array.isArray(value)) {
      const index = value.indexOf(child)
      if (index >= 0) { (value as unknown[])[index] = replacement; return }
    }
  }
}

/** Parses the expression at [start, end) of text on its own, at its own offsets (`x=` before it). */
export function parseExpressionAt(t: typeof ts, text: string, start: number, end: number, dos: readonly DoRegion[], jsx: boolean,
  calls?: DoCalls): ts.Expression | undefined {
  if (start < 3) return undefined
  // Parenthesized, so a comma list is one expression, as in a call's argument list.
  const frame = " ".repeat(start - 3) + "x=(" + text.slice(start, end) + ");"
  const file = parseVibe(t, frame, dos.filter(d => d.at >= start && d.end <= end), jsx, calls)
  const statement = file.statements[0]
  const right = statement && t.isExpressionStatement(statement) && t.isBinaryExpression(statement.expression) ? statement.expression.right : undefined
  return right && t.isParenthesizedExpression(right) ? right.expression : undefined
}
