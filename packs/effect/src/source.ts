// The effect pack's reading of VibeLang source (the fork parser's VIP-1, VIP-2 and VIP-5 forms, and the
// mapper's keyword pass, vibelangmapper join.go vipKeywords). Stock TypeScript cannot parse `effect`, `try e`
// or the other forms, so the pack writes over them, keeping every offset, as the mapper's own blank-and-reparse
// does: `effect` before a function becomes spaces, `effect { … }` becomes `()=>  { … }`, the `try` of a call
// becomes spaces. The remaining operand tries read `~  ` for the parser only. Marks keep what the words said.
import type { ts } from "vibelang-lang-mapper"
import type { Keyword } from "./plan.ts"
import { doRegions, handlerRegions, parseExpressionAt, parseVibe, type DoRegion } from "./parse.ts"
import { readBangTypes } from "./bang.ts"
import { provideWords } from "./provide.ts"
import { retiredWords, type RetiredMark } from "./retired.ts"
import { classBodyRanges, errorWords, fiberWords, forkBlockWords, identifierValue, innermostBrace, loopWords, maskWords, mutableWords, operandBlock, startsDeclaration, startsOperand, voidWords, type FiberMark, type LoopMark, type MaskMark } from "./words.ts"
export { startsDeclaration, type FiberMark, type LoopMark, type MaskMark } from "./words.ts"

export interface SourceToken {
  readonly kind: ts.SyntaxKind
  readonly start: number
  readonly end: number
  readonly text: string
  readonly lineBreak: boolean
  readonly match: number
  readonly controlHeader?: boolean
}

export interface Reading {
  /** The text the walk renders (the mapper's blanked text): keyword replacements applied. */
  readonly base: string
  /** The text the parser reads: base plus parse-only stand-ins. */
  readonly parse: string
  /** The parse text with the for concurrent limits' own stand-ins in place of their blanks: each limit parses on its own. */
  readonly limitParse: string
  readonly keywords: Keyword[]
  /** Positions after `effect` (the function's own first token past its modifiers) of written effect functions. */
  readonly effectFunctions: Set<number>
  /** [body start, body end] keys of effect blocks, `${open}:${end}`. */
  readonly effectBlocks: Set<string>
  /** Starts of the operands of operand tries that stay `$try(operand)`: the try keyword position, by operand start. */
  readonly tryValues: Map<number, TryValue>
  /** `${kind}:${start}:${end}` of the nodes a written try runs (the mapper's NodeFlagsVibeLangTry). */
  readonly tried: Set<string>
  /** Try operations (try.all and friends): keyword position to helper. */
  readonly tryOperations: Map<number, string>
  /** Name starts of `error Name` declarations, which parse as classes. */
  readonly errorDeclarations: Set<number>
  /** Starts of the `mutable` words of error fields. */
  readonly mutableWords: Map<number, number>
  /** Field separator commas of error bodies, which parse as semicolons. */
  readonly commas: Set<number>
  /** Starts of the `catch` words of catch expressions, which parse as `?0:  `. */
  readonly catches: Set<number>
  /** fork, its owners and join, by the keyword's position (their stand-in `void`). */
  readonly fibers: Map<number, FiberMark>
  /** for concurrent and for try loops, by the for keyword's position. */
  readonly loops: Map<number, LoopMark>
  /** Interruption blocks, by their brace's position. */
  readonly masks: Map<number, MaskMark>
  /** Do expressions (parse.ts). */
  readonly dos: readonly DoRegion[]
  /** Effect blocks that read parenthesized for the parser only, as a fork or join operand, by the effect word. */
  readonly standInParens: Set<number>
  /** provide statements, by the word's position (provide.ts). */
  readonly provides: Set<number>
  /** VibeLang awaits (in effect code), by the keyword's position. */
  readonly awaits: Set<number>
  /** effect words an earlier stage wrote that go with their space (word position to the function's start). */
  readonly dropped: Map<number, number>
  /** Throw expressions (VIP-41), by the keyword's position (their stand-in `void `). */
  readonly throws: Set<number>
  /** Retired await operations (`await.race x`), by the keyword's position. */
  readonly retiredAwaits: Set<number>
  /** Words of forms the mapper leaves as written (EK9001): `async effect { … }`, a provide expression. */
  readonly unlowered: readonly (readonly [number, number])[]
  /** Retired continuation forms (retired.ts), by their first token. */
  readonly retired: ReadonlyMap<number, RetiredMark>
  /** [provide word, brace) of provide expressions, whose names the fork parser leaves out of the tree. */
  readonly provideExpressions: readonly (readonly [number, number])[]
}

export interface TryValue {
  /** The try keyword's position (the synthesized call's start). */
  readonly at: number
  /** The operand's token start. */
  readonly operand: number
  /** Helper the call names: $try, or a try operation's. */
  readonly helper: string
}

const TRY_OPERATIONS: Readonly<Record<string, string>> = { all: "$tryAll", race: "$tryRace", any: "$tryAny", allSettled: "$tryAllSettled" }

export const isIdentifierChar = (c: string | undefined): boolean => !!c && /[\w$\u0080-￿]/.test(c)

