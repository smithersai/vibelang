// Token-level scanning helpers for the Hack pipe operator `|>` (VIP-23):
// JSX markup exclusion, `%` topic-vs-modulo disambiguation, arrow headers, and expression boundaries.
import type { Token, ts } from "vibelang-lang-mapper"

export const PREFIX_KEYWORDS = new Set([
  "return", "throw", "yield", "await", "typeof", "void", "delete", "new", "in", "instanceof", "of",
  "case", "else", "do", "try", "fork", "join", "is", "as", "satisfies", "catch", "not", "and", "or",
])

export function isWord(t: typeof ts, tok: Token | undefined): boolean {
  if (!tok) return false
  const K = t.SyntaxKind
  return tok.kind === K.Identifier || (tok.kind >= K.FirstKeyword && tok.kind <= K.LastKeyword)
}

export function inRanges(pos: number, ranges: readonly [number, number][]): boolean {
  for (const [a, b] of ranges) if (pos >= a && pos < b) return true
  return false
}

export function isPipeBar(t: typeof ts, tokens: readonly Token[], i: number, excluded: readonly [number, number][]): boolean {
  const K = t.SyntaxKind
  const a = tokens[i], b = tokens[i + 1]
  if (!a || !b || a.kind !== K.BarToken || b.kind !== K.GreaterThanToken || b.start !== a.end) return false
  return !inRanges(a.start, excluded) && !inRanges(b.start, excluded)
}

export function isAssignOp(K: typeof ts.SyntaxKind, kind: ts.SyntaxKind): boolean {
  return kind >= K.FirstAssignment && kind <= K.LastAssignment
}

/** Collects JSX text / tag / attribute-name ranges so `|>` and `%` in JSX markup are never treated as pipe syntax. */
export function jsxExcludedRanges(t: typeof ts, source: string, tokens: readonly Token[], baseExcluded: readonly [number, number][]): [number, number][] {
  const K = t.SyntaxKind
  const chars = source.split("")
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]
    if (inRanges(tok.start, baseExcluded)) continue
    if (tok.kind === K.BarToken && tokens[i + 1]?.kind === K.GreaterThanToken && tokens[i + 1].start === tok.end) {
      chars[tok.start] = "|"; chars[tok.start + 1] = "|"
      i++
    } else if (tok.kind === K.PercentToken) {
      const prev = tokens[i - 1]
      if (!prev || !endsOperand(t, tokens, i - 1, new Set())) chars[tok.start] = "$"
    }
  }
  const sf = t.createSourceFile("/jsx-scan.tsx", chars.join(""), t.ScriptTarget.Latest, true, t.ScriptKind.TSX)
  const out: [number, number][] = []
  const visit = (n: ts.Node): void => {
    if (t.isJsxText(n)) {
      if (n.end > n.pos) out.push([n.pos, n.end])
      return
    }
    if (t.isJsxOpeningElement(n) || t.isJsxSelfClosingElement(n)) {
      out.push([n.tagName.getStart(sf), n.tagName.end])
      for (const prop of n.attributes.properties) {
        if (t.isJsxAttribute(prop)) {
          out.push([prop.name.getStart(sf), prop.name.end])
          if (prop.initializer) visit(prop.initializer)
        } else {
          visit(prop)
        }
      }
      if (n.typeArguments) for (const ta of n.typeArguments) visit(ta)
      return
    }
    if (t.isJsxClosingElement(n)) {
      out.push([n.getStart(sf), n.end])
      return
    }
    t.forEachChild(n, visit)
  }
  t.forEachChild(sf, visit)
  return out
}

