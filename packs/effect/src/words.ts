// The word-level forms of the source pass (source.ts): each finds its keyword by tokens and returns its marks and
// the parse-only stand-ins that let TypeScript parse the rest (fork/join, for concurrent/for try, interruption
// blocks, error declarations, mutable members, throw expressions and retired await operations).
import type { ts } from "vibelang-lang-mapper"
import type { Keyword } from "./plan.ts"
import type { SourceToken } from "./source.ts"

export function startsOperand(t: typeof ts, token: SourceToken | undefined): boolean {
  if (!token) return false
  const K = t.SyntaxKind
  switch (token.kind) {
    case K.OpenBraceToken: case K.CloseBraceToken: case K.CloseParenToken: case K.CloseBracketToken: case K.SemicolonToken:
    case K.CommaToken: case K.ColonToken: case K.EqualsToken: case K.DotToken: case K.QuestionToken: case K.EqualsGreaterThanToken:
    case K.CatchKeyword: case K.FinallyKeyword: case K.ElseKeyword: case K.InKeyword: case K.InstanceOfKeyword:
    case K.CaseKeyword: case K.DefaultKeyword:
      return false
  }
  if (token.kind >= K.FirstBinaryOperator && token.kind <= K.LastBinaryOperator &&
    ![K.LessThanToken, K.PlusToken, K.MinusToken, K.PlusPlusToken, K.MinusMinusToken, K.SlashToken, K.SlashEqualsToken].includes(token.kind)) return false
  return true
}

/** A fiber form the parser writes as a call: fork, a fork owner, or join, by the stand-in's position. */
export interface FiberMark {
  readonly kind: "fork" | "join" | "forkScoped" | "forkDetach" | "forkIn"
  /** The keyword's position (the call's start). */
  readonly at: number
  /** For fork.in(scope): the scope's parentheses. */
  readonly open?: number
  readonly close?: number
  /** fork { … }, the retired bare block (EK1707): it reads as a program lambda the parser sees as `(()=>{ … })`. */
  readonly block?: boolean
  /** fork.name with another name than an owner's (EK1705): the name stays after the callee. */
  readonly owner?: boolean
}

/** fork { … } (vibelang_fibers.go parseVibeLangFork): the mapper's parse reads every brace after fork as a block. */
export function forkBlockWords(t: typeof ts, text: string, tokens: readonly SourceToken[], marks: Map<number, FiberMark>): Keyword[] {
  const K = t.SyntaxKind
  const parseOnly: Keyword[] = []
  for (let i = 0; i + 1 < tokens.length; i++) {
    const token = tokens[i], prev = tokens[i - 1]
    if (token.kind !== K.Identifier || token.text !== "fork" || token.end !== token.start + 4 || tokens[i + 1].lineBreak) continue
    // fork do { … } is EK1003 (rejectVibeLangBlockDo): the do is read past.
    const withDo = tokens[i + 1].kind === K.DoKeyword
    const at = withDo ? i + 2 : i + 1, next = tokens[at]
    if (!next || next.kind !== K.OpenBraceToken || next.lineBreak) continue
    if (prev && [K.DotToken, K.QuestionDotToken, K.FunctionKeyword, K.ConstKeyword, K.LetKeyword, K.VarKeyword, K.ClassKeyword,
      K.EnumKeyword, K.InterfaceKeyword, K.NamespaceKeyword, K.ModuleKeyword].includes(prev.kind)) continue
    if (next.match <= at || text[token.end] !== " " && text[token.end] !== "\t") continue
    const end = tokens[next.match].end
    marks.set(token.start, { kind: "fork", at: token.start, block: true })
    // Parenthesized when a space follows the block for the `)`; else the bare arrow, which every place a
    // statement or an initializer, argument or element starts reads the same.
    if (end < text.length && text[end] !== " " && text[end] !== "\n" && text[end] !== "\t" && text[end] !== "\r") {
      parseOnly.push({ at: token.start, with: "()=> " })
      if (withDo) parseOnly.push({ at: tokens[i + 1].start, with: "  " })
      continue
    }
    parseOnly.push({ at: token.start, with: "(()=>" }, { at: end, with: ")" })
    if (withDo) parseOnly.push({ at: tokens[i + 1].start, with: "  " })
    // A line that starts with ( would continue the previous one.
    if (token.lineBreak && (text[token.start - 1] === " " || text[token.start - 1] === "\t")) parseOnly.push({ at: token.start - 1, with: ";" })
    if ((text[end] === "\n" || text[end] === "\r") && (text[end + 1] === " " || text[end + 1] === "\t")) parseOnly.push({ at: end + 1, with: ";" })
  }
  return parseOnly
}