/** Skips whitespace and comments from pos (scanner.SkipTrivia). */
export function skipTrivia(text: string, pos: number): number {
  for (;;) {
    const c = text[pos]
    if (c === " " || c === "\t" || c === "\n" || c === "\r" || c === "\v" || c === "\f" || c === " " || c === "﻿" ||
      c === " " || c === " " || c !== undefined && c > "\u007f" && /\s/.test(c)) { pos++; continue }
    if (c === "/" && text[pos + 1] === "/") {
      pos += 2
      while (pos < text.length && text[pos] !== "\n" && text[pos] !== "\r" && text[pos] !== " " && text[pos] !== " ") pos++
      continue
    }
    if (c === "/" && text[pos + 1] === "*") {
      const close = text.indexOf("*/", pos + 2)
      pos = close < 0 ? text.length : close + 2
      continue
    }
    if (c === "#" && pos === 0 && text[1] === "!") {
      while (pos < text.length && text[pos] !== "\n") pos++
      continue
    }
    return pos
  }
}

export const blank = (text: string, keywords: readonly Keyword[]): string => {
  if (!keywords.length) return text
  const sorted = [...keywords].sort((a, b) => a.at - b.at)
  let out = "", cursor = 0
  for (const k of sorted) {
    if (k.at < cursor) continue
    out += text.slice(cursor, k.at) + k.with
    cursor = k.at + k.with.length
  }
  return out + text.slice(cursor)
}

export const nodeKey = (node: ts.Node, start: number): string => `${node.kind}:${start}:${node.end}`

export function parseFile(t: typeof ts, text: string, jsx: boolean): ts.SourceFile {
  return t.createSourceFile(jsx ? "/projected.tsx" : "/projected.ts", text, t.ScriptTarget.Latest, true, jsx ? t.ScriptKind.TSX : t.ScriptKind.TS)
}

interface Candidate {
  /** The effect word. */
  at: number
  /** End of the effect word (may exceed at + 6 when Unicode-escaped). */
  wordEnd: number
  /** The token after the word (or after misplaced modifiers): where the function's own syntax starts. */
  next: number
  kind: "function" | "arrow" | "method" | "block" | "conflict" | "asyncBlock" | "badHead"
  /** A method shape at a statement's start: the shorthand declaration `effect load() { … }` (EK0101). */
  statement?: boolean
  /** `async effect …`: the async word's position. */
  afterAsync?: number
  /** Unicode-escaped `effect` (TS1260): stays verbatim in output, blanked in parseOnly. */
  escaped?: boolean
  /** Misplaced `effect` before another modifier (`effect static m()`, `effect export function f()`): stays verbatim in output. */
  misplaced?: boolean
  /** Duplicate `effect effect m()`: first word blanked in output, second stays verbatim. */
  duplicateAt?: number
}

/** Whether `=` at index `eqIdx` is a JSX attribute assignment (`<Box task=...>`), where bare VibeLang forms are invalid (VIP-39 #32). */
function isJsxAttributeEquals(t: typeof ts, tokens: readonly SourceToken[], eqIdx: number): boolean {
  const K = t.SyntaxKind
  if (eqIdx < 2 || tokens[eqIdx].kind !== K.EqualsToken) return false
  const attr = tokens[eqIdx - 1]
  if (attr.kind !== K.Identifier && !(attr.kind >= K.FirstKeyword && attr.kind <= K.LastKeyword)) return false
  for (let k = eqIdx - 2; k >= 0; k--) {
    const cur = tokens[k]
    if (cur.kind === K.CloseBraceToken && cur.match >= 0) { k = cur.match; continue }
    if (cur.kind === K.LessThanToken) return k + 1 < eqIdx && (tokens[k + 1].kind === K.Identifier || (tokens[k + 1].kind >= K.FirstKeyword && tokens[k + 1].kind <= K.LastKeyword))
    if (cur.kind === K.GreaterThanToken || cur.kind === K.SemicolonToken || cur.kind === K.OpenBraceToken || cur.kind === K.OpenParenToken || cur.kind === K.OpenBracketToken) return false
  }
  return false
}

const MODIFIER_WORDS = new Set(["static", "public", "protected", "private", "override", "readonly", "abstract", "declare", "accessor", "export", "default"])

