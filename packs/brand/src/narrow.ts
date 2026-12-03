// `expr is Brand` recognition: type-context marking, TypeScript type-predicate detection and the backwards
// LHS walk, ported from vibelangmapper/brand.go.
import type { Token } from "vibelang-lang-mapper"
import { isContextual, isDeclStart, isIdent, isTypeNextContinuation, isTypePrevContinuation, K, skipBalancedAngle } from "./parse.ts"

/** Marks tokens inside `type X = ...` and `interface X { ... }` so type predicates are never rewritten. */
export function markTypeContextTokens(tokens: readonly Token[]): boolean[] {
  const n = tokens.length
  const inType: boolean[] = new Array(n).fill(false)
  let parenD = 0, brackD = 0
  for (let i = 0; i < n;) {
    const tok = tokens[i]
    if (parenD === 0 && brackD === 0 && isDeclStart(tokens, i)) {
      let pos = i
      if (pos < n && tokens[pos].kind === K.ExportKeyword) pos++
      if (pos < n && tokens[pos].kind === K.DeclareKeyword && !tokens[pos].lineBreak) pos++
      if (pos < n && tokens[pos].kind === K.InterfaceKeyword && (pos === i || !tokens[pos].lineBreak) &&
        pos + 1 < n && isIdent(tokens[pos + 1]) && !tokens[pos + 1].lineBreak) {
        let j = pos + 2
        while (j < n && tokens[j].kind !== K.OpenBraceToken && tokens[j].kind !== K.SemicolonToken) j++
        if (j < n && tokens[j].kind === K.OpenBraceToken && tokens[j].match >= 0) {
          const end = tokens[j].match
          for (let k = pos; k <= end; k++) inType[k] = true
          i = end + 1
          continue
        }
      }
      if (pos < n && tokens[pos].kind === K.TypeKeyword && (pos === i || !tokens[pos].lineBreak) &&
        pos + 1 < n && isIdent(tokens[pos + 1]) && !tokens[pos + 1].lineBreak) {
        let j = pos + 2
        if (j < n && tokens[j].kind === K.LessThanToken) {
          const [after, ok] = skipBalancedAngle(tokens, j)
          if (ok) j = after
        }
        if (j < n && tokens[j].kind === K.EqualsToken) {
          j++
          const d = [0, 0, 0, 0]
          const startRHS = j
          for (; j < n; j++) {
            const t = tokens[j]
            if (d[0] === 0 && d[1] === 0 && d[2] === 0 && d[3] === 0 && j > startRHS) {
              if (t.kind === K.SemicolonToken || t.kind === K.CloseBraceToken) break
              if (t.lineBreak && !isTypePrevContinuation(tokens[j - 1].kind) && !isTypeNextContinuation(t.kind) && tokens[j - 1].kind !== K.EqualsGreaterThanToken) break
            }
            switch (t.kind) {
              case K.OpenParenToken: d[0]++; break
              case K.CloseParenToken: if (d[0] > 0) d[0]--; break
              case K.OpenBracketToken: d[1]++; break
              case K.CloseBracketToken: if (d[1] > 0) d[1]--; break
              case K.OpenBraceToken: d[2]++; break
              case K.CloseBraceToken: if (d[2] > 0) d[2]--; break
              case K.LessThanToken: d[3]++; break
              case K.GreaterThanToken: if (d[3] > 0) d[3]--; break
              case K.GreaterThanGreaterThanToken: d[3] = Math.max(0, d[3] - 2); break
              case K.GreaterThanGreaterThanGreaterThanToken: d[3] = Math.max(0, d[3] - 3); break
            }
          }
          for (let k = pos; k < j; k++) inType[k] = true
          i = j
          continue
        }
      }
    }
    if (tok.kind === K.OpenParenToken) parenD++
    else if (tok.kind === K.CloseParenToken) { if (parenD > 0) parenD-- }
    else if (tok.kind === K.OpenBracketToken) brackD++
    else if (tok.kind === K.CloseBracketToken) { if (brackD > 0) brackD-- }
    i++
  }
  return inType
}

