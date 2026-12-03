// Hack pipe operator `|>` with `%` topic binding (VIP-23, vibelang_pipes.go, pipes.go).
// Targets `effect`: pipes outside effect bodies lower to `(() => { const $topic = left; return right })()`,
// pipes inside effect bodies lower to `(yield* $run(effect { const $topic = left; return right }))` (which
// the effect pack lowers to `$gen(function* () { ... })` with full `try`/`catch`/`this` support), and D272
// curried stages `x |> f(args)(%)` lower to `(x).pipe(f(args))`.
import type { LowerContext, Token, ts } from "vibelang-lang-mapper"
import { computeEffectRanges, isInEffect } from "./pipe-context.ts"
import { endsOperand, findTopicTokens, isAssignOp, isPipeBar, jsxExcludedRanges, matchArrowHeader, scanConditionalRest, scanExprEnd, scanLeftStart } from "./pipe-scan.ts"

export const CodePipe = 2301
const PreludeModule = "vibelang-ts-mapper/prelude"

const MSG_MISSING_TOPIC = "A pipe body must use its topic (%); the input value would otherwise be discarded."
const MSG_STRAY_TOPIC = "A pipe topic (%) can only appear inside a pipe body."
const MSG_ARROW_BODY = "An arrow cannot stand unparenthesized as a whole pipe body. Put parentheses around the arrow: x |> (() => %)."
const MSG_YIELD_BODY = "A yield expression cannot stand unparenthesized as a whole pipe body. Put parentheses around it: x |> (yield %)."
const MSG_ASSIGN_BODY = "An assignment cannot stand unparenthesized as a whole pipe body. Put parentheses around it: x |> (y = %)."
const MSG_CONDITIONAL = "A conditional cannot stand unparenthesized at either end of a pipe. Write (x |> f(%)) ? a : b to test the pipe's result, or x |> (f(%) ? a : b) to make the conditional the body."

const NON_EXPR_STARTS = new Set([
  "export", "import", "const", "let", "var", "return", "if", "for", "while", "switch", "break", "continue",
  "throw", "finally", "debugger", "interface", "enum",
])

interface PipeNode {
  readonly startTok: number
  readonly leftEndTok: number
  readonly barIdx: number
  readonly rightStartTok: number
  readonly rightEndTok: number
  readonly leftPipe?: PipeNode
  readonly nestedInLeft: PipeNode[]
  readonly nestedInRight: PipeNode[]
  readonly curried?: { readonly stageStartTok: number; readonly stageEndTok: number }
  readonly coveringDiag?: { readonly start: number; readonly end: number; readonly message: string }
  readonly topics: Token[]
}

/** Checks D272 curried stage: `[rightStart..rightEnd]` is `stage(%)` where `stage` is a non-optional call without `%`. */
function matchCurriedStage(t: typeof ts, tokens: readonly Token[], start: number, end: number, topicIndices: ReadonlySet<number>): { stageStartTok: number; stageEndTok: number } | undefined {
  const K = t.SyntaxKind
  if (end - start < 4 || tokens[end].kind !== K.CloseParenToken) return undefined
  const open = tokens[end].match
  if (open <= start || open + 2 !== end || !topicIndices.has(open + 1)) return undefined
  const before = tokens[open - 1]
  if (!before || before.kind === K.QuestionDotToken || before.kind === K.GreaterThanToken || before.kind !== K.CloseParenToken) return undefined
  const stageOpen = before.match
  if (stageOpen <= start) return undefined
  const beforeStageOpen = tokens[stageOpen - 1]
  if (!beforeStageOpen || beforeStageOpen.kind === K.QuestionDotToken ||
    beforeStageOpen.kind === K.OpenParenToken || beforeStageOpen.kind === K.CommaToken) return undefined
  for (let k = start; k < open; k++) if (topicIndices.has(k)) return undefined
  return { stageStartTok: start, stageEndTok: open - 1 }
}

