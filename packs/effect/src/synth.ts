// Synthesized forms (vibelangmapper synth.go): a form the parser writes as TypeScript that is not its source text,
// such as a do expression's `(() => { … return value })()`, prints from its parts. Source subtrees are walked in
// place with every other rule; the text between them is synthesized; a source subtree out of order is copied.
import type { ts } from "vibelang-lang-mapper"
import type { EditKind, Part } from "./plan.ts"
import { helperRef } from "./plan.ts"
import { newEffectEnv, type Env, type Projector, type Target } from "./projector.ts"
import { addJump, lands, regionOf, type Jump } from "./regions.ts"
import { isProvideBlock } from "./provide.ts"

export interface Chunk {
  kind: EditKind
  part: Part
  text: string
  node?: ts.Node
  env?: Env
  targets?: Target[]
}

export class Printer {
  readonly p: Projector
  readonly chunks: Chunk[] = []
  constructor(p: Projector) { this.p = p }

  write(text: string): void { this.chunks.push({ kind: "syntax", part: "whole", text }) }
  mark(kind: EditKind, part: Part, text: string): void { this.chunks.push({ kind, part, text }) }
  walk(n: ts.Node, e: Env): void {
    this.chunks.push({ kind: "syntax", part: "whole", text: "", node: n, env: e, ...e.frame ? { targets: [...e.frame.targets] } : {} })
  }

  list(nodes: readonly ts.Node[], separator: string, e: Env): void {
    nodes.forEach((n, i) => { if (i > 0) this.write(separator); this.node(n, e) })
  }

  node(n: ts.Node | undefined, e: Env): void {
    const p = this.p, t = p.t, K = t.SyntaxKind
    if (!n) return
    if (p.isSpannedForm(n) || isProvideBlock(p, n) || p.maskWordOf(n) !== "" || p.isScopeRegion(n, e) || isWrittenLambda(p, n) || isSource(p, n) ||
      t.isCallExpression(n) && !p.doCallAt(n) && isSource(p, n.expression)) {
      this.walk(n, e)
      return
    }
    if (t.isIdentifier(n)) { this.write(n.text); return }
    if (t.isStringLiteral(n)) { this.write(JSON.stringify(n.text)); return }
    if (t.isNumericLiteral(n) || t.isBigIntLiteral(n)) { this.write(n.text); return }
    switch (n.kind) {
      case K.TrueKeyword: this.write("true"); return
      case K.FalseKeyword: this.write("false"); return
      case K.NullKeyword: this.write("null"); return
      case K.ThisKeyword: this.write("this"); return
      case K.UndefinedKeyword: this.write("undefined"); return
    }
    if (t.isAsExpression(n) || t.isSatisfiesExpression(n)) { this.walk(n, e); return }
    if (t.isPropertyAccessExpression(n)) {
      this.node(n.expression, e)
      this.write(n.questionDotToken ? "?." : ".")
      this.write(n.name.text)
      return
    }
    if (t.isElementAccessExpression(n)) {
      this.node(n.expression, e); this.write("["); this.node(n.argumentExpression, e); this.write("]")
      return
    }
    if (t.isCallExpression(n)) {
      if (this.invokedBlock(n, e)) return
      this.node(n.expression, e); this.write("("); this.list(n.arguments, ", ", e); this.write(")")
      return
    }
    if (t.isBinaryExpression(n)) {
      this.node(n.left, e); this.write(" " + t.tokenToString(n.operatorToken.kind) + " "); this.node(n.right, e)
      return
    }
    if (t.isPrefixUnaryExpression(n)) { this.write(t.tokenToString(n.operator) ?? ""); this.node(n.operand, e); return }
    if (t.isTypeOfExpression(n)) { this.write("typeof "); this.node(n.expression, e); return }
    if (t.isParenthesizedExpression(n)) { this.write("("); this.node(n.expression, e); this.write(")"); return }
    if (t.isConditionalExpression(n)) {
      this.node(n.condition, e); this.write(" ? "); this.node(n.whenTrue, e); this.write(" : "); this.node(n.whenFalse, e)
      return
    }
    if (t.isArrayLiteralExpression(n)) { this.write("["); this.list(n.elements, ", ", e); this.write("]"); return }
    if (t.isSpreadElement(n)) { this.write("..."); this.node(n.expression, e); return }
    if (t.isArrowFunction(n)) {
      this.write("("); this.list(n.parameters, ", ", e); this.write(") => ")
      this.node(n.body, {})
      return
    }
    if (t.isParameter(n)) { this.node(n.name, e); return }
    if (t.isBlock(n)) { this.write("{ "); this.blockContents(n.statements, e); this.write("}"); return }
    if (isStatement(t, n)) { this.statement(n as ts.Statement, e); return }
    this.walk(n, e)
  }

  blockContents(statements: readonly ts.Statement[], e: Env): void {
    for (const statement of statements) this.statement(statement, e)
  }

