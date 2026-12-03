// The shared host parser. One scan per stage input with TypeScript's scanner (string, comment, template and
// regex safe, delimiters matched), then a masking pass that blanks every recognized pack keyword to spaces,
// so `typescript`'s createSourceFile yields an AST of the stage input with exact offsets. Both are lazy.
import ts from "typescript"
import type { KeywordDefinition, Token } from "./types.ts"

const K = ts.SyntaxKind

type HostToken = { -readonly [K in keyof Token]: Token[K] }

// TypeScript-Go's contextual keywords that are identifiers in the JavaScript scanner.
const GO_CONTEXTUAL = new Set(["immediate", "source"])

/** A contextual keyword, as TypeScript-Go's scanner classifies it. */
export function isContextual(token: Token): boolean {
  return token.kind >= K.AbstractKeyword && token.kind <= K.LastKeyword ||
    token.kind === K.Identifier && GO_CONTEXTUAL.has(token.text)
}

/** An identifier, as TypeScript-Go's scanner classifies it. */
export function isIdentifier(token: Token): boolean {
  return token.kind === K.Identifier && !GO_CONTEXTUAL.has(token.text)
}

const CONTROL_HEADER = new Set([K.IfKeyword, K.WhileKeyword, K.ForKeyword, K.WithKeyword, K.SwitchKeyword, K.CatchKeyword])
const NOT_BLOCK_AFTER = new Set([K.EqualsToken, K.OpenParenToken, K.OpenBracketToken, K.CommaToken, K.ColonToken,
  K.QuestionToken, K.ReturnKeyword, K.ThrowKeyword, K.YieldKeyword, K.AmpersandAmpersandToken, K.BarBarToken,
  K.QuestionQuestionToken, K.PlusToken, K.MinusToken, K.ExclamationToken])
const NO_REGEX_AFTER = new Set([K.Identifier, K.PrivateIdentifier, K.NumericLiteral, K.BigIntLiteral, K.StringLiteral,
  K.NoSubstitutionTemplateLiteral, K.TemplateTail, K.RegularExpressionLiteral, K.TrueKeyword, K.FalseKeyword,
  K.NullKeyword, K.ThisKeyword, K.SuperKeyword, K.CloseBracketToken, K.PlusPlusToken, K.MinusMinusToken])
const REGEX_AFTER = new Set([K.ReturnKeyword, K.ThrowKeyword, K.CaseKeyword, K.DeleteKeyword, K.VoidKeyword,
  K.TypeOfKeyword, K.YieldKeyword, K.AwaitKeyword, K.InKeyword, K.InstanceOfKeyword, K.OfKeyword, K.NewKeyword,
  K.ElseKeyword, K.DoKeyword, K.TryKeyword, K.IsKeyword])
const BEFORE_EXPRESSION_BRACE = new Set([K.EqualsToken, K.OpenParenToken, K.OpenBracketToken, K.CommaToken, K.ReturnKeyword, K.ColonToken])

function canStartRegex(tokens: readonly HostToken[]): boolean {
  const prev = tokens.at(-1)
  if (!prev) return true
  if (prev.kind === K.CloseParenToken) return prev.controlHeader
  if (prev.kind === K.CloseBraceToken) return !(prev.match > 0 && BEFORE_EXPRESSION_BRACE.has(tokens[prev.match - 1].kind))
  if (NO_REGEX_AFTER.has(prev.kind)) return false
  if (REGEX_AFTER.has(prev.kind)) return true
  return !isContextual(prev)
}

/** Tokenizes text exactly as vibelangmapper.scanBrandTokens does, with TypeScript's scanner. */
export function scanTokens(text: string, jsx: boolean): Token[] {
  const s = ts.createScanner(ts.ScriptTarget.ESNext, true, jsx ? ts.LanguageVariant.JSX : ts.LanguageVariant.Standard, text)
  const tokens: HostToken[] = []
  const parens: number[] = [], brackets: number[] = [], braces: number[] = []
  const templates: { depth: number; head: number }[] = []
  const push = (kind: ts.SyntaxKind, lineBreak: boolean): HostToken => {
    const start = s.getTokenStart(), end = s.getTokenEnd()
    const token: HostToken = { kind, start, end, text: text.slice(start, end), lineBreak, match: -1, controlHeader: false }
    tokens.push(token)
    return token
  }
  for (;;) {
    let kind = s.scan()
    if (kind === K.EndOfFileToken) break
    const lineBreak = s.hasPrecedingLineBreak()
    const template = templates.at(-1)
    if (kind === K.CloseBraceToken && template && braces.length === template.depth) {
      kind = s.reScanTemplateToken(false)
      const token = push(kind, lineBreak)
      if (kind === K.TemplateTail) {
        templates.pop()
        tokens[template.head].match = tokens.length - 1
        token.match = template.head
      }
      continue
    }
    if ((kind === K.SlashToken || kind === K.SlashEqualsToken) && canStartRegex(tokens)) {
      const start = s.getTokenStart()
      const rescanned = s.reScanSlashToken()
      if (rescanned === K.RegularExpressionLiteral && !s.isUnterminated()) kind = rescanned
      else { s.resetTokenState(start); kind = s.scan() }
    }
    const index = tokens.length
    const prev = tokens.at(-1)
    const token = push(kind, lineBreak)
    switch (kind) {
      case K.OpenParenToken:
        token.controlHeader = !!prev && (CONTROL_HEADER.has(prev.kind) ||
          (prev.kind === K.AwaitKeyword || prev.kind === K.TryKeyword) && tokens.at(-3)?.kind === K.ForKeyword)
        parens.push(index)
        break
      case K.CloseParenToken: {
        const open = parens.pop()
        if (open !== undefined) { tokens[open].match = index; token.match = open; token.controlHeader = tokens[open].controlHeader }
        break
      }
      case K.OpenBracketToken: brackets.push(index); break
      case K.CloseBracketToken: {
        const open = brackets.pop()
        if (open !== undefined) { tokens[open].match = index; token.match = open }
        break
      }
      case K.OpenBraceToken: braces.push(index); break
      case K.CloseBraceToken: {
        const open = braces.pop()
        if (open !== undefined) { tokens[open].match = index; token.match = open }
        break
      }
      case K.TemplateHead: templates.push({ depth: braces.length, head: index }); break
    }
  }
  return tokens
}

