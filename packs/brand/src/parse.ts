// Token-level recognition of VIP-83 `brand` declarations and `expr is Brand` narrowing: a line-for-line port
// of typescript/tsc/internal/vibelangmapper/brand.go (parseBrandDecl, scanWherePredicate,
// markTypeContextTokens, findIsExpressionLHSStart and helpers) over lang-mapper's shared scanner tokens.
import type { PackDiagnostic, SyntaxKind, SyntaxKinds, Token } from "vibelang-lang-mapper"

// Codes are the number after the pack's prefix: BR8301 and so on (EK8301 in the Go mapper, see packs/brand/codes.json).
export const CodeBrandNominalIs = 8301
export const CodeBrandExportDefault = 8302
export const CodeBrandInvalidDecl = 8303
export const CodeBrandImpurePredicate = 8304
export const CodeBrandIncompatibleComposition = 8306

export type Kind = "nominal" | "subtype" | "refined" | "composed"

export interface Operand { name: string; start: number; end: number }

export interface Decl {
  startPos: number; endPos: number; startTokIdx: number; endTokIdx: number
  exported: boolean; exportStart: number; exportEnd: number; defaultExport: boolean; global: boolean
  name: string; nameStart: number; nameEnd: number
  baseStart: number; baseEnd: number; baseText: string
  hasWhere: boolean; predStart: number; predEnd: number; predStartIdx: number; predEndIdx: number
  operands: Operand[]; kind: Kind; invalid: boolean
}

// TypeScript-Go classifies these as contextual keywords; the JavaScript scanner returns identifiers.
const GO_CONTEXTUAL = new Set(["immediate", "source"])

/** SyntaxKind of the host's typescript module, set by lower() before any parse. */
export let K: SyntaxKinds
export function useKinds(kinds: SyntaxKinds): void { K = kinds }

export const isIdent = (t: Token): boolean => t.kind === K.Identifier && !GO_CONTEXTUAL.has(t.text)
export const isContextual = (t: Token): boolean =>
  t.kind >= K.AbstractKeyword && t.kind <= K.LastKeyword || t.kind === K.Identifier && GO_CONTEXTUAL.has(t.text)
const isWordToken = (t: Token, word: string): boolean => isIdent(t) && t.text === word

export function isDeclStart(tokens: readonly Token[], i: number): boolean {
  if (i === 0 || tokens[i].lineBreak) return true
  const prev = tokens[i - 1].kind
  return prev === K.SemicolonToken || prev === K.OpenBraceToken || prev === K.CloseBraceToken
}

export function isTypePrevContinuation(k: SyntaxKind): boolean {
  return [K.AmpersandToken, K.BarToken, K.CommaToken, K.EqualsToken, K.QuestionToken, K.ColonToken, K.ExtendsKeyword,
    K.ReadonlyKeyword, K.KeyOfKeyword, K.TypeOfKeyword, K.UniqueKeyword, K.InferKeyword, K.InKeyword, K.OutKeyword,
    K.NewKeyword, K.AssertsKeyword, K.IsKeyword, K.DotToken].includes(k)
}
export const isTypeNextContinuation = (k: SyntaxKind): boolean =>
  [K.AmpersandToken, K.BarToken, K.ExtendsKeyword, K.QuestionToken, K.ColonToken].includes(k)
function isStatementKeywordNotType(k: SyntaxKind): boolean {
  return [K.ConstKeyword, K.LetKeyword, K.VarKeyword, K.FunctionKeyword, K.ClassKeyword, K.InterfaceKeyword,
    K.EnumKeyword, K.ExportKeyword, K.ImportKeyword, K.IfKeyword, K.ForKeyword, K.WhileKeyword, K.DoKeyword,
    K.SwitchKeyword, K.ReturnKeyword, K.ThrowKeyword, K.TryKeyword, K.BreakKeyword, K.ContinueKeyword,
    K.DebuggerKeyword].includes(k)
}

/** Depth bookkeeping shared by the base-type and type-alias scans. */
function trackDepth(k: SyntaxKind, d: number[], angles: boolean): void {
  switch (k) {
    case K.OpenParenToken: d[0]++; break
    case K.CloseParenToken: if (d[0] > 0) d[0]--; break
    case K.OpenBracketToken: d[1]++; break
    case K.CloseBracketToken: if (d[1] > 0) d[1]--; break
    case K.OpenBraceToken: d[2]++; break
    case K.CloseBraceToken: if (d[2] > 0) d[2]--; break
    case K.LessThanToken: if (angles) d[3]++; break
    case K.GreaterThanToken: if (angles && d[3] > 0) d[3]--; break
    case K.GreaterThanGreaterThanToken: if (angles) d[3] = Math.max(0, d[3] - 2); break
    case K.GreaterThanGreaterThanGreaterThanToken: if (angles) d[3] = Math.max(0, d[3] - 3); break
  }
}
const flat = (d: number[]): boolean => d[0] === 0 && d[1] === 0 && d[2] === 0 && d[3] === 0