/** Whether token at index `i` ends an expression operand (so a following `%` is modulo, not a topic). */
export function endsOperand(t: typeof ts, tokens: readonly Token[], i: number, topicIndices: ReadonlySet<number>): boolean {
  if (i < 0) return false
  const K = t.SyntaxKind, tok = tokens[i]
  if (topicIndices.has(i)) return true
  if (tok.kind === K.NumericLiteral || tok.kind === K.BigIntLiteral || tok.kind === K.StringLiteral ||
    tok.kind === K.NoSubstitutionTemplateLiteral || tok.kind === K.TemplateTail || tok.kind === K.RegularExpressionLiteral ||
    tok.kind === K.TrueKeyword || tok.kind === K.FalseKeyword || tok.kind === K.NullKeyword ||
    tok.kind === K.ThisKeyword || tok.kind === K.SuperKeyword || tok.kind === K.CloseBracketToken ||
    tok.kind === K.PrivateIdentifier) return true
  if (tok.kind === K.CloseParenToken) return !tok.controlHeader
  if (tok.kind === K.CloseBraceToken) {
    const open = tok.match
    if (open <= 0) return false
    const before = tokens[open - 1]
    return before.kind === K.EqualsToken || before.kind === K.OpenParenToken || before.kind === K.OpenBracketToken ||
      before.kind === K.CommaToken || before.kind === K.ColonToken || before.kind === K.QuestionToken ||
      before.kind === K.ReturnKeyword || before.kind === K.EqualsGreaterThanToken || before.kind === K.GreaterThanToken
  }
  if (tok.kind === K.PlusPlusToken || tok.kind === K.MinusMinusToken) {
    return !tok.lineBreak && endsOperand(t, tokens, i - 1, topicIndices)
  }
  if (isWord(t, tok)) {
    if (i > 0 && (tokens[i - 1].kind === K.DotToken || tokens[i - 1].kind === K.QuestionDotToken)) return true
    return !PREFIX_KEYWORDS.has(tok.text)
  }
  if (tok.kind === K.GreaterThanToken) {
    if (i > 0 && tokens[i - 1].kind === K.BarToken && tokens[i - 1].end === tok.start) return false
    if (i > 0 && tokens[i - 1].kind === K.SlashToken) return true
  }
  return false
}

/** Identifies every `%` token that is a pipe topic (in expression-start position) vs modulo. */
export function findTopicTokens(t: typeof ts, tokens: readonly Token[], excluded: readonly [number, number][]): Set<number> {
  const K = t.SyntaxKind
  const topics = new Set<number>()
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]
    if (tok.kind !== K.PercentToken || inRanges(tok.start, excluded)) continue
    if (!endsOperand(t, tokens, i - 1, topics)) topics.add(i)
  }
  return topics
}

export function skipAngleForward(t: typeof ts, tokens: readonly Token[], i: number, limit: number): number {
  const K = t.SyntaxKind
  let depth = 0
  for (let j = i; j < limit; j++) {
    const tok = tokens[j]
    if ((tok.kind === K.OpenParenToken || tok.kind === K.OpenBracketToken || tok.kind === K.OpenBraceToken) && tok.match >= 0) {
      j = tok.match; continue
    }
    if (tok.kind === K.LessThanToken) depth++
    else if (tok.kind === K.GreaterThanToken) { if (--depth === 0) return j }
    else if (tok.kind === K.GreaterThanGreaterThanToken) { depth -= 2; if (depth <= 0) return j }
    else if (tok.kind === K.SemicolonToken) return -1
  }
  return -1
}

/** Skips a JSX element starting at `<` (when jsx is true), returning the index of the closing `>`, or -1. */
export function skipJsxForward(t: typeof ts, tokens: readonly Token[], i: number, limit: number): number {
  const K = t.SyntaxKind
  if (i >= limit || tokens[i].kind !== K.LessThanToken) return -1
  let depth = 0, j = i
  while (j < limit) {
    const tok = tokens[j]
    if (tok.kind === K.OpenBraceToken && tok.match >= 0) { j = tok.match + 1; continue }
    if (tok.kind === K.LessThanToken) {
      const next = tokens[j + 1]
      if (!next) return -1
      if (next.kind === K.GreaterThanToken) { depth++; j += 2; continue }
      if (isWord(t, next)) {
        let k = j + 2
        while (k < limit) {
          const cur = tokens[k]
          if (cur.kind === K.OpenBraceToken && cur.match >= 0) { k = cur.match + 1; continue }
          if (cur.kind === K.OpenParenToken && cur.match >= 0) { k = cur.match + 1; continue }
          if (cur.kind === K.LessThanToken) {
            const gt = skipAngleForward(t, tokens, k, limit)
            if (gt >= 0) { k = gt + 1; continue }
          }
          if (cur.kind === K.SlashToken && tokens[k + 1]?.kind === K.GreaterThanToken) {
            if (depth === 0) return k + 1
            j = k + 2; break
          }
          if (cur.kind === K.GreaterThanToken) { depth++; j = k + 1; break }
          k++
        }
        if (k >= limit) return -1
        continue
      }
      return -1
    }
    if (tok.kind === K.LessThanSlashToken) {
      let k = j + 1
      while (k < limit && tokens[k].kind !== K.GreaterThanToken) k++
      if (k >= limit) return -1
      if (--depth <= 0) return k
      j = k + 1
      continue
    }
    j++
  }
  return -1
}