/** The `effect` words that may mark a function or a block, by what follows them on their line. */
function effectCandidates(t: typeof ts, tokens: readonly SourceToken[], jsx: boolean): Candidate[] {
  const K = t.SyntaxKind
  const out: Candidate[] = []
  const isWord = (token: SourceToken | undefined): boolean => !!token && (token.kind === K.Identifier || token.kind >= K.FirstKeyword && token.kind <= K.LastKeyword)
  const hasArrowOnLine = (from: number): boolean => {
    for (let j = from; j < tokens.length && !tokens[j].lineBreak; j++) {
      if (tokens[j].kind === K.EqualsGreaterThanToken) return true
      if (tokens[j].kind === K.OpenBraceToken || tokens[j].kind === K.SemicolonToken) return false
    }
    return false
  }
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (token.kind !== K.Identifier || identifierValue(token.text) !== "effect") continue
    const escaped = token.text !== "effect"
    const prev = tokens[i - 1], next = tokens[i + 1]
    if (prev && (prev.kind === K.DotToken || prev.kind === K.QuestionDotToken || prev.kind === K.ExtendsKeyword || prev.kind === K.ImplementsKeyword)) continue
    if (jsx && prev?.kind === K.EqualsToken && isJsxAttributeEquals(t, tokens, i - 1)) continue
    if (!next || next.lineBreak) continue
    // Duplicate `effect effect ...`: handled on the first `effect`.
    if (prev?.kind === K.Identifier && prev.text === "effect" && !token.lineBreak) continue
    const after = tokens[i + 2]
    const afterAsync = prev?.kind === K.AsyncKeyword && !token.lineBreak ? prev.start : undefined
    if (afterAsync !== undefined && next.kind === K.OpenBraceToken && !escaped) { out.push({ at: token.start, wordEnd: token.end, next: next.start, kind: "asyncBlock" }); continue }
    const base = { wordEnd: token.end, ...escaped ? { escaped: true } : {}, ...afterAsync !== undefined ? { afterAsync } : {} }
    const push = (c: Omit<Candidate, "wordEnd" | "escaped" | "afterAsync">): void => { out.push({ ...c, ...base }) }
    // Misplaced `effect` before another modifier (`effect static load()`, `effect export function f()`, `effect effect both()`).
    if (!escaped && (MODIFIER_WORDS.has(next.text) || next.kind === K.Identifier && next.text === "effect")) {
      let j = i + 1
      let dup = -1
      while (j < tokens.length && !tokens[j].lineBreak && (MODIFIER_WORDS.has(tokens[j].text) || tokens[j].kind === K.Identifier && tokens[j].text === "effect")) {
        if (tokens[j].text === "effect" && dup < 0) dup = tokens[j].start
        j++
      }
      const target = tokens[j], targetAfter = tokens[j + 1]
      if (target && !target.lineBreak) {
        if (target.kind === K.FunctionKeyword) {
          out.push({ at: token.start, wordEnd: token.end, next: target.start, kind: "function", misplaced: dup < 0, ...dup >= 0 ? { duplicateAt: dup } : {} })
          continue
        }
        if (isWord(target) && target.kind !== K.ConstructorKeyword && (targetAfter?.kind === K.OpenParenToken || targetAfter?.kind === K.LessThanToken ||
          targetAfter?.kind === K.QuestionToken && !targetAfter.lineBreak && (tokens[j + 2]?.kind === K.OpenParenToken || tokens[j + 2]?.kind === K.LessThanToken))) {
          out.push({ at: token.start, wordEnd: token.end, next: target.start, kind: "method", misplaced: dup < 0, ...dup >= 0 ? { duplicateAt: dup } : {} })
          continue
        }
      }
    }
    // An arrow head the fork parser reads but rejects (EK0109): a typed or generic bare parameter.
    if (!escaped && next.kind === K.Identifier && after?.kind === K.ColonToken && !after.lineBreak && hasArrowOnLine(i + 3)) {
      out.push({ at: token.start, wordEnd: token.end, next: next.start, kind: "badHead" }); continue
    }
    if (!escaped && next.kind === K.LessThanToken && next.match < 0) {
      let close = i + 2
      while (close < tokens.length && tokens[close].kind !== K.GreaterThanToken && !tokens[close].lineBreak) close++
      const param = tokens[close + 1], arrow = tokens[close + 2]
      if (tokens[close]?.kind === K.GreaterThanToken && param?.kind === K.Identifier &&
        (arrow?.kind === K.EqualsGreaterThanToken || arrow?.kind === K.ColonToken && !arrow.lineBreak && hasArrowOnLine(close + 3))) {
        out.push({ at: token.start, wordEnd: token.end, next: next.start, kind: "badHead" })
        continue
      }
    }
    switch (next.kind) {
      case K.FunctionKeyword: push({ at: token.start, next: next.start, kind: "function" }); continue
      case K.AsyncKeyword:
        // A method literally named `async` (`{ effect async() { ... } }`), vs `effect async () =>` / `effect async function`.
        if (after?.kind === K.OpenParenToken && after.match > 0 && tokens[after.match + 1]?.kind === K.OpenBraceToken) {
          push({ at: token.start, next: next.start, kind: "method" })
          continue
        }
        if (after && !after.lineBreak && (after.kind === K.FunctionKeyword || after.kind === K.OpenParenToken || after.kind === K.OpenBraceToken ||
          after.kind === K.LessThanToken || after.kind === K.Identifier)) out.push({ at: token.start, wordEnd: token.end, next: next.start, kind: "conflict" })
        continue
      case K.OpenBraceToken:
        out.push({ at: token.start, wordEnd: token.end, next: next.start, kind: escaped ? "asyncBlock" : "block" })
        continue
      case K.OpenParenToken: {
        const close = tokens[next.match + 1]
        if (next.match > 0 && close && (close.kind === K.EqualsGreaterThanToken || close.kind === K.ColonToken)) push({ at: token.start, next: next.start, kind: "arrow" })
        continue
      }
      case K.LessThanToken: push({ at: token.start, next: next.start, kind: "arrow" }); continue
      case K.AsteriskToken: case K.OpenBracketToken: case K.PrivateIdentifier: push({ at: token.start, next: next.start, kind: "method" }); continue
      case K.StringLiteral: case K.NumericLiteral: case K.BigIntLiteral:
        if (after?.kind === K.OpenParenToken || after?.kind === K.LessThanToken) push({ at: token.start, next: next.start, kind: "method" })
        continue
    }
    if (isWord(next) && next.kind !== K.AsKeyword && next.kind !== K.SatisfiesKeyword && next.kind !== K.IsKeyword &&
      next.kind !== K.InKeyword && next.kind !== K.InstanceOfKeyword) {
      if (after?.kind === K.EqualsGreaterThanToken && !after.lineBreak) push({ at: token.start, next: next.start, kind: "arrow" })
      else if (after?.kind === K.OpenParenToken || after?.kind === K.LessThanToken ||
        after?.kind === K.QuestionToken && !after.lineBreak && (tokens[i + 3]?.kind === K.OpenParenToken || tokens[i + 3]?.kind === K.LessThanToken)) {
        push({ at: token.start, next: next.start, kind: "method", statement: next.kind !== K.ConstructorKeyword && startsDeclaration(t, tokens, i) })
      }
    }
  }
  return out
}