/** Whether `[start..end]` runs a call/new/tagged template (outside nested functions/classes), blocking D272. */
function runsCallInRange(t: typeof ts, tokens: readonly Token[], start: number, end: number): boolean {
  const K = t.SyntaxKind
  for (let i = start; i <= end; i++) {
    const tok = tokens[i]
    if (tok.kind === K.FunctionKeyword || tok.kind === K.ClassKeyword) {
      let j = i + 1
      while (j <= end && tokens[j].kind !== K.OpenBraceToken) j++
      if (j <= end && tokens[j].match >= 0) { i = tokens[j].match; continue }
      break
    }
    if (tok.kind === K.EqualsGreaterThanToken) {
      if (tokens[i + 1]?.kind === K.OpenBraceToken && tokens[i + 1].match >= 0) { i = tokens[i + 1].match; continue }
      break
    }
    if (tok.kind === K.NewKeyword) return true
    if (tok.kind === K.OpenParenToken && i > start && (endsOperand(t, tokens, i - 1, new Set()) || tokens[i - 1].kind === K.GreaterThanToken)) return true
    if ((tok.kind === K.NoSubstitutionTemplateLiteral || tok.kind === K.TemplateHead) && i > start && endsOperand(t, tokens, i - 1, new Set())) return true
  }
  return false
}

function isFunctionLiteralRange(t: typeof ts, tokens: readonly Token[], start: number, end: number, jsx: boolean): boolean {
  const K = t.SyntaxKind
  let s = start, e = end
  while (s < e && tokens[s].kind === K.OpenParenToken && tokens[s].match === e) { s++; e-- }
  if (s > e) return false
  if (tokens[s].kind === K.FunctionKeyword || (tokens[s].kind === K.AsyncKeyword && tokens[s + 1]?.kind === K.FunctionKeyword)) return true
  if (tokens[s].text === "effect" && (tokens[s + 1]?.kind === K.FunctionKeyword || tokens[s + 1]?.kind === K.OpenBraceToken)) return true
  return matchArrowHeader(t, tokens, s, e + 1, jsx, false) >= 0
}