/** `): x is B`, `asserts x is B`, `(x: unknown) => x is B` in a type position: a TypeScript type predicate. */
export function isTypeScriptTypePredicate(tokens: readonly Token[], lhsIdx: number, typeCtx: readonly boolean[]): boolean {
  if (lhsIdx <= 0) return false
  const prev = tokens[lhsIdx - 1]
  if (prev.kind === K.AssertsKeyword) return true
  if (prev.kind === K.ColonToken && lhsIdx >= 2 && tokens[lhsIdx - 2].kind === K.CloseParenToken) {
    return !hasUnmatchedTernaryBefore(tokens, lhsIdx - 1)
  }
  if (prev.kind === K.EqualsGreaterThanToken && lhsIdx >= 2 && tokens[lhsIdx - 2].kind === K.CloseParenToken) {
    const openParen = tokens[lhsIdx - 2].match
    if (openParen < 0) return false
    let before = openParen - 1
    if (before >= 0 && tokens[before].kind === K.GreaterThanToken) {
      const startAngle = findMatchingOpenAngleBackwards(tokens, before)
      if (startAngle >= 0) before = startAngle - 1
    }
    if (before < 0) return false
    if (typeCtx[before]) return true
    switch (tokens[before].kind) {
      case K.LessThanToken: case K.AsKeyword: case K.SatisfiesKeyword: return true
      case K.ColonToken: return isTypeAnnotationColon(tokens, before)
    }
  }
  return false
}

function isTypeAnnotationColon(tokens: readonly Token[], colonIdx: number): boolean {
  if (colonIdx <= 0 || hasUnmatchedTernaryBefore(tokens, colonIdx)) return false
  let j = colonIdx - 1
  if (j >= 0 && tokens[j].kind === K.QuestionToken) j--
  if (j < 0) return false
  if (tokens[j].kind === K.CloseParenToken) return true
  if (!isIdent(tokens[j]) || j === 0) return false
  switch (tokens[j - 1].kind) {
    case K.ConstKeyword: case K.LetKeyword: case K.VarKeyword: case K.DotDotDotToken: case K.OpenParenToken: return true
    case K.CommaToken:
      for (let k = j - 1; k >= 0; k--) {
        switch (tokens[k].kind) {
          case K.CloseParenToken: case K.CloseBracketToken: case K.CloseBraceToken:
            if (tokens[k].match >= 0) k = tokens[k].match
            break
          case K.OpenParenToken: return true
          case K.OpenBraceToken: case K.OpenBracketToken: case K.SemicolonToken: return false
        }
      }
  }
  return false
}

function hasUnmatchedTernaryBefore(tokens: readonly Token[], colonIdx: number): boolean {
  let nestedColons = 0
  for (let k = colonIdx - 1; k >= 0; k--) {
    switch (tokens[k].kind) {
      case K.CloseParenToken: case K.CloseBracketToken: case K.CloseBraceToken:
        if (tokens[k].match >= 0) k = tokens[k].match
        break
      case K.OpenParenToken: case K.OpenBracketToken: case K.OpenBraceToken: case K.SemicolonToken: case K.EqualsToken:
      case K.EqualsGreaterThanToken: case K.ReturnKeyword: case K.CaseKeyword: case K.DefaultKeyword:
        return false
      case K.ColonToken: nestedColons++; break
      case K.QuestionToken:
        if (k + 1 < tokens.length && tokens[k + 1].kind === K.ColonToken) continue
        if (nestedColons === 0) return true
        nestedColons--
    }
  }
  return false
}

function findMatchingOpenAngleBackwards(tokens: readonly Token[], closeIdx: number): number {
  let depth = 0
  for (let i = closeIdx; i >= 0; i--) {
    switch (tokens[i].kind) {
      case K.GreaterThanToken: depth++; break
      case K.LessThanToken: if (--depth === 0) return i; break
      case K.SemicolonToken: case K.OpenBraceToken: case K.CloseBraceToken: return -1
    }
  }
  return -1
}