/** Whether token `i` is an attribute name inside a JSX opening/self-closing tag (`<Show fork provide="y" />`). */
function inJsxOpeningTag(t: typeof ts, tokens: readonly SourceToken[], i: number): boolean {
  const K = t.SyntaxKind
  for (let k = i - 1; k >= 0; k--) {
    const cur = tokens[k]
    if (cur.kind === K.CloseBraceToken && cur.match >= 0) { k = cur.match; continue }
    if (cur.kind === K.LessThanToken) return k + 1 < i && (tokens[k + 1].kind === K.Identifier || (tokens[k + 1].kind >= K.FirstKeyword && tokens[k + 1].kind <= K.LastKeyword))
    if (cur.kind === K.GreaterThanToken || cur.kind === K.SemicolonToken || cur.kind === K.OpenBraceToken || cur.kind === K.OpenParenToken || cur.kind === K.OpenBracketToken) return false
  }
  return false
}

/** fork and join operators (vibelang_fibers.go): their words read as `void`, an owner's tail as spaces. */
export function fiberWords(t: typeof ts, tokens: readonly SourceToken[], inEffect: (pos: number) => boolean, jsx = false): { marks: Map<number, FiberMark>; parseOnly: Keyword[] } {
  const K = t.SyntaxKind
  const marks = new Map<number, FiberMark>()
  const parseOnly: Keyword[] = []
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    const word = token.kind === K.Identifier ? identifierValue(token.text) : ""
    if (word !== "fork" && word !== "join") continue
    const prev = tokens[i - 1], next = tokens[i + 1]
    if (prev && (prev.kind === K.DotToken || prev.kind === K.QuestionDotToken)) continue
    if (!next) continue
    if (prev && [K.FunctionKeyword, K.ConstKeyword, K.LetKeyword, K.VarKeyword, K.ClassKeyword,
      K.NewKeyword, K.ExtendsKeyword, K.ImplementsKeyword, K.TypeKeyword, K.InterfaceKeyword, K.EnumKeyword].includes(prev.kind)) continue
    if (jsx && inJsxOpeningTag(t, tokens, i)) continue
    if (prev?.kind === K.AsteriskToken && next.kind === K.OpenParenToken) continue
    if (prev?.kind === K.LessThanToken && next.kind === K.GreaterThanToken) continue
    if (prev?.kind === K.TryKeyword && next.kind === K.OpenParenToken) continue
    if (prev?.kind === K.EqualsToken) {
      let j = i - 2
      while (j >= 0 && !tokens[j + 1].lineBreak && tokens[j].kind !== K.SemicolonToken && tokens[j].kind !== K.OpenBraceToken) {
        if (tokens[j].kind === K.TypeKeyword) { j = -2; break }
        j--
      }
      if (j === -2) continue
    }
    const effect = inEffect(token.start)
    if (word === "fork" && next.kind === K.DotToken) {
      const owner = tokens[i + 2] ? identifierValue(tokens[i + 2].text) : undefined
      if (owner === "in" && tokens[i + 3]?.kind === K.OpenParenToken && tokens[i + 3].match > 0) {
        const close = tokens[i + 3].match, operand = tokens[close + 1]
        if (!operand || !effect && (operand.lineBreak || !startsOperand(t, operand))) continue
        marks.set(token.start, { kind: "forkIn", at: token.start, open: tokens[i + 3].start, close: tokens[close].start })
        parseOnly.push({ at: token.start, with: "void" + " ".repeat(tokens[close].end - token.start - 4) })
        continue
      }
      if (owner === "scoped" || owner === "detached") {
        const operand = tokens[i + 3]
        if (!operand || !effect && (operand.lineBreak || !startsOperand(t, operand))) continue
        marks.set(token.start, { kind: owner === "scoped" ? "forkScoped" : "forkDetach", at: token.start })
        parseOnly.push({ at: token.start, with: "void" + " ".repeat(tokens[i + 2].end - token.start - 4) })
      } else if (effect && tokens[i + 2] && /^[A-Za-z_$]/.test(owner ?? "") && tokens[i + 3]) {
        // Another name is EK1705 and reads as fork for recovery (parseVibeLangForkOwner).
        marks.set(token.start, { kind: "fork", at: token.start, owner: true })
        parseOnly.push({ at: token.start, with: "void" + " ".repeat(tokens[i + 2].end - token.start - 4) })
      }
      continue
    }
    if (next.kind === K.EqualsGreaterThanToken || next.kind === K.EqualsToken || next.kind === K.ColonToken ||
      next.kind === K.CommaToken || next.kind === K.CloseParenToken || next.kind === K.SemicolonToken || next.kind === K.CloseBraceToken ||
      next.kind === K.CloseBracketToken || next.kind === K.DotToken || next.kind === K.QuestionDotToken) continue
    let ok = effect && startsOperand(t, next)
    if (!effect && !next.lineBreak) {
      ok = word === "fork"
        ? [K.Identifier, K.ThisKeyword, K.NewKeyword, K.SuperKeyword, K.AwaitKeyword].includes(next.kind)
        : [K.Identifier, K.ThisKeyword].includes(next.kind) || next.kind === K.OpenBracketToken && next.start > token.end
    }
    if (!ok || next.kind === K.OpenBraceToken && !effect) continue
    marks.set(token.start, { kind: word === "fork" ? "fork" : "join", at: token.start })
    parseOnly.push({ at: token.start, with: "void" + " ".repeat(token.end - token.start - 4) })
  }
  return { marks, parseOnly }
}

