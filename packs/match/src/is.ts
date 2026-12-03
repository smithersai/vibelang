// Recognizing `subject is P`: the relational-precedence walk back to the subject's first token, the type
// positions where `is` is TypeScript's type predicate, and the `x is Brand` tests the brand pack rewrites
// itself (brand.go's rewriteBrands runs before the Go parser sees an is; packs/brand/src/narrow.ts).
import type { Token } from "vibelang-lang-mapper"
import { isIdent } from "./parse.ts"
import type ts from "typescript"

let K: typeof ts.SyntaxKind
export const useIsKinds = (kinds: typeof ts.SyntaxKind): void => { K = kinds }

const ATOM = (t: Token): boolean => [K.Identifier, K.PrivateIdentifier, K.NumericLiteral, K.BigIntLiteral, K.StringLiteral,
  K.NoSubstitutionTemplateLiteral, K.RegularExpressionLiteral, K.TrueKeyword, K.FalseKeyword, K.NullKeyword, K.ThisKeyword,
  K.SuperKeyword].includes(t.kind) || t.kind >= K.AbstractKeyword && t.kind <= K.LastKeyword && t.kind !== K.OfKeyword && t.kind !== K.AsKeyword && t.kind !== K.IsKeyword
const ENDS = (t: Token): boolean => ATOM(t) || t.kind === K.CloseBracketToken || t.kind === K.TemplateTail || t.kind === K.ExclamationToken ||
  t.kind === K.CloseParenToken && !t.controlHeader

/** The index of the first token of the operand before the `is` at isIdx (findIsExpressionLHSStart), or -1. */
export function lhsStart(tokens: readonly Token[], isIdx: number): number {
  let idx = isIdx - 1, start = -1, wantAtom = true
  for (;;) {
    if (idx < 0) return start
    const tok = tokens[idx]
    if (wantAtom) {
      if (ATOM(tok)) { start = idx--; wantAtom = false }
      else if (tok.kind === K.CloseParenToken || tok.kind === K.CloseBracketToken || tok.kind === K.TemplateTail) {
        if (tok.match < 0 || tok.kind === K.CloseParenToken && tok.controlHeader) return start
        start = tok.match
        idx = tok.match - 1
        wantAtom = false
      } else if ((tok.kind === K.PlusPlusToken || tok.kind === K.MinusMinusToken || tok.kind === K.ExclamationToken) && idx > 0 && !tok.lineBreak) idx--
      else return start
      continue
    }
    const next = tokens[start]
    if (tok.kind === K.DotToken || tok.kind === K.QuestionDotToken) { idx--; wantAtom = true; continue }
    if ([K.OpenParenToken, K.OpenBracketToken, K.TemplateHead, K.NoSubstitutionTemplateLiteral].includes(next.kind) && ENDS(tok)) { wantAtom = true; continue }
    switch (tok.kind) {
      case K.AsteriskToken: case K.SlashToken: case K.PercentToken: case K.AsteriskAsteriskToken: case K.LessThanLessThanToken:
      case K.GreaterThanGreaterThanToken: case K.GreaterThanGreaterThanGreaterThanToken:
        idx--; wantAtom = true; continue
      case K.PlusToken: case K.MinusToken:
        if (idx > 0 && ENDS(tokens[idx - 1])) { idx--; wantAtom = true } else start = idx--
        continue
      case K.ExclamationToken: case K.TildeToken: case K.PlusPlusToken: case K.MinusMinusToken: case K.TypeOfKeyword:
      case K.VoidKeyword: case K.DeleteKeyword: case K.AwaitKeyword: case K.NewKeyword:
        start = idx--
        continue
    }
    return start
  }
}

/** `): x is T`, `asserts x is T` and `type`/`interface` bodies: TypeScript's type predicates. */
export function isTypePredicate(tokens: readonly Token[], lhs: number, inType: readonly boolean[]): boolean {
  if (inType[lhs] || lhs <= 0) return inType[lhs]
  const prev = tokens[lhs - 1]
  if (prev.kind === K.AssertsKeyword) return true
  return prev.kind === K.ColonToken && lhs >= 2 && tokens[lhs - 2].kind === K.CloseParenToken && !tokens[lhs - 2].controlHeader
}

/** Tokens inside `type X = …` and `interface X { … }` declarations. */
export function typeTokens(tokens: readonly Token[]): boolean[] {
  const inType = new Array<boolean>(tokens.length).fill(false)
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i], next = tokens[i + 1]
    if (!next || next.lineBreak || !isIdent(next)) continue
    const start = i === 0 || t.lineBreak || [K.SemicolonToken, K.OpenBraceToken, K.CloseBraceToken, K.ExportKeyword, K.DeclareKeyword].includes(tokens[i - 1].kind)
    if (!start) continue
    if (t.kind === K.InterfaceKeyword) {
      let j = i + 2
      while (j < tokens.length && tokens[j].kind !== K.OpenBraceToken) j++
      const end = tokens[j]?.match ?? -1
      for (let k = i; k <= end; k++) inType[k] = true
    } else if (t.kind === K.TypeKeyword) {
      let j = i + 2, depth = 0
      for (; j < tokens.length; j++) {
        const u = tokens[j]
        if (depth === 0 && j > i + 3 && (u.kind === K.SemicolonToken || u.lineBreak && ![K.BarToken, K.AmpersandToken].includes(u.kind) && ![K.BarToken, K.AmpersandToken, K.EqualsToken, K.ColonToken, K.EqualsGreaterThanToken].includes(tokens[j - 1].kind))) break
        if ([K.OpenParenToken, K.OpenBracketToken, K.OpenBraceToken, K.LessThanToken].includes(u.kind)) depth++
        else if ([K.CloseParenToken, K.CloseBracketToken, K.CloseBraceToken, K.GreaterThanToken].includes(u.kind)) { if (depth > 0) depth--; else break }
      }
      for (let k = i; k < j; k++) inType[k] = true
    }
  }
  return inType
}

interface Brand { where: boolean; operands: string[] }

/** The brands this file declares, by name: `brand Name = Base [& Other] [where pred]`. */
export function brands(tokens: readonly Token[]): Map<string, Brand> {
  const found = new Map<string, Brand>()
  for (let i = 0; i + 2 < tokens.length; i++) {
    const t = tokens[i]
    if (t.text !== "brand" || tokens[i + 1].lineBreak || !isIdent(tokens[i + 1]) || tokens[i + 2].kind !== K.EqualsToken) continue
    if (i > 0 && !t.lineBreak && ![K.SemicolonToken, K.OpenBraceToken, K.CloseBraceToken, K.ExportKeyword, K.DeclareKeyword].includes(tokens[i - 1].kind)) continue
    const brand: Brand = { where: false, operands: [] }
    for (let j = i + 3; j < tokens.length && (j === i + 3 || !tokens[j].lineBreak) && tokens[j].kind !== K.SemicolonToken; j++) {
      if (tokens[j].text === "where") { brand.where = true; break }
      if (isIdent(tokens[j]) && (j === i + 3 || tokens[j - 1].kind === K.AmpersandToken)) brand.operands.push(tokens[j].text)
    }
    found.set(tokens[i + 1].text, brand)
  }
  return found
}

/** Whether the brand pack rewrites `x is name` itself: a brand with a runtime predicate. */
export function brandClaims(all: Map<string, Brand>, name: string, seen = new Set<string>()): boolean {
  const b = all.get(name)
  if (!b || seen.has(name)) return false
  seen.add(name)
  if (b.where) return true
  if (b.operands.length < 2) return false
  return !b.operands.every(op => all.has(op) && !brandClaims(all, op, seen))
}