  statement(n: ts.Statement, e: Env): void {
    const p = this.p, t = p.t
    if (p.completions_.has(n) && t.isExpressionStatement(n)) { this.returnValue(n.expression, e); return }
    if (p.completions_.has(n) && t.isForOfStatement(n)) { this.write("return "); this.walk(n, e); this.write("; "); return }
    if (isSource(p, n) || t.isForOfStatement(n) && p.reading.loops.get(p.tokenStart(n))?.kind === "concurrent" ||
      isProvideBlock(p, n) || p.maskWordOf(n) !== "" || p.isScopeRegion(n, e)) {
      this.walk(n, e)
      this.write("; ")
      return
    }
    if (t.isBlock(n)) { this.node(n, e); this.write(" "); return }
    if (t.isIfStatement(n)) {
      this.write("if ("); this.node(n.expression, e); this.write(") ")
      this.statement(n.thenStatement, e)
      if (n.elseStatement) { this.write("else "); this.statement(n.elseStatement, e) }
      return
    }
    if (t.isReturnStatement(n)) { this.returnValue(n.expression, e); return }
    if (t.isThrowStatement(n)) {
      if (e.effect) { this.write("return yield* " + p.names.prelude("Effect") + ".fail("); this.node(n.expression, e); this.write("); ") }
      else { this.write("throw "); this.node(n.expression, e); this.write("; ") }
      return
    }
    if (t.isExpressionStatement(n)) { this.node(n.expression, e); this.write("; "); return }
    if (t.isVariableStatement(n)) { this.variableList(n.declarationList, e); this.write("; "); return }
    if (t.isLabeledStatement(n)) {
      this.write(n.label.text + ": ")
      if (e.effect) {
        e.frame!.targets.push({ label: n.label.text, loop: false })
        this.statement(n.statement, e)
        e.frame!.targets.pop()
      } else this.statement(n.statement, e)
      return
    }
    if (t.isBreakStatement(n) || t.isContinueStatement(n)) { this.jump(n, e); return }
    if (t.isForStatement(n)) {
      this.write("for (")
      if (n.initializer) {
        if (t.isVariableDeclarationList(n.initializer)) this.variableList(n.initializer, e)
        else this.node(n.initializer, e)
      }
      this.write("; ")
      if (n.condition) this.node(n.condition, e)
      this.write("; ")
      if (n.incrementor) this.node(n.incrementor, e)
      this.write(") ")
      this.loopBody(n.statement, e)
      return
    }
    if (t.isWhileStatement(n)) {
      this.write("while ("); this.node(n.expression, e); this.write(") ")
      this.loopBody(n.statement, e)
      return
    }
    this.walk(n, e)
    this.write("; ")
  }

  private loopBody(body: ts.Statement, e: Env): void {
    if (e.effect) {
      e.frame!.targets.push({ label: "", loop: true })
      this.statement(body, e)
      e.frame!.targets.pop()
    } else this.statement(body, e)
  }

  variableList(list: ts.VariableDeclarationList, e: Env): void {
    const t = this.p.t
    this.write(list.flags & t.NodeFlags.Const ? "const " : list.flags & t.NodeFlags.Let ? "let " : "var ")
    list.declarations.forEach((declaration, i) => {
      if (i > 0) this.write(", ")
      this.node(declaration.name, e)
      if (declaration.initializer) { this.write(" = "); this.node(declaration.initializer, e) }
    })
  }

  /** A return the parser wrote (a do expression's completion): boxed in a region's block. */
  returnValue(expression: ts.Expression | undefined, e: Env): void {
    if (e.effect && e.frame?.region) {
      addJump(regionOf(e.frame)!, { kind: "return", label: "" })
      if (!expression) { this.write("return; "); return }
      this.mark("record", "open", "return " + helperRef("$box") + "(")
      this.node(expression, e)
      this.mark("record", "close", "); ")
      return
    }
    this.write("return ")
    if (expression) this.node(expression, e)
    this.write("; ")
  }

  jump(n: ts.BreakOrContinueStatement, e: Env): void {
    const t = this.p.t
    const j: Jump = { kind: t.isBreakStatement(n) ? "break" : "continue", label: n.label?.text ?? "" }
    if (e.effect && e.frame?.region && !lands(e.frame, j)) {
      addJump(regionOf(e.frame)!, j)
      this.mark("record", "whole", "return " + helperRef("$jump") + "(" + JSON.stringify((j.kind === "break" ? "break:" : "continue:") + j.label) + "); ")
      return
    }
    this.write(j.kind + (j.label ? " " + j.label : "") + "; ")
  }

  /** (() => { … })(), a do expression's function: run where it stands in an Effect body. */
  invokedBlock(n: ts.CallExpression, e: Env): boolean {
    const t = this.p.t
    const callee = n.expression
    if (n.arguments.length || !t.isParenthesizedExpression(callee)) return false
    const arrow = callee.expression
    if (!t.isArrowFunction(arrow) || arrow.parameters.length || !t.isBlock(arrow.body)) return false
    if (!e.effect) {
      this.write("(() => ")
      this.node(arrow.body, {})
      this.write(")()")
      return true
    }
    this.mark("run", "open", "")
    this.mark("program", "open", "")
    this.node(arrow.body, newEffectEnv())
    this.mark("program", "close", "")
    this.mark("run", "close", "")
    return true
  }
}