export function skipBalancedAngle(tokens: readonly Token[], start: number): [number, boolean] {
  let depth = 0
  for (let i = start; i < tokens.length; i++) {
    switch (tokens[i].kind) {
      case K.LessThanToken: depth++; break
      case K.GreaterThanToken: if (--depth === 0) return [i + 1, true]; break
      case K.GreaterThanGreaterThanToken: depth -= 2; if (depth <= 0) return [i + 1, depth === 0]; break
      case K.GreaterThanGreaterThanGreaterThanToken: depth -= 3; if (depth <= 0) return [i + 1, depth === 0]; break
      case K.SemicolonToken: case K.OpenBraceToken: case K.CloseBraceToken: return [0, false]
    }
  }
  return [0, false]
}

/** Parses `[export [default]] [global] brand Name = Base [where pred]` at token i. */
export function parseDecl(tokens: readonly Token[], i: number, text: string): [Decl, number, PackDiagnostic[]] | undefined {
  const n = tokens.length
  let pos = i
  const decl: Decl = { startPos: tokens[i].start, endPos: 0, startTokIdx: i, endTokIdx: 0, exported: false, exportStart: 0,
    exportEnd: 0, defaultExport: false, global: false, name: "", nameStart: 0, nameEnd: 0, baseStart: 0, baseEnd: 0,
    baseText: "", hasWhere: false, predStart: 0, predEnd: 0, predStartIdx: 0, predEndIdx: 0, operands: [], kind: "nominal",
    invalid: false }
  if (pos < n && tokens[pos].kind === K.ExportKeyword) {
    decl.exported = true
    decl.exportStart = tokens[pos].start
    decl.exportEnd = tokens[pos].end
    pos++
    if (pos < n && tokens[pos].kind === K.DefaultKeyword && !tokens[pos].lineBreak) { decl.defaultExport = true; pos++ }
  }
  if (pos < n && (tokens[pos].kind === K.GlobalKeyword || isWordToken(tokens[pos], "global"))) {
    if (pos + 1 < n && isWordToken(tokens[pos + 1], "brand") && !tokens[pos + 1].lineBreak && (pos === i || !tokens[pos].lineBreak)) {
      decl.global = true
      pos++
    }
  }
  if (pos >= n || !isWordToken(tokens[pos], "brand")) return undefined
  if (pos > i && tokens[pos].lineBreak) return undefined
  const brandTokIdx = pos++
  if (pos >= n || !isIdent(tokens[pos]) || tokens[pos].lineBreak) return undefined
  decl.name = tokens[pos].text
  decl.nameStart = tokens[pos].start
  decl.nameEnd = tokens[pos].end
  pos++
  const diags: PackDiagnostic[] = []
  if (pos < n && tokens[pos].kind === K.LessThanToken && !tokens[pos].lineBreak) {
    const [afterAngle, ok] = skipBalancedAngle(tokens, pos)
    if (!ok || afterAngle >= n || tokens[afterAngle].kind !== K.EqualsToken) return undefined
    diags.push({ start: tokens[pos].start, length: tokens[afterAngle - 1].end - tokens[pos].start, code: CodeBrandInvalidDecl,
      message: "Generic `brand` declarations are not supported yet." })
    decl.invalid = true
    pos = afterAngle
  }
  if (pos >= n || tokens[pos].kind !== K.EqualsToken) return undefined
  if (decl.defaultExport) {
    diags.push({ start: tokens[i].start, length: tokens[brandTokIdx].end - tokens[i].start, code: CodeBrandExportDefault,
      message: "`export default brand` is not allowed; declare `brand " + decl.name + " = ...` and `export { " + decl.name + " as default }`." })
  }
  pos++
  const baseStartIdx = pos
  const depth = [0, 0, 0, 0]
  const topAmps: number[] = []
  for (; pos < n; pos++) {
    const tok = tokens[pos]
    if (flat(depth)) {
      if (pos > baseStartIdx) {
        if (isWordToken(tok, "where") || tok.kind === K.SemicolonToken || tok.kind === K.CloseBraceToken) break
        if (tok.lineBreak && !isTypePrevContinuation(tokens[pos - 1].kind) && !isTypeNextContinuation(tok.kind)) break
        if (tok.kind === K.AmpersandToken) topAmps.push(pos)
      } else if (tok.kind === K.SemicolonToken || tok.kind === K.CloseBraceToken ||
        tok.lineBreak && (isStatementKeywordNotType(tok.kind) || isWordToken(tok, "where"))) break
    }
    trackDepth(tok.kind, depth, true)
  }
  const baseEndIdx = pos - 1
  if (baseEndIdx < baseStartIdx) {
    diags.push({ start: tokens[i].start, length: tokens[pos - 1].end - tokens[i].start, code: CodeBrandInvalidDecl,
      message: "Incomplete `brand` declaration: expected a base type after `=`." })
    decl.invalid = true
  } else {
    decl.baseStart = tokens[baseStartIdx].start
    decl.baseEnd = tokens[baseEndIdx].end
    decl.baseText = text.slice(decl.baseStart, decl.baseEnd)
    if (topAmps.length) decl.operands = parseComposedOperands(tokens, baseStartIdx, baseEndIdx, topAmps, text) ?? []
  }
  if (pos < n && isWordToken(tokens[pos], "where")) {
    decl.hasWhere = true
    const whereIdx = pos++
    const predStartIdx = pos
    const scanned = scanWherePredicate(tokens, predStartIdx)
    if (!scanned) {
      diags.push({ start: tokens[whereIdx].start, length: tokens[whereIdx].end - tokens[whereIdx].start, code: CodeBrandInvalidDecl,
        message: "Incomplete `brand` declaration: expected a refinement predicate after `where`." })
      decl.invalid = true
    } else {
      const [predEndIdx, nextPos] = scanned
      decl.predStartIdx = predStartIdx
      decl.predEndIdx = predEndIdx
      decl.predStart = tokens[predStartIdx].start
      decl.predEnd = tokens[predEndIdx].end
      pos = nextPos
      for (let k = predStartIdx; k <= predEndIdx; k++) {
        if (k > predStartIdx && (tokens[k - 1].kind === K.DotToken || tokens[k - 1].kind === K.QuestionDotToken)) continue
        const kind = tokens[k].kind
        if (kind === K.TryKeyword || kind === K.AwaitKeyword || kind === K.ThrowKeyword) {
          diags.push({ start: tokens[k].start, length: tokens[k].end - tokens[k].start, code: CodeBrandImpurePredicate,
            message: "A `brand` `where` predicate must be synchronous and pure: `" + tokens[k].text + "` is not allowed here." })
        }
      }
    }
  }
  if (pos < n && tokens[pos].kind === K.SemicolonToken) decl.endPos = tokens[pos++].end
  else decl.endPos = tokens[pos - 1].end
  decl.endTokIdx = pos
  return [decl, pos, diags]
}

