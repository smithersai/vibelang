// Recognizing schema declarations over the shared scanner tokens, as the Go parser dispatches them
// (parseVibeLangDeclaration's schema case): `schema service`, `schema data`, `schema error`, the alias
// `schema Name = Type` and the struct `schema Name { fields }`, with their modifiers and extents.
import type { LowerContext, SyntaxKinds, Token } from "vibelang-lang-mapper"

export type Kind = "struct" | "alias" | "error" | "data" | "service"

export interface Decl {
  readonly kind: Kind
  /** Token index and offset of `schema`. */
  readonly at: number
  readonly start: number
  readonly exported: boolean
  readonly abstract: boolean
  /** The name token: raw text and range. */
  readonly nameIdx: number
  readonly nameStart: number
  readonly nameEnd: number
  readonly raw: string
  /** After the name, or after type parameters when the form reads them. */
  readonly head: number
  /** Token index of the body's `{` (struct, data, error), or of `=` (alias); -1 for none. */
  readonly open: number
  /** The declaration's end (node.End()). */
  end: number
}

export function isWord(K: SyntaxKinds, t: Token | undefined): boolean {
  return !!t && (t.kind === K.Identifier || t.kind >= K.AbstractKeyword && t.kind <= K.LastKeyword)
}

/** The token after balanced type parameters starting at i (a `<`), or i when there are none. */
export function skipTypeParameters(K: SyntaxKinds, tokens: readonly Token[], i: number): number {
  if (tokens[i]?.kind !== K.LessThanToken) return i
  let depth = 0
  for (let j = i; j < tokens.length; j++) {
    const k = tokens[j].kind
    if (k === K.LessThanToken) depth++
    else if (k === K.GreaterThanToken) depth--
    else if (k === K.GreaterThanGreaterThanToken) depth -= 2
    else if (k === K.GreaterThanGreaterThanGreaterThanToken) depth -= 3
    else if ((k === K.OpenParenToken || k === K.OpenBracketToken || k === K.OpenBraceToken) && tokens[j].match > j) j = tokens[j].match
    if (depth <= 0) return j + 1
  }
  return tokens.length
}

const modifierWords = new Set(["export", "default", "declare", "abstract"])

function modifierBefore(tokens: readonly Token[], i: number, word: string): boolean {
  for (let j = i - 1; j >= 0 && modifierWords.has(tokens[j].text); j--) if (tokens[j].text === word) return true
  return false
}

/** The schema declaration whose `schema` keyword is token i. */
export function declAt(K: SyntaxKinds, tokens: readonly Token[], i: number, cook: (raw: string) => string): Decl | undefined {
  const next = tokens[i + 1], after = tokens[i + 2]
  let kind: Kind | undefined, nameIdx = i + 1
  for (const word of ["service", "data", "error"] as const) {
    if (next?.kind === K.Identifier && next.text === word && !next.lineBreak && isWord(K, after) && !after.lineBreak) { kind = word; nameIdx = i + 2 }
  }
  if (!isWord(K, tokens[nameIdx])) return undefined
  const name = tokens[nameIdx]
  const base = { at: i, start: tokens[i].start, exported: modifierBefore(tokens, i, "export"), abstract: modifierBefore(tokens, i, "abstract"), nameIdx, nameStart: name.start, nameEnd: name.end, raw: name.text }
  const raw = cook(name.text)
  if (kind === "service") return { ...base, raw, kind, head: name.end, open: -1, end: name.end }
  let j = skipTypeParameters(K, tokens, nameIdx + 1)
  if (kind === "error") {
    if (tokens[nameIdx + 1]?.lineBreak) j = nameIdx + 1
    return errorExtent(K, tokens, { ...base, raw, kind, head: j > nameIdx + 1 ? tokens[j - 1].end : name.end, open: -1, end: name.end }, j)
  }
  const head = j > nameIdx + 1 ? tokens[j - 1].end : name.end
  if (!kind && tokens[j]?.kind === K.EqualsToken) return { ...base, raw, kind: "alias", head, open: j, end: head }
  const open = tokens[j]?.kind === K.OpenBraceToken ? j : -1
  const last = tokens[tokens.length - 1].end
  let end = open < 0 ? head : tokens[open].match > open ? tokens[tokens[open].match].end : last
  const close = open >= 0 ? tokens[open].match : j - 1
  if (open >= 0 && close > open && tokens[close + 1]?.kind === K.SemicolonToken) end = tokens[close + 1].end
  return { ...base, raw, kind: kind ?? "struct", head, open, end }
}