function isStatement(t: typeof ts, n: ts.Node): boolean {
  return n.kind >= t.SyntaxKind.FirstStatement && n.kind <= t.SyntaxKind.LastStatement || t.isBlock(n) || t.isVariableStatement(n) ||
    t.isEmptyStatement(n) || t.isExpressionStatement(n) || t.isFunctionDeclaration(n) || t.isClassDeclaration(n)
}

/** An arrow the source writes, whose => is source text. */
function isWrittenLambda(p: Projector, n: ts.Node): boolean {
  const t = p.t
  if (!t.isArrowFunction(n) || p.doArrow(n)) return false
  const arrow = p.tokenStart(n.equalsGreaterThanToken)
  return arrow >= p.tokenStart(n) && arrow < n.end && p.text.startsWith("=>", arrow)
}

/** p.synthesized: prints node, standing for [start, end), as edits. */
export function synthesized(p: Projector, node: ts.Node, start: number, end: number, e: Env): void {
  const w = new Printer(p)
  w.node(node, e)
  synthesizedChunks(p, node, w.chunks, start, end)
}

export function synthesizedChunks(p: Projector, node: ts.Node, chunks: readonly Chunk[], start: number, end: number): void {
  let cursor = start
  let pending: Chunk[] = []
  const flush = (to: number): void => {
    pending.forEach((c, i) => p.plan.markText(c.kind, c.part, i === 0 ? cursor : to, to, c.text))
    if (!pending.length && to > cursor) p.plan.replace(cursor, to, "")
    pending = []
  }
  for (const c of chunks) {
    if (!c.node) { pending.push(c); continue }
    // An interruption block's lowering starts at its word, before the block's brace.
    const mask = p.t.isBlock(c.node) ? p.reading.masks.get(p.tokenStart(c.node)) : undefined
    const s = mask ? mask.at : p.tokenStart(c.node)
    if (s >= cursor && c.node.end <= end && c.node !== node) {
      flush(s)
      const f = c.env?.frame
      if (f) {
        const outer = f.targets
        f.targets = c.targets ?? []
        p.visit(c.node, c.env!)
        f.targets = outer
      } else p.visit(c.node, c.env ?? {})
      cursor = c.node.end
      continue
    }
    pending.push({ kind: "syntax", part: "whole", text: p.text.slice(s, c.node.end) })
  }
  flush(end)
}

/** isSource: a node the parser made from its own text, whose descendants are too. */
export function isSource(p: Projector, n: ts.Node): boolean {
  const known = p.sources.get(n)
  if (known !== undefined) return known
  const result = checkSource(p, n)
  p.sources.set(n, result)
  return result
}

function checkSource(p: Projector, n: ts.Node): boolean {
  const t = p.t, K = t.SyntaxKind
  // An interruption block holds the parser's marker call first (vibelang_blocks.go): it is never source text.
  if (n.end <= n.pos || p.isSynthesizedNode(n) || p.maskWordOf(n) !== "") return false
  const start = p.tokenStart(n)
  if (start >= n.end || start > p.text.length) return false
  const at = (word: string): boolean => p.text.startsWith(word, start)
  const first = (child: ts.Node | undefined): boolean => !!child && p.tokenStart(child) === start
  switch (n.kind) {
    case K.Identifier: if (p.text.slice(start, n.end) !== (n as ts.Identifier).text) return false; break
    case K.StringLiteral: if (!at("\"") && !at("'")) return false; break
    case K.Block: case K.ObjectLiteralExpression: if (!at("{")) return false; break
    case K.ParenthesizedExpression: if (!at("(")) return false; break
    case K.ArrayLiteralExpression: if (!at("[")) return false; break
    case K.ReturnStatement: if (!at("return")) return false; break
    case K.IfStatement: if (!at("if")) return false; break
    case K.WhileStatement: if (!at("while")) return false; break
    case K.BreakStatement: if (!at("break")) return false; break
    case K.ContinueStatement: if (!at("continue")) return false; break
    case K.ThrowStatement: if (!at("throw")) return false; break
    case K.ForStatement: case K.ForOfStatement: case K.ForInStatement: if (!at("for")) return false; break
    case K.DoStatement: if (!at("do")) return false; break
    case K.SwitchStatement: if (!at("switch")) return false; break
    case K.TryStatement: if (!at("try")) return false; break
    case K.VariableStatement:
      if (!["const", "let", "var", "using", "await", "export", "declare"].some(at)) return false
      break
    case K.ExpressionStatement: if (!first((n as ts.ExpressionStatement).expression)) return false; break
    case K.CallExpression: case K.PropertyAccessExpression: case K.ElementAccessExpression:
      if (!first((n as ts.CallExpression).expression)) return false
      break
    case K.BinaryExpression: if (!first((n as ts.BinaryExpression).left)) return false; break
  }
  let ok = true
  let previous = n.pos
  t.forEachChild(n, child => {
    if (!ok) return true
    if (child.pos < previous || child.end > n.end || !isSource(p, child)) { ok = false; return true }
    previous = child.end
    return undefined
  })
  return ok
}
