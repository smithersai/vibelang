// The effect pack's reading of VibeLang source (the fork parser's VIP-1, VIP-2 and VIP-5 forms, and the
// mapper's keyword pass, vibelangmapper join.go vipKeywords). Stock TypeScript cannot parse `effect`, `try e`
// or the other forms, so the pack writes over them, keeping every offset, as the mapper's own blank-and-reparse
// does: `effect` before a function becomes spaces, `effect { … }` becomes `()=>  { … }`, the `try` of a call
// becomes spaces. The remaining operand tries read `~  ` for the parser only. Marks keep what the words said.
import type ts from "typescript"
import type { Keyword } from "./plan.ts"

export interface SourceToken {
  readonly kind: ts.SyntaxKind
  readonly start: number
  readonly end: number
  readonly text: string
  readonly lineBreak: boolean
  readonly match: number
}

export interface Reading {
  /** The text the walk renders (the mapper's blanked text): keyword replacements applied. */
  readonly base: string
  /** The text the parser reads: base plus parse-only stand-ins. */
  readonly parse: string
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
  readonly mutableWords: Set<number>
  /** Field separator commas of error bodies, which parse as semicolons. */
  readonly commas: Set<number>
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
  /** The token after the word: where the function's own syntax starts. */
  next: number
  kind: "function" | "arrow" | "method" | "block"
}