/** The position of a function-like node's own first token past its modifiers and decorators. */
export function ownStart(t: typeof ts, node: ts.Node, text: string): number {
  const modifiers = t.canHaveModifiers(node) ? t.getModifiers(node) : undefined
  const decorators = t.canHaveDecorators(node) ? t.getDecorators(node) : undefined
  let end = -1
  for (const m of [...modifiers ?? [], ...decorators ?? []]) end = Math.max(end, m.end)
  return skipTrivia(text, end >= 0 ? end : node.pos)
}

const isFunctionLike = (t: typeof ts, node: ts.Node): boolean => t.isFunctionDeclaration(node) || t.isFunctionExpression(node) ||
  t.isArrowFunction(node) || t.isMethodDeclaration(node)

/** catchFollows: a space or tab at end, then the word catch on the same line. */
export function catchFollows(text: string, end: number): boolean {
  if (end >= text.length || text[end] !== " " && text[end] !== "\t") return false
  let i = end
  while (text[i] === " " || text[i] === "\t") i++
  return text.startsWith("catch", i) && !isIdentifierChar(text[i + 5])
}

const isStatementListParent = (t: typeof ts, node: ts.Node | undefined): boolean => !!node &&
  (t.isBlock(node) || t.isSourceFile(node) || t.isModuleBlock(node) || t.isCaseClause(node) || t.isDefaultClause(node))

/** restrictedTryGap: the line break between a try after return/throw/yield and its operand, written as tabs. */
function restrictedTryGap(text: string, at: number): Keyword | undefined {
  const end = at + 3
  if (!text.startsWith("try", at) || end >= text.length) return undefined
  const operand = skipTrivia(text, end)
  const gap = text.slice(end, operand)
  if (!/[\r\n]/.test(gap) || gap.replace(/[ \t\r\n]/g, "") !== "") return undefined
  const before = text.slice(0, at).replace(/[ \t]+$/, "")
  for (const word of ["return", "throw", "yield"]) {
    const start = before.length - word.length
    if (before.endsWith(word) && (start === 0 || !isIdentifierChar(before[start - 1]))) return { at: end, with: "\t".repeat(gap.length) }
  }
  return undefined
}