function parseComposedOperands(tokens: readonly Token[], startIdx: number, endIdx: number, amps: readonly number[], text: string): Operand[] | undefined {
  const bounds: [number, number][] = []
  let lo = startIdx
  for (const a of amps) { bounds.push([lo, a - 1]); lo = a + 1 }
  bounds.push([lo, endIdx])
  const ops: Operand[] = []
  for (const [b0, b1] of bounds) {
    if (b1 < b0) return undefined
    for (let k = b0; k <= b1; k++) {
      if ((k - b0) % 2 === 0 ? !isIdent(tokens[k]) : tokens[k].kind !== K.DotToken) return undefined
    }
    if ((b1 - b0) % 2 !== 0) return undefined
    const start = tokens[b0].start, end = tokens[b1].end
    ops.push({ name: text.slice(start, end), start, end })
  }
  return ops.length >= 2 ? ops : undefined
}

/** Scans the predicate after `where`: [inclusive end index, next position], or undefined. */
function scanWherePredicate(tokens: readonly Token[], start: number): [number, number] | undefined {
  const n = tokens.length
  if (start >= n || tokens[start].kind === K.SemicolonToken || tokens[start].kind === K.CloseBraceToken) return undefined
  let pos = start
  if (tokens[pos].kind === K.FunctionKeyword) {
    pos++
    if (pos < n && isIdent(tokens[pos])) pos++
    if (pos < n && tokens[pos].kind === K.OpenParenToken && tokens[pos].match >= 0) pos = tokens[pos].match + 1
    for (; pos < n && tokens[pos].kind !== K.OpenBraceToken; pos++) if (tokens[pos].kind === K.SemicolonToken) return undefined
    if (pos < n && tokens[pos].match >= 0) return [tokens[pos].match, tokens[pos].match + 1]
    return undefined
  }
  let bodyStart = -1
  if (tokens[pos].kind === K.OpenParenToken && tokens[pos].match >= 0) {
    const arrow = findArrowAfterParams(tokens, tokens[pos].match + 1)
    if (arrow >= 0) bodyStart = arrow + 1
  } else if (isIdent(tokens[pos]) && pos + 1 < n && tokens[pos + 1].kind === K.EqualsGreaterThanToken && !tokens[pos + 1].lineBreak) {
    bodyStart = pos + 2
  }
  if (bodyStart >= 0) {
    if (bodyStart >= n) return undefined
    if (tokens[bodyStart].kind === K.OpenBraceToken && tokens[bodyStart].match >= 0) return [tokens[bodyStart].match, tokens[bodyStart].match + 1]
    pos = bodyStart
  }
  let parenD = 0, brackD = 0, braceD = 0
  for (; pos < n; pos++) {
    const tok = tokens[pos]
    if (parenD === 0 && brackD === 0 && braceD === 0 && pos > start) {
      if (tok.kind === K.SemicolonToken || tok.kind === K.CloseBraceToken) break
      if (tok.lineBreak && !isExprPrevContinuation(tokens[pos - 1].kind) && !isExprNextContinuation(tok.kind)) break
    }
    switch (tok.kind) {
      case K.OpenParenToken: parenD++; break
      case K.CloseParenToken:
        if (parenD === 0) return pos === start ? undefined : [pos - 1, pos]
        parenD--
        break
      case K.OpenBracketToken: brackD++; break
      case K.CloseBracketToken:
        if (brackD === 0) return pos === start ? undefined : [pos - 1, pos]
        brackD--
        break
      case K.OpenBraceToken: braceD++; break
      case K.CloseBraceToken: if (braceD > 0) braceD--; break
    }
  }
  return pos <= start ? undefined : [pos - 1, pos]
}