/** Checks if tokens[i..] starts an arrow function header; returns index of `=>`, or -1. */
export function matchArrowHeader(t: typeof ts, tokens: readonly Token[], i: number, limit: number, jsx: boolean, inConditionalConsequent: boolean): number {
  const K = t.SyntaxKind
  let j = i
  if (j < limit && (tokens[j].kind === K.AsyncKeyword || tokens[j].text === "effect") && tokens[j + 1] && !tokens[j + 1].lineBreak) j++
  if (j >= limit) return -1
  if (isWord(t, tokens[j]) && tokens[j + 1]?.kind === K.EqualsGreaterThanToken && !tokens[j + 1].lineBreak) return j + 1
  if (tokens[j].kind === K.LessThanToken) {
    if (jsx) {
      const a = tokens[j + 1], b = tokens[j + 2]
      if (!isWord(t, a) || !b || (b.kind !== K.CommaToken && b.kind !== K.ExtendsKeyword && b.kind !== K.EqualsToken)) return -1
    }
    const gt = skipAngleForward(t, tokens, j, limit)
    if (gt < 0 || tokens[gt + 1]?.kind !== K.OpenParenToken) return -1
    j = gt + 1
  }
  if (tokens[j].kind === K.OpenParenToken && tokens[j].match >= 0 && tokens[j].match < limit) {
    const close = tokens[j].match
    let k = close + 1
    if (k < limit && tokens[k].kind === K.ColonToken && !inConditionalConsequent) {
      for (let m = j + 1; m < close; m++) if (tokens[m].kind === K.PercentToken) return -1
      k++
      while (k < limit) {
        const cur = tokens[k]
        if (cur.kind === K.EqualsGreaterThanToken) return cur.lineBreak ? -1 : k
        if ((cur.kind === K.OpenParenToken || cur.kind === K.OpenBracketToken || cur.kind === K.OpenBraceToken) && cur.match >= 0) {
          k = cur.match + 1; continue
        }
        if (cur.kind === K.LessThanToken) { const gt = skipAngleForward(t, tokens, k, limit); if (gt >= 0) { k = gt + 1; continue } }
        if (cur.kind === K.SemicolonToken || cur.kind === K.CommaToken) return -1
        k++
      }
      return -1
    }
    if (k < limit && tokens[k].kind === K.EqualsGreaterThanToken && !tokens[k].lineBreak) return k
  }
  return -1
}

export function continuesAcrossLineBreak(K: typeof ts.SyntaxKind, kind: ts.SyntaxKind, text: string): boolean {
  if (kind === K.DotToken || kind === K.QuestionDotToken || kind === K.QuestionToken || kind === K.ColonToken ||
    kind === K.AmpersandAmpersandToken || kind === K.BarBarToken || kind === K.QuestionQuestionToken ||
    kind === K.BarToken || kind === K.CaretToken || kind === K.AmpersandToken ||
    kind === K.EqualsEqualsToken || kind === K.ExclamationEqualsToken || kind === K.EqualsEqualsEqualsToken ||
    kind === K.ExclamationEqualsEqualsToken || kind === K.LessThanToken || kind === K.LessThanEqualsToken ||
    kind === K.GreaterThanToken || kind === K.GreaterThanEqualsToken || kind === K.LessThanLessThanToken ||
    kind === K.GreaterThanGreaterThanToken || kind === K.GreaterThanGreaterThanGreaterThanToken ||
    kind === K.PlusToken || kind === K.MinusToken || kind === K.AsteriskToken || kind === K.SlashToken ||
    kind === K.PercentToken || kind === K.AsteriskAsteriskToken || kind === K.InKeyword || kind === K.InstanceOfKeyword ||
    kind === K.AsKeyword || kind === K.SatisfiesKeyword || kind === K.CatchKeyword || kind === K.IsKeyword) return true
  return text === "is"
}

export function prevContinuesExpr(K: typeof ts.SyntaxKind, kind: ts.SyntaxKind): boolean {
  return (kind >= K.FirstBinaryOperator && kind <= K.LastBinaryOperator) ||
    kind === K.DotToken || kind === K.QuestionDotToken || kind === K.QuestionToken || kind === K.ColonToken ||
    kind === K.ExclamationToken || kind === K.TildeToken || kind === K.TypeOfKeyword || kind === K.VoidKeyword ||
    kind === K.DeleteKeyword || kind === K.NewKeyword || kind === K.AwaitKeyword || kind === K.AsKeyword ||
    kind === K.SatisfiesKeyword || kind === K.CatchKeyword || kind === K.TryKeyword || kind === K.DotDotDotToken
}