/** An error's heritage clauses run to its body's `{`, or to the end of the line without a body. */
function errorExtent(K: SyntaxKinds, tokens: readonly Token[], d: Decl, j: number): Decl {
  let k = j
  if (tokens[k]?.kind === K.ExtendsKeyword || tokens[k]?.kind === K.ImplementsKeyword) {
    while (k < tokens.length && tokens[k].kind !== K.OpenBraceToken && (k === j || !tokens[k].lineBreak) && tokens[k].kind !== K.SemicolonToken) {
      if ((tokens[k].kind === K.OpenParenToken || tokens[k].kind === K.OpenBracketToken) && tokens[k].match > k) k = tokens[k].match
      else if (tokens[k].kind === K.LessThanToken) { k = skipTypeParameters(K, tokens, k); continue }
      k++
    }
  }
  const open = tokens[k]?.kind === K.OpenBraceToken && !(k > j && tokens[k].lineBreak && false) ? k : -1
  const end = open < 0 ? tokens[k - 1].end : tokens[open].match > open ? tokens[tokens[open].match].end : tokens[tokens.length - 1].end
  return { ...d, open, end }
}

/** The `mutable` words of a class body: a member start followed on its line by a member name (parseVibeLangMutable). */
export function mutables(cx: LowerContext, open: number, word = "mutable", to = -1): Set<number> {
  const K = cx.ts.SyntaxKind, tokens = cx.tokens, found = new Set<number>()
  const close = to >= 0 ? to : tokens[open].match > open ? tokens[open].match : tokens.length
  for (let i = open + 1; i < close; i++) {
    const t: Token = tokens[i], prev = tokens[i - 1], next = tokens[i + 1]
    if (t.kind !== K.Identifier || t.text !== word || !next || next.lineBreak) continue
    if (!(t.lineBreak || [K.OpenBraceToken, K.SemicolonToken, K.CommaToken].includes(prev.kind) || word === "effect" && prev.kind === K.ReadonlyKeyword)) continue
    if (next.kind === K.Identifier || next.kind === K.StringLiteral || next.kind === K.NumericLiteral || next.kind === K.OpenBracketToken ||
      next.kind >= K.FirstKeyword && next.kind <= K.LastKeyword) found.add(t.start)
  }
  return found
}


/**
 * The insides of computed member keys in tokens (from, to), which may hold other packs' syntax (`[try x]`,
 * `[match (x) {..}]`): keys are written from the source, so the parse reads `[0]`. Index signatures stay.
 */
export function computedKeys(cx: LowerContext, from: number, to: number): [number, number][] {
  const K = cx.ts.SyntaxKind, tokens = cx.tokens, out: [number, number][] = []
  const starts = (j: number): boolean => tokens[j].lineBreak || [K.OpenBraceToken, K.SemicolonToken, K.CommaToken].includes(tokens[j - 1].kind)
  for (let i = from + 1; i < to; i++) {
    const t = tokens[i], prev = tokens[i - 1]
    if (t.kind !== K.OpenBracketToken || t.match <= i) continue
    const member = starts(i) || (prev.kind === K.ReadonlyKeyword || prev.text === "mutable") && !t.lineBreak && starts(i - 1)
    const after = tokens[t.match + 1]?.kind
    if (member && tokens[i + 2]?.kind !== K.ColonToken && (after === K.ColonToken || after === K.QuestionToken || after === K.OpenParenToken)) {
      out.push([t.end, tokens[t.match].start])
      i = t.match
    }
  }
  return out
}