/** Reads the source: the keyword pass over effect and try, and the marks of what they said. */
export function readSource(t: typeof ts, text: string, tokens: readonly SourceToken[], jsx: boolean, dropCallees: ReadonlySet<string> = new Set()): Reading {
  const K = t.SyntaxKind
  // Forms read the same everywhere: parse-only stand-ins in every pass.
  const parseOnly: Keyword[] = []
  const errors = errorWords(t, tokens)
  parseOnly.push(...errors.parseOnly)
  const mutable = mutableWords(t, tokens)
  parseOnly.push(...mutable.parseOnly)
  const catches = new Set<number>()
  for (let i = 1; i < tokens.length; i++) {
    const token = tokens[i], prev = tokens[i - 1]
    if (token.kind !== K.CatchKeyword) continue
    if (prev.kind === K.CloseBraceToken && prev.match > 0) {
      const beforeBrace = tokens[prev.match - 1]
      if (beforeBrace?.kind === K.TryKeyword || beforeBrace?.kind === K.FinallyKeyword || beforeBrace?.kind === K.CatchKeyword ||
        beforeBrace?.kind === K.CloseParenToken && beforeBrace.match > 0 && tokens[beforeBrace.match - 1]?.kind === K.CatchKeyword) continue
    }
    if (prev.kind === K.DotToken || prev.kind === K.QuestionDotToken || prev.kind === K.OpenBraceToken || prev.kind === K.CommaToken) continue
    if (tokens[i + 1]?.kind === K.ColonToken || tokens[i + 1]?.kind === K.QuestionToken) continue
    catches.add(token.start)
    parseOnly.push({ at: token.start, with: "?0:  " })
  }
  const loops = loopWords(t, tokens)
  parseOnly.push(...loops.parseOnly)
  const masks = maskWords(t, tokens)
  parseOnly.push(...masks.parseOnly)
  const provides = provideWords(t, tokens, text)
  parseOnly.push(...provides.parseOnly)
  const voids = voidWords(t, tokens)
  parseOnly.push(...voids.parseOnly)
  const retired = retiredWords(t, tokens, text)
  parseOnly.push(...retired.parseOnly)
  const candidates = effectCandidates(t, tokens, jsx)
  // Pass 1: every candidate written over, every operand try as `~`, to see which candidates are functions.
  const first: Keyword[] = [...parseOnly]
  const classBodies = classBodyRanges(t, tokens)
  const blockEnds = new Map<number, number>()
  for (const c of candidates) {
    const index = tokens.findIndex(token => token.start === c.next)
    if (c.kind === "block") {
      const end = tokens[tokens[index].match]?.end ?? -1
      blockEnds.set(c.at, end)
      const wordTok = tokens[index - 1], prevTok = tokens[index - 2]
      const needsSemi = wordTok?.lineBreak && !!prevTok && [K.Identifier, K.NumericLiteral, K.StringLiteral, K.CloseParenToken, K.CloseBracketToken,
        K.CloseBraceToken, K.NoSubstitutionTemplateLiteral, K.TemplateTail, K.ThisKeyword, K.TrueKeyword, K.FalseKeyword, K.NullKeyword,
        K.PlusPlusToken, K.MinusMinusToken].includes(prevTok.kind) && (text[c.at - 1] === " " || text[c.at - 1] === "\t")
      if (end >= 0 && (catchFollows(text, end) || operandBlock(t, tokens, index - 1) && /[ \t\r\n]/.test(text[end] ?? ""))) {
        first.push({ at: c.at, with: catchFollows(text, end) && startsDeclaration(t, tokens, index - 1) ? ";(()=>" : "(()=> " }, { at: end, with: ")" }, ...lineEndGuard(text, end))
        continue
      }
      if (needsSemi) first.push({ at: c.at - 1, with: ";" })
      first.push({ at: c.at, with: "()=>  " })
      continue
    }
    const inClass = classBodies.some(([open, close]) => open < c.at && c.at < close && innermostBrace(tokens, index - 1) === open)
    const blankWord = " ".repeat(c.wordEnd - c.at)
    first.push({ at: c.at, with: c.kind === "method" && !c.escaped && !c.misplaced && inClass && (tokens[index].kind === K.OpenBracketToken || tokens[index].kind === K.AsteriskToken) ? ";     " : blankWord })
    if (c.duplicateAt !== undefined) first.push({ at: c.duplicateAt, with: "      " })
  }
  const tryWords: { at: number; operation?: string; nameEnd: number; index: number }[] = []
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (token.kind !== K.TryKeyword) continue
    const prev = tokens[i - 1], next = tokens[i + 1]
    if (prev && (prev.kind === K.DotToken || prev.kind === K.QuestionDotToken || prev.kind === K.ForKeyword)) continue
    // Method shorthand `{ try() { ... } }` is an object/class method name, not a try expression.
    if (prev && [K.OpenBraceToken, K.CommaToken, K.SemicolonToken].includes(prev.kind) && next?.kind === K.OpenParenToken && next.match > i &&
      (tokens[next.match + 1]?.kind === K.OpenBraceToken || tokens[next.match + 1]?.kind === K.ColonToken)) continue
    if (next?.kind === K.DotToken && tokens[i + 2] && (tokens[i + 2].kind === K.Identifier || tokens[i + 2].kind >= K.FirstKeyword && tokens[i + 2].kind <= K.LastKeyword)) {
      const name = identifierValue(tokens[i + 2].text)
      if (/^[A-Za-z_$][\w$]*$/.test(name)) {
        tryWords.push({ at: token.start, operation: TRY_OPERATIONS[name] ?? "$try", nameEnd: tokens[i + 2].end, index: i })
        continue
      }
    }
    if (startsOperand(t, next)) tryWords.push({ at: token.start, nameEnd: token.end, index: i })
  }
  const blockAt = new Map(candidates.filter(c => c.kind === "block").map(c => [c.next, c]))
  const tryOfBlockWords = new Set<number>()
  for (const w of tryWords) {
    const operand = tokens[w.index + 1]
    if (!w.operation && operand && operand.text === "effect" && blockAt.has(tokens[w.index + 2]?.start ?? -1)) {
      tryOfBlockWords.add(w.at)
      const prevTok = tokens[w.index - 1]
      const needsSemi = tokens[w.index].lineBreak && !!prevTok && [K.Identifier, K.NumericLiteral, K.StringLiteral, K.CloseParenToken,
        K.CloseBracketToken, K.CloseBraceToken, K.NoSubstitutionTemplateLiteral, K.TemplateTail, K.ThisKeyword, K.TrueKeyword,
        K.FalseKeyword, K.NullKeyword, K.PlusPlusToken, K.MinusMinusToken].includes(prevTok.kind)
      first.push({ at: w.at, with: needsSemi ? ";  " : "   " })
      continue
    }
    first.push({ at: w.at, with: "~" + " ".repeat(w.nameEnd - w.at - 1) })
  }
  const dos = [...doRegions(t, tokens), ...handlerRegions(t, tokens, catches)]
  const text1 = readBangTypes(t, blank(text, first), tokens, jsx, dos).text
  const file1 = parseVibe(t, text1, dos, jsx)
  // A for concurrent limit is blanked for the parser; its own parse sees the stand-ins inside it.
  const limits = [...loops.marks.values()].flatMap(m => m.limit ? [m.limit] : [])
  let positions1 = text1
  if (limits.length) {
    const open = blank(text, first.filter(k => !loops.parseOnly.includes(k)))
    for (const [from, to] of limits) positions1 = positions1.slice(0, from) + open.slice(from, to) + positions1.slice(to)
  }
  const startOf = (node: ts.Node): number => skipTrivia(positions1, node.pos)
  const effectFunctions = new Set<number>()
  const effectBlockStarts = new Set<number>()
  const byOwnStart = new Map<number, ts.Node>()
  const unaries = new Map<number, ts.PrefixUnaryExpression>()
  const functions: ts.Node[] = []
  const nativeAwaits: [number, number][] = []
  const visit1 = (node: ts.Node): void => {
    if (isFunctionLike(t, node) || t.isMethodSignature(node) || t.isIndexSignatureDeclaration(node)) {
      const at = ownStart(t, node, text1)
      if (!byOwnStart.has(at)) byOwnStart.set(at, node)
    }
    if (t.isFunctionLike(node) && (node as ts.FunctionLikeDeclaration).body || t.isEnumDeclaration(node)) functions.push(node)
    if (t.isPropertyDeclaration(node) && node.initializer) functions.push(node.initializer)
    if (t.isPrefixUnaryExpression(node) && node.operator === K.TildeToken) unaries.set(startOf(node), node)
    // The fork parser's native await contexts (inNativeAwaitContext), down through nested functions.
    if (t.isClassStaticBlockDeclaration(node) || t.isModuleBlock(node)) nativeAwaits.push([node.pos, node.end])
    if ((t.isPropertyDeclaration(node) || t.isEnumMember(node)) && node.initializer) nativeAwaits.push([node.initializer.pos, node.initializer.end])
    t.forEachChild(node, visit1)
  }
  visit1(file1)
  for (const [from, to] of limits) { const limit = parseExpressionAt(t, positions1, from, to, dos, jsx); if (limit) visit1(limit) }
  const keywords: Keyword[] = []
  const dropped = new Map<number, number>()
  const asyncBlocks: [number, number][] = []
  const effectNodes = new Set<ts.Node>()
  for (const c of candidates) {
    if (c.kind === "block") {
      const node = byOwnStart.get(c.at) ?? byOwnStart.get(c.at + 1) ?? byOwnStart.get(c.at + 2)
      if (!node || !t.isArrowFunction(node) || !t.isBlock(node.body) || startOf(node.body) !== c.next) continue
      effectBlockStarts.add(c.at)
      effectNodes.add(node)
      continue
    }
    if (c.kind === "conflict" || c.kind === "badHead") { keywords.push({ at: c.at, with: "      " }); continue }
    if (c.kind === "asyncBlock") { parseOnly.push({ at: c.at, with: " ".repeat(c.wordEnd - c.at) }); asyncBlocks.push([c.at, c.wordEnd]); continue }
    const node = byOwnStart.get(c.next)
    if (c.afterAsync !== undefined && node && !t.isFunctionExpression(node) && !t.isArrowFunction(node)) { keywords.push({ at: c.at, with: "      " }); continue }
    if (c.statement && !(node && t.isMethodDeclaration(node))) { keywords.push({ at: c.at, with: "      " }); continue }
    if (!node) continue
    // An effect method or index signature (a type member): the word goes; the signature has no body to lower.
    if (c.kind === "method" && (t.isMethodSignature(node) || t.isIndexSignatureDeclaration(node))) { keywords.push({ at: c.at, with: "      " }); continue }
    if (c.kind === "arrow" && !t.isArrowFunction(node)) continue
    if (c.kind === "method" && !t.isMethodDeclaration(node)) continue
    if (c.kind === "function" && !t.isFunctionDeclaration(node) && !t.isFunctionExpression(node)) continue
    effectFunctions.add(c.next)
    effectNodes.add(node)
    // Unicode-escaped or misplaced `effect` (before another modifier) stays in output so TS reports TS1260/TS1029.
    if (c.escaped || c.misplaced) { parseOnly.push({ at: c.at, with: " ".repeat(c.wordEnd - c.at) }); continue }
    if (c.duplicateAt !== undefined) { keywords.push({ at: c.at, with: "      " }); parseOnly.push({ at: c.duplicateAt, with: "      " }); continue }
    // The fork parser drops the async of an `async effect` lambda: both words stay, and it lowers as effect.
    if (c.afterAsync !== undefined) { parseOnly.push({ at: c.afterAsync, with: "     " }, { at: c.at, with: "      " }); continue }
    // An earlier stage's `effect function` argument of its helper call ($task, $workflow) is spelled `function`.
    let callee: ts.Node | undefined = t.isCallExpression(node.parent) ? node.parent.expression : undefined
    while (callee && t.isCallExpression(callee)) callee = callee.expression
    if (callee && t.isIdentifier(callee) && dropCallees.has(callee.text)) dropped.set(c.at, c.next)
    let width = "      "
    if (t.isMethodDeclaration(node) && t.isClassLike(node.parent) && (node.asteriskToken || t.isComputedPropertyName(node.name)) &&
      !(t.canHaveModifiers(node) && t.getModifiers(node)?.length) && !MEMBER_MODIFIERS.has(text.slice(Math.max(0, c.at - 64), c.at).trimEnd().match(/[A-Za-z]+$/)?.[0] ?? "")) width = ";     "
    keywords.push({ at: c.at, with: width })
  }
  // Effect blocks: ()=> over effect, parenthesized before catch, and the try that runs one directly.
  const effectBlocks = new Set<string>()
  const standInParens = new Set<number>()
  const tried = new Set<string>()
  for (const at of effectBlockStarts) {
    const node = (byOwnStart.get(at) ?? byOwnStart.get(at + 1) ?? byOwnStart.get(at + 2)) as ts.ArrowFunction
    const body = node.body
    const end = body.end
    effectBlocks.add(`${skipTrivia(text1, body.pos)}:${end}`)
    let width = "()=>  "
    const index = tokens.findIndex(token => token.start === at)
    if (!catchFollows(text, end) && operandBlock(t, tokens, index) && (text[end] === " " || text[end] === "\n" || text[end] === "\t" || text[end] === "\r")) {
      parseOnly.push({ at, with: "(()=> " }, { at: end, with: ")" }, ...lineEndGuard(text, end))
      standInParens.add(at)
    } else if (!catchFollows(text, end) && tokens[index]?.lineBreak && !!tokens[index - 1] && [K.Identifier, K.NumericLiteral, K.StringLiteral,
      K.CloseParenToken, K.CloseBracketToken, K.CloseBraceToken, K.NoSubstitutionTemplateLiteral, K.TemplateTail, K.ThisKeyword,
      K.TrueKeyword, K.FalseKeyword, K.NullKeyword, K.PlusPlusToken, K.MinusMinusToken].includes(tokens[index - 1].kind) && (text[at - 1] === " " || text[at - 1] === "\t")) {
      // Guard `()=>` on a new line from continuing the previous statement's expression in parseOnly.
      parseOnly.push({ at: at - 1, with: ";" })
    }
    if (catchFollows(text, end)) {
      width = startsDeclaration(t, tokens, tokens.findIndex(token => token.start === at)) ? ";(()=>" : "(()=> "
      keywords.push({ at: end, with: ")" })
    } else {
      const word = tryWordBefore(text, at)
      if (word >= 0 && tryOfBlockWords.has(word)) {
        const statement = node.parent
        const list = statement && t.isExpressionStatement(statement) && isStatementListParent(t, statement.parent)
        keywords.push({ at: word, with: list ? ";  " : "   " })
        tried.add(`${K.ArrowFunction}:${skipTrivia(text1, node.pos)}:${node.end}`)
      }
    }
    keywords.push({ at, with: width })
  }
  // fork and join: reserved in effect code (the innermost function is written effect), else recovered only in
  // their unambiguous legacy shapes. Computed before operand tries so `try (fork f()).join()` parses as a call.
  // A do expression's arrow is no function of its own: its code is the enclosing function's.
  const doStarts = new Set(dos.filter(d => !d.handler).map(d => d.at))
  const ranges = functions.filter(fn => !(t.isArrowFunction(fn) && doStarts.has(skipTrivia(text1, fn.pos)))).map(fn => ({ start: skipTrivia(text1, fn.pos), end: fn.end, effect: effectNodes.has(fn),
    async: !!(t.canHaveModifiers(fn) && t.getModifiers(fn)?.some(m => m.kind === K.AsyncKeyword)), fn }))
  // A function's own scope starts at its parameters: its decorators and computed name run in the enclosing one.
  const scopes = ranges.map(r => t.isFunctionLike(r.fn) ? { ...r, start: Math.max(r.start, (r.fn as ts.SignatureDeclaration).parameters.pos - 1) } : r)
  const innermostScope = (pos: number): (typeof ranges)[number] | undefined => {
    let best: (typeof ranges)[number] | undefined
    for (const r of scopes) if (r.start <= pos && pos < r.end && (!best || r.start >= best.start)) best = r
    return best
  }
  const inEffect = (pos: number): boolean => {
    let best: { start: number; end: number; effect: boolean } | undefined
    for (const r of ranges) if (r.start <= pos && pos < r.end && (!best || r.start >= best.start)) best = r
    return !!best?.effect
  }
  const fibers = fiberWords(t, tokens, inEffect, jsx)
  const fiberStandIns = [...fibers.parseOnly, ...forkBlockWords(t, text, tokens, fibers.marks)]
  parseOnly.push(...fiberStandIns)
  if (fiberStandIns.length && tryWords.length) {
    const withFibers = parseVibe(t, blank(text1, fiberStandIns), dos, jsx)
    unaries.clear()
    const collectUnaries = (node: ts.Node): void => {
      if (t.isPrefixUnaryExpression(node) && node.operator === K.TildeToken) unaries.set(startOf(node), node)
      t.forEachChild(node, collectUnaries)
    }
    collectUnaries(withFibers)
    for (const [from, to] of limits) { const limit = parseExpressionAt(t, blank(positions1, fiberStandIns), from, to, dos, jsx); if (limit) collectUnaries(limit) }
    for (const mark of fibers.marks.values()) {
      if (mark.kind === "forkIn" && mark.open !== undefined && mark.close !== undefined) {
        const scope = parseExpressionAt(t, text1, mark.open + 1, mark.close, dos, jsx)
        if (scope) collectUnaries(scope)
      }
    }
  }
  // Operand tries: a call (or tagged template) operand loses its try and runs where it stands; any other
  // operand stays $try(operand).
  const tryValues = new Map<number, TryValue>()
  const tryOperations = new Map<number, string>()
  for (const w of tryWords) {
    if (tryOfBlockWords.has(w.at)) continue
    const unary = unaries.get(w.at)
    if (!unary) continue
    const operand = unary.operand
    const operandStart = startOf(operand)
    if (w.operation) {
      tryOperations.set(w.at, w.operation)
      tryValues.set(w.at, { at: w.at, operand: operandStart, helper: w.operation })
      parseOnly.push({ at: w.at, with: "~" + " ".repeat(w.nameEnd - w.at - 1) })
      continue
    }
    let inner: ts.Expression = operand
    while (t.isParenthesizedExpression(inner)) inner = inner.expression
    const call = (t.isCallExpression(inner) || t.isTaggedTemplateExpression(inner)) && !holdsTry(t, operand, unaries, startOf) &&
      !dos.some(d => !d.handler && d.at === startOf(inner))
    if (call) {
      keywords.push({ at: w.at, with: "   " })
      const gap = restrictedTryGap(text, w.at)
      if (gap) keywords.push(gap)
      tried.add(nodeKey(operand, operandStart))
      continue
    }
    tryValues.set(w.at, { at: w.at, operand: operandStart, helper: "$try" })
    parseOnly.push({ at: w.at, with: "~  " })
  }
  // VibeLang's await ($await): in effect code, an operand on its line.
  const awaits = new Set<number>()
  for (let i = 0; i + 1 < tokens.length; i++) {
    const token = tokens[i], next = tokens[i + 1]
    const home = innermostScope(token.start)
    if (token.kind !== K.AwaitKeyword || next.lineBreak || !home || home.async || !t.isFunctionLike(home.fn)) continue
    if (nativeAwaits.some(([from, to]) => from <= token.start && token.start < to)) continue
    if ([K.OpenBracketToken, K.OpenBraceToken, K.OpenParenToken, K.NoSubstitutionTemplateLiteral, K.TemplateHead, K.Identifier,
      K.StringLiteral, K.NumericLiteral, K.BigIntLiteral].includes(next.kind) || next.kind >= K.FirstKeyword && next.kind <= K.LastKeyword) awaits.add(token.start)
  }
  keywords.sort((a, b) => a.at - b.at)
  const base = blank(text, keywords)
  return { base, parse: blank(base, parseOnly), limitParse: limits.length ? blank(base, parseOnly.filter(k => !loops.parseOnly.includes(k))) : base, keywords, effectFunctions, effectBlocks, tryValues, tried, tryOperations,
    errorDeclarations: errors.names, mutableWords: mutable.words, commas: errors.commas, catches,
    fibers: fibers.marks, loops: loops.marks, masks: masks.marks, dos, standInParens, provides: provides.marks, awaits, dropped, throws: voids.throws, retiredAwaits: voids.awaits,
    unlowered: [...asyncBlocks, ...provides.expressions.map(([at]) => [at, at + 7] as const)].sort((a, b) => a[0] - b[0]),
    provideExpressions: provides.expressions, retired: retired.marks }
}

