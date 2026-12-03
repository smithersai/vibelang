// Recognizing `subject is P`: the relational-precedence walk back to its subject (brand.go's
// findIsExpressionLHSStart), the type positions where `is` is TypeScript's type predicate, and the `x is Brand`
// tests the brand pack rewrites itself (its rewriteBrands runs before the Go parser sees an is).
import type ts from "typescript"
import type { Token } from "vibelang-lang-mapper"
import { isIdent } from "./parse.ts"

let K: typeof ts.SyntaxKind
export const useIsKinds = (kinds: typeof ts.SyntaxKind): void => { K = kinds }
const ATOM = (t: Token): boolean => isIdent(t) && !/^(of|as|is)$/.test(t.text) || t.kind === K.PrivateIdentifier || /^(this|super|true|false|null)$/.test(t.text) ||
  [K.NumericLiteral, K.BigIntLiteral, K.StringLiteral, K.NoSubstitutionTemplateLiteral, K.RegularExpressionLiteral].includes(t.kind)
const ENDS = (t: Token): boolean => ATOM(t) || t.text === "]" || t.text === "!" || t.kind === K.TemplateTail || t.text === ")" && !t.controlHeader
const opens = (t: Token): boolean => /^[[(]$/.test(t.text) || t.kind === K.TemplateHead || t.kind === K.NoSubstitutionTemplateLiteral

/** The index of the first token of the operand before the `is` at isIdx, or -1. */
export function lhsStart(tokens: readonly Token[], isIdx: number): number {
  let idx = isIdx - 1, start = -1, atom = true
  while (idx >= 0) {
    const t = tokens[idx], s = t.kind === K.StringLiteral ? "" : t.text
    if (atom) {
      if (ATOM(t)) { start = idx--; atom = false }
      else if (s === ")" || s === "]" || t.kind === K.TemplateTail) {
        if (t.match < 0 || s === ")" && t.controlHeader) return start
        start = t.match
        idx = t.match - 1
        atom = false
      } else if (/^(\+\+|--|!)$/.test(s) && idx > 0 && !t.lineBreak) idx--
      else return start
    } else if (s === "." || s === "?.") { idx--; atom = true }
    else if (opens(tokens[start]) && ENDS(t)) atom = true
    else if (/^([*/%]|\*\*|<<|>>|>>>)$/.test(s)) { idx--; atom = true }
    else if (s === "+" || s === "-") { if (idx > 0 && ENDS(tokens[idx - 1])) { idx--; atom = true } else start = idx-- }
    else if (/^(!|~|\+\+|--|typeof|void|delete|await|new)$/.test(s)) start = idx--
    else return start
  }
  return start
}

/** `): x is T`, `asserts x is T`, and anything in a `type` or `interface` declaration: TypeScript's type predicates. */
export function isTypePredicate(tokens: readonly Token[], lhs: number, inType: readonly boolean[]): boolean {
  const prev = tokens[lhs - 1]
  return inType[lhs] || prev?.text === "asserts" || prev?.text === ":" && tokens[lhs - 2]?.text === ")" && !tokens[lhs - 2].controlHeader
}

/** The tokens of `type X = …` and `interface X { … }` declarations. */
export function typeTokens(tokens: readonly Token[]): boolean[] {
  const inType = new Array<boolean>(tokens.length).fill(false)
  tokens.forEach((t, i) => {
    if (!isIdent(tokens[i + 1]) || tokens[i + 1].lineBreak || !(i === 0 || t.lineBreak || /^([;{}]|export|declare)$/.test(tokens[i - 1].text))) return
    let j = i + 2, depth = 0
    if (t.text === "interface") {
      while (j < tokens.length && tokens[j].text !== "{") j++
      j = (tokens[j]?.match ?? i) + 1
    } else if (t.text === "type") {
      for (; j < tokens.length; j++) {
        const u = tokens[j]
        if (!depth && j > i + 3 && (u.text === ";" || u.lineBreak && !/^[|&]$/.test(u.text) && !/^([|&=:]|=>)$/.test(tokens[j - 1].text))) break
        if (/^[([{<]$/.test(u.text)) depth++
        else if (/^[)\]}>]$/.test(u.text) && u.kind !== K.StringLiteral && !depth--) break
      }
    } else return
    for (let k = i; k < j; k++) inType[k] = true
  })
  return inType
}

/** The brands this file declares, by name: `brand Name = Base [& Other] [where pred]`. */
export function brands(tokens: readonly Token[]): Map<string, { where: boolean; operands: string[] }> {
  const found = new Map<string, { where: boolean; operands: string[] }>()
  tokens.forEach((t, i) => {
    if (t.text !== "brand" || !isIdent(tokens[i + 1]) || tokens[i + 1].lineBreak || tokens[i + 2]?.text !== "=") return
    const b = { where: false, operands: [] as string[] }
    for (let j = i + 3; j < tokens.length && (j === i + 3 || !tokens[j].lineBreak) && tokens[j].text !== ";" && !b.where; j++) {
      b.where = tokens[j].text === "where"
      if (isIdent(tokens[j]) && (j === i + 3 || tokens[j - 1].text === "&")) b.operands.push(tokens[j].text)
    }
    found.set(tokens[i + 1].text, b)
  })
  return found
}

/** Whether the brand pack rewrites `x is name` itself: a brand with a runtime predicate (not nominal only). */
export function brandClaims(all: ReturnType<typeof brands>, name: string, seen = new Set<string>()): boolean {
  const b = all.get(name)
  if (!b || seen.has(name)) return false
  seen.add(name)
  return b.where || b.operands.length > 1 && !b.operands.every(op => all.has(op) && !brandClaims(all, op, seen))
}