function findArrowAfterParams(tokens: readonly Token[], afterParen: number): number {
  const n = tokens.length
  if (afterParen >= n) return -1
  if (tokens[afterParen].kind === K.EqualsGreaterThanToken && !tokens[afterParen].lineBreak) return afterParen
  if (tokens[afterParen].kind !== K.ColonToken) return -1
  const depth = [0, 0, 0, 0]
  for (let i = afterParen + 1; i < n; i++) {
    const kind = tokens[i].kind
    if (flat(depth)) {
      if (kind === K.EqualsGreaterThanToken) return i
      if (kind === K.SemicolonToken || kind === K.OpenBraceToken) return -1
    }
    if (kind === K.LessThanToken) depth[3]++
    else if (kind === K.GreaterThanToken) { if (depth[3] > 0) depth[3]-- }
    else trackDepth(kind, depth, false)
  }
  return -1
}

function isExprPrevContinuation(k: SyntaxKind): boolean {
  return [K.EqualsGreaterThanToken, K.AmpersandAmpersandToken, K.BarBarToken, K.QuestionQuestionToken, K.PlusToken,
    K.MinusToken, K.AsteriskToken, K.SlashToken, K.PercentToken, K.AsteriskAsteriskToken, K.EqualsEqualsToken,
    K.ExclamationEqualsToken, K.EqualsEqualsEqualsToken, K.ExclamationEqualsEqualsToken, K.LessThanToken,
    K.LessThanEqualsToken, K.GreaterThanToken, K.GreaterThanEqualsToken, K.AmpersandToken, K.BarToken, K.CaretToken,
    K.LessThanLessThanToken, K.GreaterThanGreaterThanToken, K.GreaterThanGreaterThanGreaterThanToken, K.QuestionToken,
    K.ColonToken, K.CommaToken, K.DotToken, K.QuestionDotToken, K.ExclamationToken, K.TildeToken, K.TypeOfKeyword,
    K.VoidKeyword, K.InstanceOfKeyword, K.InKeyword, K.IsKeyword].includes(k)
}
function isExprNextContinuation(k: SyntaxKind): boolean {
  return [K.DotToken, K.QuestionDotToken, K.AmpersandAmpersandToken, K.BarBarToken, K.QuestionQuestionToken,
    K.QuestionToken, K.ColonToken, K.EqualsEqualsToken, K.ExclamationEqualsToken, K.EqualsEqualsEqualsToken,
    K.ExclamationEqualsEqualsToken, K.LessThanToken, K.LessThanEqualsToken, K.GreaterThanToken,
    K.GreaterThanEqualsToken, K.AmpersandToken, K.BarToken, K.CaretToken, K.InstanceOfKeyword, K.InKeyword].includes(k)
}