/** Scans right from `start` to find the end of a binary/postfix/catch expression. */
export function scanExprEnd(t: typeof ts, tokens: readonly Token[], start: number, limit: number, jsx: boolean,
  excluded: readonly [number, number][], topicIndices: ReadonlySet<number>, allowPipe: boolean, allowColon = false): { end: number; openCatchArrow: boolean } {
  const K = t.SyntaxKind
  let i = start, openCatchArrow = false, expectOperand = true, prevWasJsx = false
  while (i < limit) {
    const tok = tokens[i]
    if (i > start && !allowPipe && isPipeBar(t, tokens, i, excluded)) break
    if (tok.kind === K.SemicolonToken || tok.kind === K.CommaToken || tok.kind === K.CloseParenToken ||
      tok.kind === K.CloseBracketToken || tok.kind === K.CloseBraceToken ||
      tok.kind === K.TemplateMiddle || tok.kind === K.TemplateTail) break
    if (!allowColon && tok.kind === K.ColonToken) break
    if (tok.kind === K.QuestionToken) break
    if (!expectOperand && isAssignOp(K, tok.kind)) break
    if (i > start && tok.lineBreak && !expectOperand &&
      !continuesAcrossLineBreak(K, tok.kind, tok.text) && (prevWasJsx || !(prevContinuesExpr(K, tokens[i - 1].kind) && !topicIndices.has(i - 1)))) break
    prevWasJsx = false
    if ((tok.kind === K.OpenParenToken || tok.kind === K.OpenBracketToken || tok.kind === K.OpenBraceToken || tok.kind === K.TemplateHead) &&
      tok.match >= 0 && tok.match < limit) {
      i = tok.match + 1; expectOperand = false; continue
    }
    if (jsx && expectOperand && tok.kind === K.LessThanToken) {
      const jsxEnd = skipJsxForward(t, tokens, i, limit)
      if (jsxEnd >= 0) { i = jsxEnd + 1; expectOperand = false; prevWasJsx = true; continue }
    }
    if (!expectOperand && tok.kind === K.CatchKeyword) {
      const arrowIdx = matchArrowHeader(t, tokens, i + 1, limit, jsx, false)
      if (arrowIdx >= 0) {
        const bodyIdx = arrowIdx + 1
        if (bodyIdx < limit && tokens[bodyIdx].kind === K.OpenBraceToken && tokens[bodyIdx].match >= 0 && tokens[bodyIdx].match < limit) {
          i = tokens[bodyIdx].match + 1; expectOperand = false; continue
        }
        const inner = scanExprEnd(t, tokens, bodyIdx, limit, jsx, excluded, topicIndices, true, false)
        let end = inner.end
        if (end + 1 < limit && tokens[end + 1].kind === K.QuestionToken) end = scanConditionalRest(t, tokens, end + 1, limit, jsx, excluded, topicIndices)
        return { end, openCatchArrow: true }
      }
      i++; expectOperand = true; continue
    }
    if (expectOperand && allowPipe) {
      const arrowIdx = matchArrowHeader(t, tokens, i, limit, jsx, false)
      if (arrowIdx >= 0) {
        const bodyIdx = arrowIdx + 1
        if (bodyIdx < limit && tokens[bodyIdx].kind === K.OpenBraceToken && tokens[bodyIdx].match >= 0 && tokens[bodyIdx].match < limit) {
          i = tokens[bodyIdx].match + 1; expectOperand = false; continue
        }
        const inner = scanExprEnd(t, tokens, bodyIdx, limit, jsx, excluded, topicIndices, true, false)
        return { end: inner.end, openCatchArrow: inner.openCatchArrow }
      }
    }
    if (expectOperand && (tok.text === "do" || tok.text === "effect") && tokens[i + 1]?.kind === K.OpenBraceToken &&
      tokens[i + 1].match >= 0 && tokens[i + 1].match < limit) {
      i = tokens[i + 1].match + 1; expectOperand = false; continue
    }
    if (expectOperand && tok.text === "match" && tokens[i + 1]?.kind === K.OpenParenToken && tokens[i + 1].match >= 0) {
      const afterParen = tokens[i + 1].match + 1
      if (tokens[afterParen]?.kind === K.OpenBraceToken && tokens[afterParen].match >= 0 && tokens[afterParen].match < limit) {
        i = tokens[afterParen].match + 1; expectOperand = false; continue
      }
    }
    if (tok.kind === K.BarToken && allowPipe && isPipeBar(t, tokens, i, excluded)) { i += 2; expectOperand = true; continue }
    if (topicIndices.has(i)) { expectOperand = false; i++; continue }
    const isBinaryOrPrefix = (tok.kind >= K.FirstBinaryOperator && tok.kind <= K.LastBinaryOperator) ||
      tok.kind === K.ExclamationToken || tok.kind === K.TildeToken || tok.kind === K.DotToken || tok.kind === K.QuestionDotToken ||
      tok.kind === K.DotDotDotToken || (isWord(t, tok) && PREFIX_KEYWORDS.has(tok.text) &&
        !(i > 0 && (tokens[i - 1].kind === K.DotToken || tokens[i - 1].kind === K.QuestionDotToken)))
    expectOperand = isBinaryOrPrefix
    i++
  }
  return { end: Math.max(start, i - 1), openCatchArrow }
}