/** Whether `{` opening after `tokens` starts a block (not an object literal); kept for packs. */
export function isBlockBrace(tokens: readonly Token[], before: number): boolean {
  return before < 0 || !NOT_BLOCK_AFTER.has(tokens[before].kind)
}

const MODIFIERS = new Set(["export", "default", "declare", "global", "abstract", "async"])
const startsStatement = (tokens: readonly Token[], i: number): boolean =>
  i === 0 || tokens[i].lineBreak || [K.SemicolonToken, K.OpenBraceToken, K.CloseBraceToken].includes(tokens[i - 1].kind)
const isWord = (token: Token | undefined): boolean => !!token && (token.kind === K.Identifier || token.kind >= K.FirstKeyword && token.kind <= K.LastKeyword)

/** Finds the keyword occurrences of `keywords` in tokens: word token, not a member name, in its slot. */
export function findKeywords(tokens: readonly Token[], keywords: readonly KeywordDefinition[]): Map<string, number[]> {
  const found = new Map<string, number[]>()
  if (!keywords.length) return found
  const byWord = new Map(keywords.map(k => [k.word, k.slot]))
  const recognized = new Set<number>()
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i], slot = byWord.get(token.text)
    if (!slot || !isWord(token)) continue
    const prev = tokens[i - 1], next = tokens[i + 1]
    if (prev && (prev.kind === K.DotToken || prev.kind === K.QuestionDotToken)) continue
    if (!next || next.lineBreak) continue
    let ok: boolean
    if (slot === "prefix") {
      ok = next.kind !== K.OpenBraceToken && (isWord(next) || [K.OpenParenToken, K.OpenBracketToken, K.StringLiteral,
        K.NumericLiteral, K.BigIntLiteral, K.NoSubstitutionTemplateLiteral, K.TemplateHead].includes(next.kind))
    } else if (slot === "modifier") {
      ok = isWord(next)
    } else {
      let j = i
      while (j > 0 && !tokens[j].lineBreak && (MODIFIERS.has(tokens[j - 1].text) || recognized.has(j - 1))) j--
      // A declaration word starts its form with a name (`task T {`) or a block (`proof {`, `uninterruptible {`).
      ok = (isWord(next) || next.kind === K.OpenBraceToken) && startsStatement(tokens, j)
    }
    if (!ok) continue
    recognized.add(i)
    const list = found.get(token.text) ?? []
    list.push(token.start)
    found.set(token.text, list)
  }
  return found
}

/** Blanks each keyword occurrence (a word at an offset) to spaces. */
export function mask(text: string, occurrences: Iterable<[string, readonly number[]]>): string {
  const cuts: [number, number][] = []
  for (const [word, starts] of occurrences) for (const start of starts) cuts.push([start, start + word.length])
  if (!cuts.length) return text
  cuts.sort((a, b) => a[0] - b[0])
  let out = "", cursor = 0
  for (const [start, end] of cuts) { out += text.slice(cursor, start) + " ".repeat(end - start); cursor = end }
  return out + text.slice(cursor)
}

/** The `typescript` module of the host parser (check hooks compare `virtual.ast` kinds against its SyntaxKind). */
export const hostTypeScript: typeof ts = ts

export function parse(fileName: string, text: string, jsx: boolean): ts.SourceFile {
  return ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, jsx ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
}

/** Every maximal run of identifier characters in text, comments and strings included (hygiene's word set). */
export function wordsOf(text: string): Set<string> {
  const words = new Set<string>()
  for (const match of text.matchAll(/[\w$\u0080-￿]+/g)) words.add(match[0])
  return words
}