/** Parses all PipeNodes inside token range `[from, to)`, returning top-level pipes in source order. */
function parsePipesInRange(
  t: typeof ts, tokens: readonly Token[], from: number, to: number, jsx: boolean,
  excluded: readonly [number, number][], topicIndices: ReadonlySet<number>,
): PipeNode[] {
  const K = t.SyntaxKind
  const result: PipeNode[] = []
  let i = from
  while (i < to) {
    const tok = tokens[i]
    if ((tok.kind === K.OpenParenToken || tok.kind === K.OpenBracketToken || tok.kind === K.OpenBraceToken || tok.kind === K.TemplateHead) &&
      tok.match >= 0 && tok.match < to) {
      result.push(...parsePipesInRange(t, tokens, i + 1, tok.match, jsx, excluded, topicIndices))
      i = tok.match + 1
      continue
    }
    if (!isPipeBar(t, tokens, i, excluded)) { i++; continue }
    const leftStart = scanLeftStart(t, tokens, i - 1, from, topicIndices)
    if (leftStart >= i) { i += 2; continue }
    const stolenLeft: PipeNode[] = []
    while (result.length && result[result.length - 1].startTok >= leftStart) stolenLeft.unshift(result.pop()!)
    let curLeftStart = leftStart, curLeftEnd = i - 1
    let curLeftPipe: PipeNode | undefined
    let nestedInLeft = stolenLeft
    let curriedAllowed = !runsCallInRange(t, tokens, curLeftStart, curLeftEnd) && !isFunctionLiteralRange(t, tokens, curLeftStart, curLeftEnd, jsx)
    let barIdx = i

    while (barIdx < to && isPipeBar(t, tokens, barIdx, excluded)) {
      const rightStart = barIdx + 2
      if (rightStart >= to) { i = barIdx + 2; break }
      const rTok = tokens[rightStart]
      if (rTok.kind === K.SemicolonToken || rTok.kind === K.CloseParenToken || rTok.kind === K.CloseBracketToken ||
        rTok.kind === K.CloseBraceToken || rTok.kind === K.CommaToken ||
        (NON_EXPR_STARTS.has(rTok.text) && rTok.kind >= K.FirstKeyword && rTok.kind <= K.LastKeyword &&
          !(rTok.kind === K.ImportKeyword && (tokens[rightStart + 1]?.kind === K.OpenParenToken || tokens[rightStart + 1]?.kind === K.DotToken)))) {
        i = rightStart; break
      }

      let rightEnd: number
      let coveringDiag: PipeNode["coveringDiag"]
      let canChain = true
      const inCondConsequent = curLeftStart > from && tokens[curLeftStart - 1].kind === K.QuestionToken

      const arrowIdx = matchArrowHeader(t, tokens, rightStart, to, jsx, inCondConsequent)
      if (arrowIdx >= 0) {
        const bodyIdx = arrowIdx + 1
        if (bodyIdx < to && tokens[bodyIdx].kind === K.OpenBraceToken && tokens[bodyIdx].match >= 0 && tokens[bodyIdx].match < to) {
          rightEnd = tokens[bodyIdx].match
        } else {
          const inner = scanExprEnd(t, tokens, bodyIdx, to, jsx, excluded, topicIndices, true, false)
          rightEnd = inner.end
          if (rightEnd + 1 < to && tokens[rightEnd + 1].kind === K.QuestionToken) {
            rightEnd = scanConditionalRest(t, tokens, rightEnd + 1, to, jsx, excluded, topicIndices)
          }
        }
        coveringDiag = { start: tokens[rightStart].start, end: tokens[rightEnd].end, message: MSG_ARROW_BODY }
        canChain = false
      } else if (rTok.kind === K.YieldKeyword) {
        const afterYield = tokens[rightStart + 1]?.kind === K.AsteriskToken ? rightStart + 2 : rightStart + 1
        rightEnd = scanExprEnd(t, tokens, afterYield, to, jsx, excluded, topicIndices, true, false).end
        coveringDiag = { start: tokens[rightStart].start, end: tokens[rightEnd].end, message: MSG_YIELD_BODY }
        canChain = false
      } else {
        const scanned = scanExprEnd(t, tokens, rightStart, to, jsx, excluded, topicIndices, false, false)
        rightEnd = scanned.end
        if (scanned.openCatchArrow) canChain = false
        if (canChain && rightEnd + 1 < to && isAssignOp(K, tokens[rightEnd + 1].kind)) {
          rightEnd = scanExprEnd(t, tokens, rightEnd + 2, to, jsx, excluded, topicIndices, true, false).end
          coveringDiag = { start: tokens[rightStart].start, end: tokens[rightEnd].end, message: MSG_ASSIGN_BODY }
          canChain = false
        } else if (canChain && rightEnd + 1 < to && tokens[rightEnd + 1].kind === K.QuestionToken) {
          const qTok = tokens[rightEnd + 1]
          coveringDiag = { start: qTok.start, end: qTok.end, message: MSG_CONDITIONAL }
          rightEnd = scanConditionalRest(t, tokens, rightEnd + 1, to, jsx, excluded, topicIndices)
          canChain = false
        }
      }

      const nestedInRight = parsePipesInRange(t, tokens, rightStart, rightEnd + 1, jsx, excluded, topicIndices)
      const ownedByNestedBody = (idx: number): boolean => {
        const check = (p: PipeNode): boolean => {
          if (idx >= p.rightStartTok && idx <= p.rightEndTok) return true
          return (p.leftPipe ? check(p.leftPipe) : false) || p.nestedInLeft.some(check) || p.nestedInRight.some(check)
        }
        return nestedInRight.some(check)
      }
      const topics: Token[] = []
      for (let k = rightStart; k <= rightEnd; k++) {
        if (topicIndices.has(k) && !ownedByNestedBody(k)) topics.push(tokens[k])
      }
      const curried = curriedAllowed && !coveringDiag && !nestedInRight.length
        ? matchCurriedStage(t, tokens, rightStart, rightEnd, topicIndices)
        : undefined
      const node: PipeNode = {
        startTok: curLeftStart, leftEndTok: curLeftEnd, barIdx, rightStartTok: rightStart, rightEndTok: rightEnd,
        leftPipe: curLeftPipe, nestedInLeft, nestedInRight, curried, coveringDiag, topics,
      }
      if (!curried) curriedAllowed = false
      curLeftPipe = node
      curLeftEnd = rightEnd
      nestedInLeft = []
      i = rightEnd + 1
      if (canChain && i < to && isPipeBar(t, tokens, i, excluded)) barIdx = i
      else break
    }
    if (curLeftPipe) result.push(curLeftPipe)
  }
  return result
}