const ATOMS = (): number[] => [K.Identifier, K.PrivateIdentifier, K.NumericLiteral, K.BigIntLiteral, K.StringLiteral,
  K.NoSubstitutionTemplateLiteral, K.RegularExpressionLiteral, K.TrueKeyword, K.FalseKeyword, K.NullKeyword,
  K.ThisKeyword, K.SuperKeyword]
const contextualOperand = (t: Token): boolean => isContextual(t) && t.kind !== K.OfKeyword && t.kind !== K.AsKeyword && t.kind !== K.IsKeyword

/** Walks back from the `is` at isIdx to the first token of its relational-precedence LHS. */
export function findIsExpressionLHSStart(tokens: readonly Token[], isIdx: number): number {
  let idx = isIdx - 1, lhsStart = -1, wantAtom = true
  const atoms = ATOMS()
  for (;;) {
    if (wantAtom) {
      if (idx < 0) return lhsStart
      const tok = tokens[idx]
      if (atoms.includes(tok.kind) && !(tok.kind === K.Identifier && !isIdent(tok))) {
        lhsStart = idx--
        wantAtom = false
      } else if (tok.kind === K.CloseParenToken || tok.kind === K.CloseBracketToken || tok.kind === K.TemplateTail) {
        if (tok.match < 0 || tok.kind === K.CloseParenToken && tok.controlHeader) return lhsStart
        lhsStart = tok.match
        idx = tok.match - 1
        wantAtom = false
      } else if (tok.kind === K.PlusPlusToken || tok.kind === K.MinusMinusToken || tok.kind === K.ExclamationToken) {
        if (idx > 0 && !tok.lineBreak) { idx--; continue }
        return lhsStart
      } else if (contextualOperand(tok)) {
        lhsStart = idx--
        wantAtom = false
      } else return lhsStart
      continue
    }
    if (idx < 0) return lhsStart
    const tok = tokens[idx], nextTok = tokens[lhsStart]
    if (tok.kind === K.DotToken || tok.kind === K.QuestionDotToken) { idx--; wantAtom = true; continue }
    if ([K.OpenParenToken, K.OpenBracketToken, K.TemplateHead, K.NoSubstitutionTemplateLiteral].includes(nextTok.kind) && canBeCalleeOrObjectEnd(tok)) {
      wantAtom = true
      continue
    }
    switch (tok.kind) {
      case K.AsteriskToken: case K.SlashToken: case K.PercentToken: case K.AsteriskAsteriskToken:
      case K.LessThanLessThanToken: case K.GreaterThanGreaterThanToken: case K.GreaterThanGreaterThanGreaterThanToken:
        idx--
        wantAtom = true
        continue
      case K.PlusToken: case K.MinusToken:
        if (idx > 0 && canEndExpression(tokens[idx - 1])) { idx--; wantAtom = true }
        else lhsStart = idx--
        continue
      case K.ExclamationToken: case K.TildeToken: case K.PlusPlusToken: case K.MinusMinusToken: case K.TypeOfKeyword:
      case K.VoidKeyword: case K.DeleteKeyword: case K.AwaitKeyword: case K.NewKeyword: case K.TryKeyword:
        lhsStart = idx--
        continue
    }
    return lhsStart
  }
}

const canBeCalleeOrObjectEnd = (tok: Token): boolean => tok.kind === K.CloseParenToken ? !tok.controlHeader : canEndExpression(tok)

function canEndExpression(tok: Token): boolean {
  if ([K.Identifier, K.PrivateIdentifier, K.NumericLiteral, K.BigIntLiteral, K.StringLiteral, K.NoSubstitutionTemplateLiteral,
    K.TemplateTail, K.RegularExpressionLiteral, K.TrueKeyword, K.FalseKeyword, K.NullKeyword, K.ThisKeyword,
    K.SuperKeyword, K.CloseBracketToken, K.ExclamationToken].includes(tok.kind)) return true
  if (tok.kind === K.CloseParenToken) return !tok.controlHeader
  return contextualOperand(tok)
}