/** A loop form: `for concurrent [(limit)] (head)` or `for try (head)`, by the for keyword's position. */
export interface LoopMark {
  readonly kind: "concurrent" | "try"
  readonly at: number
  /** The written limit's range, for concurrent(limit). */
  readonly limit?: readonly [number, number]
}

/** for concurrent and for try: the word (and a limit) read as spaces, so the loop parses as for...of. */
export function loopWords(t: typeof ts, tokens: readonly SourceToken[]): { marks: Map<number, LoopMark>; parseOnly: Keyword[] } {
  const K = t.SyntaxKind
  const marks = new Map<number, LoopMark>()
  const parseOnly: Keyword[] = []
  for (let i = 0; i + 2 < tokens.length; i++) {
    const token = tokens[i], word = tokens[i + 1]
    if (token.kind !== K.ForKeyword) continue
    if (word.kind === K.TryKeyword && tokens[i + 2].kind === K.OpenParenToken) {
      marks.set(token.start, { kind: "try", at: token.start })
      parseOnly.push({ at: word.start, with: "   " })
      continue
    }
    if (word.kind !== K.Identifier || identifierValue(word.text) !== "concurrent") continue
    let head = i + 2, limit: [number, number] | undefined
    if (tokens[head].kind === K.OpenParenToken && tokens[head].match > 0 && tokens[tokens[head].match + 1]?.kind === K.OpenParenToken) {
      const close = tokens[head].match
      limit = [tokens[head + 1].start, tokens[close - 1].end]
      parseOnly.push({ at: word.start, with: " ".repeat(tokens[close].end - word.start) })
      head = close + 1
    } else parseOnly.push({ at: word.start, with: " ".repeat(word.end - word.start) })
    if (tokens[head]?.kind !== K.OpenParenToken) continue
    marks.set(token.start, { kind: "concurrent", at: token.start, ...limit ? { limit } : {} })
  }
  return { marks, parseOnly }
}

