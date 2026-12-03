// Schema declarations over the shared scanner tokens, as the Go parser dispatches them: `schema service`, `schema
// data`, `schema error`, the alias `schema Name = Type` and the struct `schema Name { fields }`.
import type { LowerContext, SyntaxKinds, Token } from "vibelang-lang-mapper"

export type Kind = "struct" | "alias" | "error" | "data" | "service"

export interface Decl {
  readonly kind: Kind
  /** Token index and offset of `schema`. */
  readonly at: number
  readonly start: number
  readonly exported: boolean
  readonly abstract: boolean
  readonly nameIdx: number
  readonly nameStart: number
  readonly nameEnd: number
  /** The name's value (escapes cooked). */
  readonly raw: string
  /** After the name, or after its type parameters. */
  readonly head: number
  /** Token index of the body's `{`, or of an alias's `=`; -1 for none. */
  readonly open: number
  /** The declaration's end (node.End()). */
  end: number
}

const isWord = (K: SyntaxKinds, t: Token | undefined): boolean => !!t && (t.kind === K.Identifier || t.kind >= K.AbstractKeyword && t.kind <= K.LastKeyword)
const closeOf = (tokens: readonly Token[], i: number): number => tokens[i].match > i ? tokens[i].match : tokens.length

/** The token after balanced type parameters starting at i (a `<`), or i when there are none. */
function skipAngles(K: SyntaxKinds, tokens: readonly Token[], i: number): number {
  if (tokens[i]?.kind !== K.LessThanToken) return i
  const deltas = new Map([[K.LessThanToken, 1], [K.GreaterThanToken, -1], [K.GreaterThanGreaterThanToken, -2], [K.GreaterThanGreaterThanGreaterThanToken, -3]])
  for (let j = i, depth = 0; j < tokens.length; j++) {
    depth += deltas.get(tokens[j].kind) ?? 0
    if (tokens[j].match > j && tokens[j].kind !== K.CloseBraceToken) j = tokens[j].match
    if (depth <= 0) return j + 1
  }
  return tokens.length
}

function modifier(tokens: readonly Token[], i: number, word: string): boolean {
  for (let j = i - 1; j >= 0 && ["export", "default", "declare", "abstract"].includes(tokens[j].text); j--) if (tokens[j].text === word) return true
  return false
}

/** The schema declaration whose `schema` keyword is token i. */
export function declAt(K: SyntaxKinds, tokens: readonly Token[], i: number, cook: (raw: string) => string): Decl | undefined {
  const next = tokens[i + 1], after = tokens[i + 2]
  const kind = (["service", "data", "error"] as const).find(w => next?.kind === K.Identifier && next.text === w && !next.lineBreak && isWord(K, after) && !after.lineBreak)
  const nameIdx = kind ? i + 2 : i + 1, name = tokens[nameIdx]
  if (!isWord(K, name)) return undefined
  const base = { at: i, start: tokens[i].start, exported: modifier(tokens, i, "export"), abstract: modifier(tokens, i, "abstract"), nameIdx,
    nameStart: name.start, nameEnd: name.end, raw: cook(name.text), open: -1, end: name.end, head: name.end }
  if (kind === "service") return { ...base, kind }
  let j = kind === "error" && tokens[nameIdx + 1]?.lineBreak ? nameIdx + 1 : skipAngles(K, tokens, nameIdx + 1)
  const head = j > nameIdx + 1 ? tokens[j - 1].end : name.end
  if (kind === "error" && (tokens[j]?.kind === K.ExtendsKeyword || tokens[j]?.kind === K.ImplementsKeyword)) {
    // The heritage clauses run to the body's `{`, or to the end of the line without a body.
    for (const first = j; j < tokens.length && tokens[j].kind !== K.OpenBraceToken && tokens[j].kind !== K.SemicolonToken && (j === first || !tokens[j].lineBreak);) {
      if (tokens[j].kind === K.LessThanToken) j = skipAngles(K, tokens, j)
      else j = (tokens[j].match > j ? tokens[j].match : j) + 1
    }
  }
  if (!kind && tokens[j]?.kind === K.EqualsToken) return { ...base, kind: "alias", head, open: j, end: head }
  const open = tokens[j]?.kind === K.OpenBraceToken ? j : -1
  const close = open < 0 ? -1 : closeOf(tokens, open)
  let end = open < 0 ? tokens[j - 1].end : tokens[Math.min(close, tokens.length - 1)].end
  if (kind !== "error" && close >= 0 && close < tokens.length && tokens[close + 1]?.kind === K.SemicolonToken) end = tokens[close + 1].end
  return { ...base, kind: kind ?? "struct", head, open, end }
}

/**
 * Text to blank for a TypeScript parse of tokens (from, to): the member words `mutable` (and `effect` with
 * `effect`, both parseVibeLangMutable's shape) and the insides of computed member keys, which may hold other packs'
 * syntax (`[try x]`); the keys are written from the source, so the parse reads `[0]`. Index signatures stay.
 */
export function masks(cx: LowerContext, from: number, to: number, effect = true): [number, number, string][] {
  const K = cx.ts.SyntaxKind, tokens = cx.tokens, out: [number, number, string][] = []
  const starts = (j: number): boolean => tokens[j].lineBreak || [K.OpenBraceToken, K.SemicolonToken, K.CommaToken].includes(tokens[j - 1].kind)
  for (let i = from + 1; i < Math.min(to, tokens.length); i++) {
    const t = tokens[i], prev = tokens[i - 1], next = tokens[i + 1]
    const word = t.kind === K.Identifier && (t.text === "mutable" || effect && t.text === "effect") && next && !next.lineBreak
    if (word && (starts(i) || t.text === "effect" && prev.kind === K.ReadonlyKeyword) &&
      (isWord(K, next) || next.kind === K.StringLiteral || next.kind === K.NumericLiteral || next.kind === K.OpenBracketToken)) out.push([t.start, t.end, ""])
    if (t.kind !== K.OpenBracketToken || t.match <= i) continue
    const member = starts(i) || (prev.kind === K.ReadonlyKeyword || prev.text === "mutable") && !t.lineBreak && starts(i - 1)
    const after = tokens[t.match + 1]?.kind
    if (member && tokens[i + 2]?.kind !== K.ColonToken && (after === K.ColonToken || after === K.QuestionToken || after === K.OpenParenToken)) {
      out.push([t.end, tokens[t.match].start, "0"])
      i = t.match
    }
  }
  return out
}

export { closeOf }
