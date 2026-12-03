// Effect-body vs plain-body region detection and statement-start tracking for pipe lowering.
import type { Token, ts } from "vibelang-lang-mapper"
import { continuesAcrossLineBreak, inRanges, isWord, matchArrowHeader, prevContinuesExpr, scanConditionalRest, scanExprEnd, skipAngleForward } from "./pipe-scan.ts"

export interface EffectRange {
  readonly start: number
  readonly end: number
  readonly effect: boolean
}

/** Computes nested effect/plain body ranges across the file so pipes know whether to emit `$run(effect { ... })` or `(() => ...)()`. */
export function computeEffectRanges(t: typeof ts, tokens: readonly Token[], jsx: boolean, excluded: readonly [number, number][], topicIndices: ReadonlySet<number>): {
  ranges: EffectRange[]
  stmtStarts: Set<number>
} {
  const K = t.SyntaxKind
  const ranges: EffectRange[] = []
  const stmtStarts = new Set<number>()
  const handledBrace = new Set<number>()
  const handledArrow = new Set<number>()

  const isTypeArrow = (arrowIdx: number): boolean => {
    let open = arrowIdx - 1
    if (open >= 0 && tokens[open].kind === K.CloseParenToken && tokens[open].match >= 0) {
      open = tokens[open].match
      if (open > 0 && tokens[open - 1].kind === K.GreaterThanToken) {
        let depth = 0, k = open - 1
        while (k >= 0) {
          if (tokens[k].kind === K.GreaterThanToken) depth++
          else if (tokens[k].kind === K.LessThanToken && --depth === 0) { open = k; break }
          k--
        }
      }
      const before = tokens[open - 1]
      if (before && (before.kind === K.ColonToken || before.kind === K.LessThanToken || before.kind === K.BarToken ||
        before.kind === K.AmpersandToken || before.kind === K.AsKeyword || before.kind === K.SatisfiesKeyword ||
        before.kind === K.ExtendsKeyword)) return true
      if (before?.kind === K.EqualsToken) {
        for (let k = open - 2; k >= 0; k--) {
          if (tokens[k].kind === K.TypeKeyword) return true
          if (tokens[k].kind === K.SemicolonToken || tokens[k].kind === K.CloseBraceToken || tokens[k].kind === K.OpenBraceToken ||
            tokens[k].kind === K.ConstKeyword || tokens[k].kind === K.LetKeyword || tokens[k].kind === K.VarKeyword) break
        }
      }
    }
    return false
  }

  const findBlockAfterParams = (openParen: number): number => {
    const close = tokens[openParen]?.match ?? -1
    if (close < 0) return -1
    let j = close + 1
    if (j >= tokens.length) return -1
    if (tokens[j].kind === K.OpenBraceToken) return j
    if (tokens[j].kind !== K.ColonToken) return -1
    j++
    while (j < tokens.length) {
      const tok = tokens[j]
      if (tok.kind === K.OpenBraceToken) return j
      if ((tok.kind === K.OpenParenToken || tok.kind === K.OpenBracketToken) && tok.match >= 0) { j = tok.match + 1; continue }
      if (tok.kind === K.LessThanToken) { const gt = skipAngleForward(t, tokens, j, tokens.length); if (gt >= 0) { j = gt + 1; continue } }
      if (tok.kind === K.SemicolonToken || tok.kind === K.EqualsToken || tok.kind === K.CommaToken ||
        tok.kind === K.CloseParenToken || tok.kind === K.CloseBraceToken || tok.kind === K.CloseBracketToken) return -1
      j++
    }
    return -1
  }

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]
    if (inRanges(tok.start, excluded)) continue
    if (tok.kind === K.Identifier && tok.text === "effect" && tokens[i + 1] && !tokens[i + 1].lineBreak &&
      !(i > 0 && (tokens[i - 1].kind === K.DotToken || tokens[i - 1].kind === K.QuestionDotToken))) {
      const next = tokens[i + 1]
      if (next.kind === K.OpenBraceToken && next.match >= 0) {
        handledBrace.add(i + 1)
        ranges.push({ start: next.start, end: tokens[next.match].end, effect: true })
        continue
      }
      const arrowIdx = matchArrowHeader(t, tokens, i, tokens.length, jsx, false)
      if (arrowIdx >= 0) {
        handledArrow.add(arrowIdx)
        const bodyIdx = arrowIdx + 1
        if (tokens[bodyIdx]?.kind === K.OpenBraceToken && tokens[bodyIdx].match >= 0) {
          handledBrace.add(bodyIdx)
          ranges.push({ start: tokens[bodyIdx].start, end: tokens[tokens[bodyIdx].match].end, effect: true })
        } else if (bodyIdx < tokens.length) {
          let endIdx = scanExprEnd(t, tokens, bodyIdx, tokens.length, jsx, excluded, topicIndices, true, false).end
          if (endIdx + 1 < tokens.length && tokens[endIdx + 1].kind === K.QuestionToken) {
            endIdx = scanConditionalRest(t, tokens, endIdx + 1, tokens.length, jsx, excluded, topicIndices)
          }
          ranges.push({ start: tokens[bodyIdx].start, end: tokens[endIdx].end, effect: true })
        }
        continue
      }
      if (next.kind === K.FunctionKeyword) {
        let j = i + 2
        if (tokens[j]?.kind === K.AsteriskToken) j++
        if (isWord(t, tokens[j])) j++
        if (tokens[j]?.kind === K.LessThanToken) { const gt = skipAngleForward(t, tokens, j, tokens.length); if (gt >= 0) j = gt + 1 }
        if (tokens[j]?.kind === K.OpenParenToken) {
          const brace = findBlockAfterParams(j)
          if (brace >= 0 && tokens[brace].match >= 0) {
            handledBrace.add(brace)
            ranges.push({ start: tokens[brace].start, end: tokens[tokens[brace].match].end, effect: true })
          }
        }
        continue
      }
      let j = i + 1
      if (tokens[j]?.kind === K.AsteriskToken) j++
      if (tokens[j]?.kind === K.OpenBracketToken && tokens[j].match >= 0) j = tokens[j].match + 1
      else if (isWord(t, tokens[j]) || tokens[j]?.kind === K.StringLiteral || tokens[j]?.kind === K.NumericLiteral || tokens[j]?.kind === K.PrivateIdentifier) j++
      if (tokens[j]?.kind === K.LessThanToken) { const gt = skipAngleForward(t, tokens, j, tokens.length); if (gt >= 0) j = gt + 1 }
      if (tokens[j]?.kind === K.OpenParenToken) {
        const brace = findBlockAfterParams(j)
        if (brace >= 0 && tokens[brace].match >= 0) {
          handledBrace.add(brace)
          ranges.push({ start: tokens[brace].start, end: tokens[tokens[brace].match].end, effect: true })
        }
      }
      continue
    }
    if (tok.kind === K.FunctionKeyword && !(i > 0 && tokens[i - 1].text === "effect" && !tok.lineBreak)) {
      let j = i + 1
      if (tokens[j]?.kind === K.AsteriskToken) j++
      if (isWord(t, tokens[j])) j++
      if (tokens[j]?.kind === K.LessThanToken) { const gt = skipAngleForward(t, tokens, j, tokens.length); if (gt >= 0) j = gt + 1 }
      if (tokens[j]?.kind === K.OpenParenToken) {
        const brace = findBlockAfterParams(j)
        if (brace >= 0 && tokens[brace].match >= 0 && !handledBrace.has(brace)) {
          handledBrace.add(brace)
          ranges.push({ start: tokens[brace].start, end: tokens[tokens[brace].match].end, effect: false })
        }
      }
      continue
    }
    if (tok.kind === K.EqualsGreaterThanToken && !handledArrow.has(i) && !isTypeArrow(i)) {
      const bodyIdx = i + 1
      if (tokens[bodyIdx]?.kind === K.OpenBraceToken && tokens[bodyIdx].match >= 0 && !handledBrace.has(bodyIdx)) {
        handledBrace.add(bodyIdx)
        ranges.push({ start: tokens[bodyIdx].start, end: tokens[tokens[bodyIdx].match].end, effect: false })
      } else if (bodyIdx < tokens.length) {
        let endIdx = scanExprEnd(t, tokens, bodyIdx, tokens.length, jsx, excluded, topicIndices, true, false).end
        if (endIdx + 1 < tokens.length && tokens[endIdx + 1].kind === K.QuestionToken) {
          endIdx = scanConditionalRest(t, tokens, endIdx + 1, tokens.length, jsx, excluded, topicIndices)
        }
        ranges.push({ start: tokens[bodyIdx].start, end: tokens[endIdx].end, effect: false })
      }
      continue
    }
    if (tok.kind === K.ClassKeyword) {
      let j = i + 1
      while (j < tokens.length && tokens[j].kind !== K.OpenBraceToken) {
        if ((tokens[j].kind === K.OpenParenToken || tokens[j].kind === K.OpenBracketToken) && tokens[j].match >= 0) j = tokens[j].match + 1
        else j++
      }
      if (j < tokens.length && tokens[j].match >= 0) {
        handledBrace.add(j)
        ranges.push({ start: tokens[j].start, end: tokens[tokens[j].match].end, effect: false })
      }
      continue
    }
    if (tok.kind === K.ForKeyword && (tokens[i + 1]?.text === "concurrent" || tokens[i + 1]?.kind === K.TryKeyword)) {
      let j = i + 2
      if (tokens[i + 1].text === "concurrent" && tokens[j]?.kind === K.OpenParenToken && tokens[j].match >= 0 && tokens[tokens[j].match + 1]?.kind === K.OpenParenToken) {
        j = tokens[j].match + 1
      }
      if (tokens[j]?.kind === K.OpenParenToken && tokens[j].match >= 0) {
        const bodyIdx = tokens[j].match + 1
        if (tokens[bodyIdx]?.kind === K.OpenBraceToken && tokens[bodyIdx].match >= 0) {
          handledBrace.add(bodyIdx)
          ranges.push({ start: tokens[bodyIdx].start, end: tokens[tokens[bodyIdx].match].end, effect: true })
        }
      }
      continue
    }
    if ((tok.text === "sync" || tok.text === "callback") && tok.kind === K.Identifier &&
      !(i > 0 && (tokens[i - 1].kind === K.DotToken || tokens[i - 1].kind === K.QuestionDotToken)) &&
      tokens[i + 1]?.kind === K.OpenParenToken && tokens[i + 1].match >= 0) {
      const open = i + 1, close = tokens[open].match
      let firstEnd = tokens[close].start
      for (let k = open + 1; k < close; k++) {
        const cur = tokens[k]
        if ((cur.kind === K.OpenParenToken || cur.kind === K.OpenBracketToken || cur.kind === K.OpenBraceToken) && cur.match >= 0) {
          k = cur.match; continue
        }
        if (cur.kind === K.CommaToken) { firstEnd = cur.start; break }
      }
      ranges.push({ start: tokens[open].end, end: firstEnd, effect: false })
      continue
    }
    if (tok.kind === K.OpenParenToken && tok.match >= 0 && i > 0) {
      const prev = tokens[i - 1]
      const notMethod = new Set([K.IfKeyword, K.WhileKeyword, K.ForKeyword, K.SwitchKeyword, K.CatchKeyword, K.WithKeyword, K.FunctionKeyword])
      if (!notMethod.has(prev.kind) && prev.text !== "match" && (isWord(t, prev) || prev.kind === K.CloseBracketToken || prev.kind === K.StringLiteral || prev.kind === K.NumericLiteral)) {
        const brace = findBlockAfterParams(i)
        if (brace >= 0 && tokens[brace].match >= 0 && !handledBrace.has(brace)) {
          const beforeParen = tokens[i - 2]
          if (beforeParen && (beforeParen.kind === K.OpenBraceToken || beforeParen.kind === K.CommaToken ||
            beforeParen.kind === K.SemicolonToken || beforeParen.kind === K.CloseBraceToken ||
            beforeParen.kind === K.AsyncKeyword || beforeParen.kind === K.StaticKeyword ||
            beforeParen.kind === K.PublicKeyword || beforeParen.kind === K.PrivateKeyword || beforeParen.kind === K.ProtectedKeyword ||
            tokens[i - 1].lineBreak)) {
            handledBrace.add(brace)
            ranges.push({ start: tokens[brace].start, end: tokens[tokens[brace].match].end, effect: false })
          }
        }
      }
    }
  }

  const isBlockOpenBrace = (openIdx: number): boolean => {
    if (openIdx <= 0) return true
    const before = tokens[openIdx - 1]
    if (jsx && (before.kind === K.GreaterThanToken || before.kind === K.EqualsToken || before.kind === K.CloseBraceToken)) return false
    if (before.kind === K.EqualsToken || before.kind === K.OpenParenToken || before.kind === K.OpenBracketToken ||
      before.kind === K.CommaToken || before.kind === K.ColonToken || before.kind === K.QuestionToken ||
      before.kind === K.ReturnKeyword) return false
    return true
  }
  const delims: ("(" | "[" | "block" | "exprBrace")[] = []
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]
    const top = delims[delims.length - 1]
    if (top === undefined || top === "block") {
      const prev = tokens[i - 1]
      if (i === 0 || prev.kind === K.SemicolonToken ||
        (prev.kind === K.OpenBraceToken && isBlockOpenBrace(i - 1)) ||
        (prev.kind === K.CloseBraceToken && prev.match >= 0 && isBlockOpenBrace(prev.match)) ||
        (tok.lineBreak && !continuesAcrossLineBreak(K, tok.kind, tok.text) && !(prevContinuesExpr(K, prev.kind) && !topicIndices.has(i - 1)))) {
        stmtStarts.add(tok.start)
      }
    }
    if (tok.kind === K.OpenParenToken) delims.push("(")
    else if (tok.kind === K.CloseParenToken) { if (delims[delims.length - 1] === "(") delims.pop() }
    else if (tok.kind === K.OpenBracketToken) delims.push("[")
    else if (tok.kind === K.CloseBracketToken) { if (delims[delims.length - 1] === "[") delims.pop() }
    else if (tok.kind === K.OpenBraceToken) delims.push(isBlockOpenBrace(i) ? "block" : "exprBrace")
    else if (tok.kind === K.CloseBraceToken) { if (delims[delims.length - 1] === "block" || delims[delims.length - 1] === "exprBrace") delims.pop() }
  }
  return { ranges, stmtStarts }
}

export function isInEffect(pos: number, ranges: readonly EffectRange[]): boolean {
  let best: EffectRange | undefined
  for (const r of ranges) {
    if (pos >= r.start && pos < r.end) {
      if (!best || (r.end - r.start) < (best.end - best.start)) best = r
    }
  }
  return best?.effect ?? false
}