/** An interruption block, by its brace: uninterruptible, restore or interruptible, and the word's position. */
export interface MaskMark {
  readonly word: "uninterruptible" | "restore" | "interruptible"
  readonly at: number
}

export function maskWords(t: typeof ts, tokens: readonly SourceToken[]): { marks: Map<number, MaskMark>; parseOnly: Keyword[] } {
  const K = t.SyntaxKind
  const marks = new Map<number, MaskMark>()
  const parseOnly: Keyword[] = []
  for (let i = 0; i + 1 < tokens.length; i++) {
    const token = tokens[i]
    // The parser reads the word's value, so an escaped word starts the block too (and the projection refuses it).
    const word = token.kind === K.Identifier ? identifierValue(token.text) : ""
    if (!["uninterruptible", "restore", "interruptible"].includes(word) || !startsDeclaration(t, tokens, i)) continue
    // `word do {` is EK1003 (rejectVibeLangBlockDo): the do is read past, and the projection refuses the block.
    const withDo = tokens[i + 1].kind === K.DoKeyword && !tokens[i + 1].lineBreak
    const next = tokens[withDo ? i + 2 : i + 1]
    if (!next || next.kind !== K.OpenBraceToken || next.lineBreak) continue
    marks.set(next.start, { word: word as MaskMark["word"], at: token.start })
    parseOnly.push({ at: token.start, with: " ".repeat(token.end - token.start) })
    if (withDo) parseOnly.push({ at: tokens[i + 1].start, with: "  " })
  }
  return { marks, parseOnly }
}

const DECLARATION_MODIFIERS = new Set(["export", "declare", "abstract", "default"])

/** Whether token i starts a statement, past declaration modifiers. */
export function startsDeclaration(t: typeof ts, tokens: readonly SourceToken[], i: number): boolean {
  const K = t.SyntaxKind
  let j = i
  while (j > 0 && !tokens[j].lineBreak && DECLARATION_MODIFIERS.has(tokens[j - 1].text)) j--
  const prev = tokens[j - 1]
  return !prev || tokens[j].lineBreak || prev.kind === K.SemicolonToken || prev.kind === K.OpenBraceToken || prev.kind === K.CloseBraceToken
}

/** `error Name …` declarations: the word reads as class, a field's mutable as spaces, a field comma as ;. */
export function errorWords(t: typeof ts, tokens: readonly SourceToken[]): { names: Set<number>; mutable: Set<number>; commas: Set<number>; parseOnly: Keyword[] } {
  const K = t.SyntaxKind
  const names = new Set<number>(), mutable = new Set<number>(), commas = new Set<number>()
  const parseOnly: Keyword[] = []
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i], name = tokens[i + 1]
    if (token.kind !== K.Identifier || token.text !== "error" || !name || name.lineBreak || name.kind !== K.Identifier) continue
    if (!startsDeclaration(t, tokens, i)) continue
    const after = tokens[i + 2]
    if (after && !after.lineBreak && ![K.OpenBraceToken, K.LessThanToken, K.ExtendsKeyword, K.ImplementsKeyword, K.SemicolonToken, K.CloseBraceToken].includes(after.kind)) continue
    names.add(name.start)
    parseOnly.push({ at: token.start, with: "class" })
    // The body: the first { after the head outside < > and ( ).
    let j = i + 2, angles = 0
    for (; j < tokens.length; j++) {
      const k = tokens[j].kind
      if (k === K.LessThanToken) angles++
      else if (k === K.GreaterThanToken && angles > 0) angles--
      else if (k === K.OpenParenToken && tokens[j].match > 0) j = tokens[j].match
      else if (k === K.OpenBraceToken && angles === 0) break
      else if (tokens[j].lineBreak && angles === 0 && k !== K.ExtendsKeyword && k !== K.ImplementsKeyword && tokens[j - 1].kind !== K.ExtendsKeyword &&
        tokens[j - 1].kind !== K.ImplementsKeyword && tokens[j - 1].kind !== K.CommaToken && tokens[j - 1].kind !== K.DotToken) { j = -1; break }
    }
    if (j < 0 || j >= tokens.length || tokens[j].match < 0) continue
    const close = tokens[j].match
    for (let m = j + 1; m < close; m++) {
      const member = tokens[m]
      const memberStart = tokens[m - 1].kind === K.OpenBraceToken && m - 1 === j || tokens[m - 1].kind === K.SemicolonToken ||
        tokens[m - 1].kind === K.CommaToken || member.lineBreak
      if (member.kind === K.CommaToken) { commas.add(member.start); parseOnly.push({ at: member.start, with: ";" }) }
      if (member.kind === K.OpenBraceToken || member.kind === K.OpenParenToken || member.kind === K.OpenBracketToken) {
        if (member.match > m) m = member.match
      }
    }
  }
  return { names, mutable, commas, parseOnly }
}