/** A try operand that is itself a try (a call or parentheses holding one): try (try f()) runs the inner value. */
function holdsTry(t: typeof ts, operand: ts.Expression, unaries: ReadonlyMap<number, ts.PrefixUnaryExpression>, startOf: (n: ts.Node) => number): boolean {
  for (let n: ts.Expression = operand; ; n = (n as ts.ParenthesizedExpression).expression) {
    if (t.isPrefixUnaryExpression(n) && n.operator === t.SyntaxKind.TildeToken && unaries.get(startOf(n)) === n) return true
    if (!t.isParenthesizedExpression(n)) return false
  }
}

/** A call the parser writes for a form (try.all and friends): try runs its value. */
function isFormCall(t: typeof ts, _node: ts.Expression, _unaries: ReadonlyMap<number, ts.PrefixUnaryExpression>): boolean {
  void t
  return false
}

/** The position of the word try that ends just before at, or -1 (tryBefore). */
export function tryWordBefore(text: string, at: number): number {
  const before = text.slice(0, at).replace(/[ \t\r\n]+$/, "")
  if (!before.endsWith("try")) return -1
  const word = before.length - 3
  if (word > 0 && isIdentifierChar(text[word - 1])) return -1
  return word
}

/** A `)` written over a line break ends no statement: a `;` over the next line's indent keeps it ended. */
function lineEndGuard(text: string, end: number): Keyword[] {
  return (text[end] === "\n" || text[end] === "\r") && (text[end + 1] === " " || text[end + 1] === "\t") ? [{ at: end + 1, with: ";" }] : []
}

/** The modifier words the fork parser reads before `effect` as the member's own (`static effect *m()`). */
const MEMBER_MODIFIERS = new Set(["static", "public", "protected", "private", "override", "readonly", "abstract", "declare", "accessor", "async"])