/** Scans `? consequent : alternate` starting at `?`. */
export function scanConditionalRest(t: typeof ts, tokens: readonly Token[], qIdx: number, limit: number, jsx: boolean,
  excluded: readonly [number, number][], topicIndices: ReadonlySet<number>): number {
  const K = t.SyntaxKind
  let depth = 0, colonIdx = -1
  for (let j = qIdx + 1; j < limit; j++) {
    const tok = tokens[j]
    if ((tok.kind === K.OpenParenToken || tok.kind === K.OpenBracketToken || tok.kind === K.OpenBraceToken || tok.kind === K.TemplateHead) && tok.match >= 0) {
      j = tok.match; continue
    }
    if (tok.kind === K.QuestionToken) depth++
    else if (tok.kind === K.ColonToken) { if (depth === 0) { colonIdx = j; break } depth-- }
    else if (tok.kind === K.SemicolonToken || tok.kind === K.CommaToken || tok.kind === K.CloseParenToken ||
      tok.kind === K.CloseBracketToken || tok.kind === K.CloseBraceToken) break
  }
  if (colonIdx < 0) return qIdx
  const alt = scanExprEnd(t, tokens, colonIdx + 1, limit, jsx, excluded, topicIndices, true, false)
  let end = alt.end
  if (end + 1 < limit && tokens[end + 1].kind === K.QuestionToken) end = scanConditionalRest(t, tokens, end + 1, limit, jsx, excluded, topicIndices)
  return end
}

/** Scans backwards from `endIdx` to find where the left operand of a pipe starts. */
export function scanLeftStart(t: typeof ts, tokens: readonly Token[], endIdx: number, from: number, topicIndices: ReadonlySet<number>): number {
  const K = t.SyntaxKind
  const STOP = new Set([
    K.SemicolonToken, K.CommaToken, K.ColonToken, K.QuestionToken, K.EqualsGreaterThanToken,
    K.OpenParenToken, K.OpenBracketToken, K.OpenBraceToken, K.TemplateHead, K.TemplateMiddle,
    K.ReturnKeyword, K.ThrowKeyword, K.YieldKeyword, K.CaseKeyword, K.DefaultKeyword, K.ElseKeyword,
    K.ConstKeyword, K.LetKeyword, K.VarKeyword, K.ExportKeyword, K.DotDotDotToken,
    K.IfKeyword, K.WhileKeyword, K.ForKeyword, K.SwitchKeyword, K.FinallyKeyword, K.OfKeyword,
  ])
  let i = endIdx
  while (i >= from) {
    const tok = tokens[i]
    if (STOP.has(tok.kind) || isAssignOp(K, tok.kind)) return i + 1
    if ((tok.kind === K.CloseParenToken || tok.kind === K.CloseBracketToken || tok.kind === K.CloseBraceToken || tok.kind === K.TemplateTail) && tok.match >= from) {
      const open = tok.match
      if (tok.kind === K.CloseParenToken && tok.controlHeader) return i + 1
      if (tok.kind === K.CloseBraceToken && open > from) {
        const before = tokens[open - 1]
        if (before.kind === K.CloseParenToken && before.controlHeader && tokens[before.match - 1]?.text !== "match") return i + 1
        if (before.kind === K.SemicolonToken || before.kind === K.CloseBraceToken || before.kind === K.OpenBraceToken ||
          before.kind === K.ElseKeyword || before.kind === K.FinallyKeyword) return i + 1
      }
      i = open - 1
      continue
    }
    if (i > from && tok.lineBreak && !continuesAcrossLineBreak(K, tok.kind, tok.text) && !prevContinuesExpr(K, tokens[i - 1].kind)) {
      if (endsOperand(t, tokens, i - 1, topicIndices) || tokens[i - 1].kind === K.CloseBraceToken) return i
    }
    i--
  }
  return from
}
