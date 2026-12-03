// The fork parser's throw-expression lookahead (parser/vibelang_throw_lookahead.go, VIP-41, the TC39 proposal):
// a ThrowExpressionInvalidPunctuator right after a throw expression's operand is EK1010, reported at the throw
// expression, unless a line break precedes a token that can start a statement (automatic semicolon insertion).
import type { ts } from "vibelang-lang-mapper"
import type { Projector } from "./projector.ts"
import { skipTrivia } from "./source.ts"

/** The invalid punctuators, longest first, as the scanner forms them (>= and friends rescanned). */
const INVALID = [">>>=", "&&=", "||=", "??=", "**=", "<<=", ">>=", ">>>", "===", "!==", "**", "<<", ">>", "<=", ">=", "==", "!=",
  "&&", "||", "??", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", ",", "<", ">", "+", "-", "*", "/", "%", "&", "|", "^", "=", "?"]
/** Punctuators a statement or class member may start with (throwInvalidPunctuatorCanFollowASI). */
const ASI = new Set(["+", "-", "/", "/=", "<", "*"])
const message = (operand: string, token: string): string =>
  `A throw expression can't be followed by ${token}: write throw (…) to throw the whole expression, or (throw ${operand}) to throw only ${operand}.`

export function checkThrowLookahead(p: Projector): void {
  const t = p.t
  const visit = (node: ts.Node): void => {
    if (t.isVoidExpression(node) && p.reading.throws.has(p.tokenStart(node))) report(p, node)
    t.forEachChild(node, visit)
  }
  t.forEachChild(p.file, visit)
  p.doDiagnostics.sort((a, b) => (a.emit ?? 0) - (b.emit ?? 0))
}

function report(p: Projector, node: ts.VoidExpression): void {
  const operand = node.expression
  const start = p.tokenStart(node)
  // `throw` (5 chars) was read as `void ` (4 chars + space), so operand.pos can start at the `w` of `throw`.
  const operandStart = skipTrivia(p.text, Math.max(operand.pos, start + "throw".length))
  if (operand.end <= operandStart) return // a missing operand: TS1109 already
  const at = skipTrivia(p.text, operand.end)
  const token = INVALID.find(k => p.text.startsWith(k, at))
  if (!token || token === "?" && p.text[at + 1] === "." && !/[0-9]/.test(p.text[at + 2] ?? "")) return
  if (token === "/" && (p.text[at + 1] === "/" || p.text[at + 1] === "*")) return
  if (/[\r\n\u2028\u2029]/.test(p.text.slice(operand.end, at)) && ASI.has(token)) return
  p.doDiagnostics.push({ start, length: operand.end - start, code: 1010, message: message(p.text.slice(operandStart, operand.end).trim(), token), emit: at })
}