/** The brace ranges of class bodies: the first { after `class` outside parentheses and type arguments. */
export function classBodyRanges(t: typeof ts, tokens: readonly SourceToken[]): [number, number][] {
  const K = t.SyntaxKind
  const out: [number, number][] = []
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].kind !== K.ClassKeyword) continue
    for (let j = i + 1; j < tokens.length; j++) {
      const k = tokens[j].kind
      if ((k === K.OpenParenToken || k === K.OpenBracketToken) && tokens[j].match > j) { j = tokens[j].match; continue }
      if (k === K.OpenBraceToken) { if (tokens[j].match > j) out.push([tokens[j].start, tokens[tokens[j].match].start]); break }
      if (k === K.SemicolonToken || k === K.CloseBraceToken) break
    }
  }
  return out
}

/** The start of the innermost { that encloses token i. */
export function innermostBrace(tokens: readonly SourceToken[], i: number): number {
  for (let j = i; j >= 0; j--) {
    const token = tokens[j]
    if (token.text === "}" && token.match >= 0 && token.match < j) { j = token.match; continue }
    if ((token.text === ")" || token.text === "]") && token.match >= 0 && token.match < j) { j = token.match; continue }
    if (token.text === "{") return token.start
  }
  return -1
}

/** Whether the effect word at token i stands as the operand of fork, join or a fork owner. */
export function operandBlock(t: typeof ts, tokens: readonly SourceToken[], i: number): boolean {
  const prev = tokens[i - 1]
  if (!prev) return false
  if (prev.text === "fork" || prev.text === "join") return true
  return (prev.text === "scoped" || prev.text === "detached") && tokens[i - 2]?.text === "." && tokens[i - 3]?.text === "fork"
}

const STATEMENT_BOUNDARY = new Set(["", ";", "{", "}", "else", "do"])
const EXPR_BEFORE_BRACE = new Set(["return", "=", "(", "[", ",", ":", "=>", "?", "??", "||", "&&", "|", "&", "^", "+", "-", "*", "/", "%", "!", "~", "typeof", "void", "await", "yield", "throw", "in", "of", "catch"])

/** Whether a `:` at index c ends a case/default/label clause rather than a ternary or object literal property. */
function colonStartsStatement(t: typeof ts, tokens: readonly SourceToken[], c: number): boolean {
  const K = t.SyntaxKind
  if (tokens[c - 1]?.kind === K.DefaultKeyword) return true
  for (let j = c - 1; j >= 0; j--) {
    const tok = tokens[j]
    if (tok.kind === K.CloseParenToken || tok.kind === K.CloseBracketToken || tok.kind === K.CloseBraceToken) {
      if (tok.match < 0 || tok.match > j) return false
      j = tok.match
      continue
    }
    if (tok.kind === K.QuestionToken || tok.kind === K.CommaToken) return false
    if (tok.kind === K.CaseKeyword) return true
    if (tok.kind === K.OpenBraceToken) {
      const before = tokens[j - 1]
      if (before && EXPR_BEFORE_BRACE.has(before.text)) return false
      return j === c - 2 && tokens[c - 1].kind === K.Identifier
    }
    if (tok.kind === K.SemicolonToken || tok.kind === K.OpenParenToken || tok.kind === K.OpenBracketToken) {
      return tok.kind === K.SemicolonToken && j === c - 2 && tokens[c - 1].kind === K.Identifier
    }
  }
  return c === 1 && tokens[0].kind === K.Identifier
}