/** Lowers all Hack pipe `|>` expressions in `ctx`, skipping `excludedRanges` (inline module bodies). */
export function lowerPipes(ctx: LowerContext, excludedRanges: readonly [number, number][]): void {
  const hasPipe = ctx.source.includes("|>")
  if (!hasPipe && !ctx.source.includes("%")) return
  const t = ctx.ts, tokens = ctx.tokens
  const jsx = ctx.file.virtualExtension === ".tsx"
  const excluded: [number, number][] = jsx
    ? [...excludedRanges, ...jsxExcludedRanges(t, ctx.source, tokens, excludedRanges)]
    : [...excludedRanges]
  const topicIndices = findTopicTokens(t, tokens, excluded)
  const pipes = hasPipe ? parsePipesInRange(t, tokens, 0, tokens.length, jsx, excluded, topicIndices) : []
  // Report stray `%` topics outside any pipe body as SX2301 (unless in supplemental view).
  if (!ctx.file.supplemental && topicIndices.size) {
    const inAnyPipeBody = (idx: number): boolean => {
      const check = (p: PipeNode): boolean =>
        (idx >= p.rightStartTok && idx <= p.rightEndTok) ||
        (p.leftPipe ? check(p.leftPipe) : false) || p.nestedInLeft.some(check) || p.nestedInRight.some(check)
      return pipes.some(check)
    }
    for (const idx of topicIndices) {
      if (!inAnyPipeBody(idx)) {
        const tok = tokens[idx]
        ctx.report({ start: tok.start, length: tok.end - tok.start, code: CodePipe, message: MSG_STRAY_TOPIC })
      }
    }
  }
  if (!pipes.length) return

  const { ranges, stmtStarts } = computeEffectRanges(t, tokens, jsx, excluded, topicIndices)
  const preludeModule = typeof ctx.options.preludeModule === "string" ? ctx.options.preludeModule : PreludeModule
  const usedStmtStarts = new Set<number>()

  const emitPipe = (pipe: PipeNode): void => {
    const leftStart = tokens[pipe.startTok].start
    const leftEnd = tokens[pipe.leftEndTok].end
    const rightStart = tokens[pipe.rightStartTok].start
    const rightEnd = tokens[pipe.rightEndTok].end
    const barTok = tokens[pipe.barIdx]

    if (pipe.coveringDiag && !ctx.file.supplemental) {
      ctx.report({
        start: pipe.coveringDiag.start,
        length: Math.max(0, pipe.coveringDiag.end - pipe.coveringDiag.start),
        code: CodePipe,
        message: pipe.coveringDiag.message,
      })
    }

    if (pipe.curried) {
      const stageStart = tokens[pipe.curried.stageStartTok].start
      const stageEnd = tokens[pipe.curried.stageEndTok].end
      ctx.edit.insert(leftStart, "(")
      if (pipe.leftPipe) emitPipe(pipe.leftPipe)
      for (const p of pipe.nestedInLeft) emitPipe(p)
      ctx.edit.replace(leftEnd, stageStart, ").pipe(")
      for (const p of pipe.nestedInRight) emitPipe(p)
      ctx.edit.replace(stageEnd, rightEnd, ")")
      return
    }

    if (pipe.topics.length === 0) {
      if (!pipe.coveringDiag && !ctx.file.supplemental) {
        ctx.report({ start: barTok.start, length: 2, code: CodePipe, message: MSG_MISSING_TOPIC })
      }
      return
    }

    const topic = ctx.scope.fresh("$topic")
    const inEffect = isInEffect(leftStart, ranges)
    const guard = inEffect && stmtStarts.has(leftStart) && !usedStmtStarts.has(leftStart)
    if (guard) usedStmtStarts.add(leftStart)

    if (inEffect) {
      const run = ctx.prelude.use(preludeModule, "$run")
      ctx.edit.insert(leftStart, `${guard ? ";" : ""}(yield* ${run}(effect { const ${topic} = `)
    } else {
      ctx.edit.insert(leftStart, `(() => { const ${topic} = `)
    }
    if (pipe.leftPipe) emitPipe(pipe.leftPipe)
    for (const p of pipe.nestedInLeft) emitPipe(p)
    ctx.edit.replace(leftEnd, rightStart, "; return ")
    for (const tok of pipe.topics) ctx.edit.replace(tok.start, tok.end, topic)
    for (const p of pipe.nestedInRight) emitPipe(p)
    ctx.edit.insert(rightEnd, inEffect ? " }))" : " })()")
  }

  for (const pipe of pipes) emitPipe(pipe)
}