/** The `effect` words that may mark a function or a block, by what follows them on their line. */
function effectCandidates(t: typeof ts, tokens: readonly SourceToken[]): Candidate[] {
  const K = t.SyntaxKind
  const out: Candidate[] = []
  const isWord = (token: SourceToken | undefined): boolean => !!token && (token.kind === K.Identifier || token.kind >= K.FirstKeyword && token.kind <= K.LastKeyword)
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (token.kind !== K.Identifier || token.text !== "effect") continue
    const prev = tokens[i - 1], next = tokens[i + 1]
    if (prev && (prev.kind === K.DotToken || prev.kind === K.QuestionDotToken)) continue
    if (!next || next.lineBreak) continue
    const after = tokens[i + 2]
    switch (next.kind) {
      case K.FunctionKeyword: out.push({ at: token.start, next: next.start, kind: "function" }); continue
      case K.OpenBraceToken: out.push({ at: token.start, next: next.start, kind: "block" }); continue
      case K.OpenParenToken: {
        const close = tokens[next.match + 1]
        if (next.match > 0 && close && (close.kind === K.EqualsGreaterThanToken || close.kind === K.ColonToken)) out.push({ at: token.start, next: next.start, kind: "arrow" })
        continue
      }
      case K.LessThanToken: out.push({ at: token.start, next: next.start, kind: "arrow" }); continue
      case K.AsteriskToken: case K.OpenBracketToken: out.push({ at: token.start, next: next.start, kind: "method" }); continue
      case K.StringLiteral: case K.NumericLiteral:
        if (after?.kind === K.OpenParenToken) out.push({ at: token.start, next: next.start, kind: "method" })
        continue
    }
    if (isWord(next) && next.kind !== K.AsKeyword && next.kind !== K.SatisfiesKeyword && next.kind !== K.IsKeyword &&
      next.kind !== K.InKeyword && next.kind !== K.InstanceOfKeyword) {
      if (after?.kind === K.EqualsGreaterThanToken && !after.lineBreak) out.push({ at: token.start, next: next.start, kind: "arrow" })
      else if (after?.kind === K.OpenParenToken || after?.kind === K.LessThanToken) out.push({ at: token.start, next: next.start, kind: "method" })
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

function startsOperand(t: typeof ts, token: SourceToken | undefined): boolean {
  if (!token) return false
  const K = t.SyntaxKind
  switch (token.kind) {
    case K.OpenBraceToken: case K.CloseBraceToken: case K.CloseParenToken: case K.CloseBracketToken: case K.SemicolonToken:
    case K.CommaToken: case K.ColonToken: case K.EqualsToken: case K.DotToken: case K.QuestionToken: case K.EqualsGreaterThanToken:
    case K.CatchKeyword: case K.FinallyKeyword: case K.ElseKeyword: case K.InKeyword: case K.InstanceOfKeyword: case K.AsKeyword:
    case K.SatisfiesKeyword: case K.CaseKeyword: case K.DefaultKeyword:
      return false
  }
  if (token.kind >= K.FirstBinaryOperator && token.kind <= K.LastBinaryOperator &&
    ![K.LessThanToken, K.PlusToken, K.MinusToken, K.PlusPlusToken, K.MinusMinusToken, K.SlashToken, K.SlashEqualsToken].includes(token.kind)) return false
  return true
}

/** Reads the source: the keyword pass over effect and try, and the marks of what they said. */
export function readSource(t: typeof ts, text: string, tokens: readonly SourceToken[], jsx: boolean): Reading {
  const K = t.SyntaxKind
  const candidates = effectCandidates(t, tokens)
  // Pass 1: every candidate written over, every operand try as `~`, to see which candidates are functions.
  const first: Keyword[] = []
  for (const c of candidates) first.push({ at: c.at, with: c.kind === "block" ? "()=>  " : "      " })
  const tryWords: { at: number; operation?: string; nameEnd: number; index: number }[] = []
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (token.kind !== K.TryKeyword) continue
    const prev = tokens[i - 1], next = tokens[i + 1]
    if (prev && (prev.kind === K.DotToken || prev.kind === K.QuestionDotToken)) continue
    if (next?.kind === K.DotToken && tokens[i + 2] && /^[A-Za-z_$][\w$]*$/.test(tokens[i + 2].text)) {
      const name = tokens[i + 2].text
      tryWords.push({ at: token.start, operation: TRY_OPERATIONS[name] ?? "$try", nameEnd: tokens[i + 2].end, index: i })
      continue
    }
    if (startsOperand(t, next)) tryWords.push({ at: token.start, nameEnd: token.end, index: i })
  }
  const blockAt = new Map(candidates.filter(c => c.kind === "block").map(c => [c.next, c]))
  const tryOfBlockWords = new Set<number>()
  for (const w of tryWords) {
    const operand = tokens[w.index + 1]
    if (!w.operation && operand && operand.text === "effect" && blockAt.has(tokens[w.index + 2]?.start ?? -1)) {
      tryOfBlockWords.add(w.at)
      continue
    }
    first.push({ at: w.at, with: "~" + " ".repeat(w.nameEnd - w.at - 1) })
  }
  const file1 = parseFile(t, blank(text, first), jsx)
  const text1 = file1.text
  const effectFunctions = new Set<number>()
  const effectBlockStarts = new Set<number>()
  const byOwnStart = new Map<number, ts.Node>()
  const unaries = new Map<number, ts.PrefixUnaryExpression>()
  const visit1 = (node: ts.Node): void => {
    if (isFunctionLike(t, node)) {
      const at = ownStart(t, node, text1)
      if (!byOwnStart.has(at)) byOwnStart.set(at, node)
    }
    if (t.isPrefixUnaryExpression(node) && node.operator === K.TildeToken) unaries.set(node.getStart(file1), node)
    t.forEachChild(node, visit1)
  }
  visit1(file1)
  const keywords: Keyword[] = []
  for (const c of candidates) {
    if (c.kind === "block") {
      const node = byOwnStart.get(c.at)
      if (!node || !t.isArrowFunction(node) || !t.isBlock(node.body) || node.body.getStart(file1) !== c.next) continue
      effectBlockStarts.add(c.at)
      continue
    }
    const node = byOwnStart.get(c.next)
    if (!node) continue
    if (c.kind === "arrow" && !t.isArrowFunction(node)) continue
    if (c.kind === "method" && !t.isMethodDeclaration(node)) continue
    if (c.kind === "function" && !t.isFunctionDeclaration(node) && !t.isFunctionExpression(node)) continue
    effectFunctions.add(c.next)
    let width = "      "
    if (t.isMethodDeclaration(node) && t.isClassLike(node.parent) && (node.asteriskToken || t.isComputedPropertyName(node.name)) &&
      !(t.canHaveModifiers(node) && t.getModifiers(node)?.length)) width = ";     "
    keywords.push({ at: c.at, with: width })
  }
  // Effect blocks: ()=> over effect, parenthesized before catch, and the try that runs one directly.
  const effectBlocks = new Set<string>()
  const tried = new Set<string>()
  for (const at of effectBlockStarts) {
    const node = byOwnStart.get(at) as ts.ArrowFunction
    const body = node.body
    const end = body.end
    effectBlocks.add(`${skipTrivia(text1, body.pos)}:${end}`)
    let width = "()=>  "
    if (catchFollows(text, end)) {
      width = "(()=> "
      for (let parent: ts.Node | undefined = node.parent; parent && skipTrivia(text1, parent.pos) === at; parent = parent.parent) {
        if (t.isExpressionStatement(parent) && isStatementListParent(t, parent.parent)) { width = ";(()=>"; break }
      }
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
  // Operand tries: a call (or tagged template) operand loses its try and runs where it stands; any other
  // operand stays $try(operand).
  const tryValues = new Map<number, TryValue>()
  const tryOperations = new Map<number, string>()
  const parseOnly: Keyword[] = []
  for (const w of tryWords) {
    if (tryOfBlockWords.has(w.at)) continue
    const unary = unaries.get(w.at)
    if (!unary) continue
    const operand = unary.operand
    const operandStart = operand.getStart(file1)
    if (w.operation) {
      tryOperations.set(w.at, w.operation)
      tryValues.set(operandStart, { at: w.at, operand: operandStart, helper: w.operation })
      parseOnly.push({ at: w.at, with: "~" + " ".repeat(w.nameEnd - w.at - 1) })
      continue
    }
    let inner: ts.Expression = operand
    while (t.isParenthesizedExpression(inner)) inner = inner.expression
    const call = (t.isCallExpression(inner) || t.isTaggedTemplateExpression(inner)) && !holdsTry(t, operand, unaries) && !isFormCall(t, inner, unaries)
    if (call) {
      keywords.push({ at: w.at, with: "   " })
      const gap = restrictedTryGap(text, w.at)
      if (gap) keywords.push(gap)
      tried.add(nodeKey(operand, operandStart))
      continue
    }
    tryValues.set(operandStart, { at: w.at, operand: operandStart, helper: "$try" })
    parseOnly.push({ at: w.at, with: "~  " })
  }
  keywords.sort((a, b) => a.at - b.at)
  const base = blank(text, keywords)
  const errors = errorWords(t, tokens)
  parseOnly.push(...errors.parseOnly)
  return { base, parse: blank(base, parseOnly), keywords, effectFunctions, effectBlocks, tryValues, tried, tryOperations,
    errorDeclarations: errors.names, mutableWords: errors.mutable, commas: errors.commas }
}

/** A try operand that is itself a try (a call or parentheses holding one): try (try f()) runs the inner value. */
function holdsTry(t: typeof ts, operand: ts.Expression, unaries: ReadonlyMap<number, ts.PrefixUnaryExpression>): boolean {
  for (let n: ts.Expression = operand; ; n = (n as ts.ParenthesizedExpression).expression) {
    if (t.isPrefixUnaryExpression(n) && n.operator === t.SyntaxKind.TildeToken && unaries.get(n.getStart()) === n) return true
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
function errorWords(t: typeof ts, tokens: readonly SourceToken[]): { names: Set<number>; mutable: Set<number>; commas: Set<number>; parseOnly: Keyword[] } {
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
      if (member.text === "mutable" && memberStart && tokens[m + 1] && !tokens[m + 1].lineBreak && tokens[m + 1].kind !== K.ColonToken &&
        tokens[m + 1].kind !== K.QuestionToken && tokens[m + 1].kind !== K.OpenParenToken) {
        mutable.add(member.start)
        parseOnly.push({ at: member.start, with: "       " })
      }
      if (member.kind === K.CommaToken) { commas.add(member.start); parseOnly.push({ at: member.start, with: ";" }) }
      if (member.kind === K.OpenBraceToken || member.kind === K.OpenParenToken || member.kind === K.OpenBracketToken) {
        if (member.match > m) m = member.match
      }
    }
  }
  return { names, mutable, commas, parseOnly }
}