/** Throw expressions and retired await operations: their words read as `void` and spaces. */
export function voidWords(t: typeof ts, tokens: readonly SourceToken[]): { throws: Set<number>; awaits: Set<number>; parseOnly: Keyword[] } {
  const K = t.SyntaxKind
  const throws = new Set<number>(), awaits = new Set<number>()
  const parseOnly: Keyword[] = []
  for (let i = 0; i + 1 < tokens.length; i++) {
    const token = tokens[i], prev = tokens[i - 1], next = tokens[i + 1]
    if (token.kind === K.ThrowKeyword) {
      if (!prev || STATEMENT_BOUNDARY.has(prev.text) || prev.kind === K.ColonToken && colonStartsStatement(t, tokens, i - 1) ||
        prev.kind === K.CloseParenToken && prev.controlHeader || token.lineBreak && prev.kind !== K.EqualsGreaterThanToken &&
        ![K.QuestionQuestionToken, K.BarBarToken, K.AmpersandAmpersandToken, K.EqualsToken, K.OpenParenToken, K.CommaToken, K.ColonToken].includes(prev.kind)) continue
      throws.add(token.start)
      parseOnly.push({ at: token.start, with: "void " })
    } else if (token.kind === K.AwaitKeyword && next.kind === K.DotToken && !next.lineBreak && ["all", "allSettled", "race", "any"].includes(tokens[i + 2]?.text ?? "")) {
      awaits.add(token.start)
      parseOnly.push({ at: token.start, with: "void" + " ".repeat(tokens[i + 2].end - token.start - 4) })
    }
  }
  return { throws, awaits, parseOnly }
}

/** `mutable` before a member name (parseVibeLangMutable): the word reads as spaces; by the name's position. */
export function mutableWords(t: typeof ts, tokens: readonly SourceToken[]): { words: Map<number, number>; parseOnly: Keyword[] } {
  const K = t.SyntaxKind
  const words = new Map<number, number>()
  const parseOnly: Keyword[] = []
  for (let i = 1; i + 2 < tokens.length; i++) {
    const token = tokens[i], prev = tokens[i - 1], name = tokens[i + 1], after = tokens[i + 2]
    if (token.kind !== K.Identifier || token.text !== "mutable" || name.lineBreak) continue
    if (!token.lineBreak && ![K.OpenBraceToken, K.SemicolonToken, K.CommaToken].includes(prev.kind)) continue
    const isName = name.kind === K.Identifier || name.kind === K.StringLiteral || name.kind === K.NumericLiteral ||
      name.kind >= K.FirstKeyword && name.kind <= K.LastKeyword || name.kind === K.OpenBracketToken
    if (!isName || name.kind !== K.OpenBracketToken && ![K.ColonToken, K.QuestionToken, K.OpenParenToken, K.SemicolonToken, K.CommaToken].includes(after.kind)) continue
    words.set(name.start, token.start)
    parseOnly.push({ at: token.start, with: "       " })
  }
  return { words, parseOnly }
}

/** An identifier's value: its \\uXXXX and \\u{X} escapes decoded, as the scanner's TokenValue. */
export function identifierValue(text: string): string {
  if (!text.includes("\\")) return text
  return text.replace(/\\u\{([0-9a-fA-F]+)\}|\\u([0-9a-fA-F]{4})/g, (_, braced: string | undefined, plain: string | undefined) =>
    String.fromCodePoint(parseInt(braced ?? plain ?? "0", 16)))
}
