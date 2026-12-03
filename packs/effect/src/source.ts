// The effect pack's reading of VibeLang source (the fork parser's VIP-1, VIP-2 and VIP-5 forms, and the
// mapper's keyword pass, vibelangmapper join.go vipKeywords). Stock TypeScript cannot parse `effect`, `try e`
// or the other forms, so the pack writes over them, keeping every offset, as the mapper's own blank-and-reparse
// does: `effect` before a function becomes spaces, `effect { … }` becomes `()=>  { … }`, the `try` of a call
// becomes spaces. The remaining operand tries read `~  ` for the parser only. Marks keep what the words said.
import type { ts } from "vibelang-lang-mapper"
import type { Keyword } from "./plan.ts"
import { doRegions, parseVibe, type DoRegion } from "./parse.ts"
import { readBangTypes } from "./bang.ts"
import { provideWords } from "./provide.ts"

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
  kind: "function" | "arrow" | "method" | "block" | "conflict"
  /** A method shape at a statement's start: the shorthand declaration `effect load() { … }` (EK0101). */
  statement?: boolean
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
      case K.AsyncKeyword:
        if (after && !after.lineBreak && (after.kind === K.FunctionKeyword || after.kind === K.OpenParenToken)) out.push({ at: token.start, next: next.start, kind: "conflict" })
        continue
      case K.OpenBraceToken: out.push({ at: token.start, next: next.start, kind: "block" }); continue
      case K.OpenParenToken: {
        const close = tokens[next.match + 1]
        if (next.match > 0 && close && (close.kind === K.EqualsGreaterThanToken || close.kind === K.ColonToken)) out.push({ at: token.start, next: next.start, kind: "arrow" })
        continue
      }
      case K.LessThanToken: out.push({ at: token.start, next: next.start, kind: "arrow" }); continue
      case K.AsteriskToken: case K.OpenBracketToken: case K.PrivateIdentifier: out.push({ at: token.start, next: next.start, kind: "method" }); continue
      case K.StringLiteral: case K.NumericLiteral: case K.BigIntLiteral:
        if (after?.kind === K.OpenParenToken || after?.kind === K.LessThanToken) out.push({ at: token.start, next: next.start, kind: "method" })
        continue
    }
    if (isWord(next) && next.kind !== K.AsKeyword && next.kind !== K.SatisfiesKeyword && next.kind !== K.IsKeyword &&
      next.kind !== K.InKeyword && next.kind !== K.InstanceOfKeyword) {
      if (after?.kind === K.EqualsGreaterThanToken && !after.lineBreak) out.push({ at: token.start, next: next.start, kind: "arrow" })
      else if (after?.kind === K.OpenParenToken || after?.kind === K.LessThanToken) {
        out.push({ at: token.start, next: next.start, kind: "method", statement: startsDeclaration(t, tokens, i) })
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
    if (prev.kind === K.CloseBraceToken && prev.match > 0 && (tokens[prev.match - 1]?.kind === K.TryKeyword || tokens[prev.match - 1]?.kind === K.FinallyKeyword)) continue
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
  const candidates = effectCandidates(t, tokens)
  // Pass 1: every candidate written over, every operand try as `~`, to see which candidates are functions.
  const first: Keyword[] = [...parseOnly]
  const classBodies = classBodyRanges(t, tokens)
  const blockEnds = new Map<number, number>()
  for (const c of candidates) {
    const index = tokens.findIndex(token => token.start === c.next)
    if (c.kind === "block") {
      const end = tokens[tokens[index].match]?.end ?? -1
      blockEnds.set(c.at, end)
      if (end >= 0 && (catchFollows(text, end) || operandBlock(t, tokens, index - 1) && /[ \t\r\n]/.test(text[end] ?? ""))) {
        first.push({ at: c.at, with: catchFollows(text, end) && startsDeclaration(t, tokens, index - 1) ? ";(()=>" : "(()=> " }, { at: end, with: ")" })
        continue
      }
      first.push({ at: c.at, with: "()=>  " })
      continue
    }
    const inClass = classBodies.some(([open, close]) => open < c.at && c.at < close && innermostBrace(tokens, index - 1) === open)
    first.push({ at: c.at, with: c.kind === "method" && inClass && (tokens[index].kind === K.OpenBracketToken || tokens[index].kind === K.AsteriskToken) ? ";     " : "      " })
  }
  const tryWords: { at: number; operation?: string; nameEnd: number; index: number }[] = []
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (token.kind !== K.TryKeyword) continue
    const prev = tokens[i - 1], next = tokens[i + 1]
    if (prev && (prev.kind === K.DotToken || prev.kind === K.QuestionDotToken || prev.kind === K.ForKeyword)) continue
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
      first.push({ at: w.at, with: "   " })
      continue
    }
    first.push({ at: w.at, with: "~" + " ".repeat(w.nameEnd - w.at - 1) })
  }
  const dos = doRegions(t, tokens)
  const text1 = readBangTypes(t, blank(text, first), tokens, jsx, dos).text
  const file1 = parseVibe(t, text1, dos, jsx)
  const startOf = (node: ts.Node): number => skipTrivia(text1, node.pos)
  const effectFunctions = new Set<number>()
  const effectBlockStarts = new Set<number>()
  const byOwnStart = new Map<number, ts.Node>()
  const unaries = new Map<number, ts.PrefixUnaryExpression>()
  const functions: ts.Node[] = []
  const visit1 = (node: ts.Node): void => {
    if (isFunctionLike(t, node)) {
      const at = ownStart(t, node, text1)
      if (!byOwnStart.has(at)) byOwnStart.set(at, node)
    }
    if (t.isFunctionLike(node) && (node as ts.FunctionLikeDeclaration).body || t.isEnumDeclaration(node)) functions.push(node)
    if (t.isPropertyDeclaration(node) && node.initializer) functions.push(node.initializer)
    if (t.isPrefixUnaryExpression(node) && node.operator === K.TildeToken) unaries.set(startOf(node), node)
    t.forEachChild(node, visit1)
  }
  visit1(file1)
  const keywords: Keyword[] = []
  const dropped = new Map<number, number>()
  const effectNodes = new Set<ts.Node>()
  for (const c of candidates) {
    if (c.kind === "block") {
      const node = byOwnStart.get(c.at) ?? byOwnStart.get(c.at + 1) ?? byOwnStart.get(c.at + 2)
      if (!node || !t.isArrowFunction(node) || !t.isBlock(node.body) || startOf(node.body) !== c.next) continue
      effectBlockStarts.add(c.at)
      effectNodes.add(node)
      continue
    }
    if (c.kind === "conflict") { keywords.push({ at: c.at, with: "      " }); continue }
    const node = byOwnStart.get(c.next)
    if (c.statement && !(node && t.isMethodDeclaration(node))) { keywords.push({ at: c.at, with: "      " }); continue }
    if (!node) continue
    if (c.kind === "arrow" && !t.isArrowFunction(node)) continue
    if (c.kind === "method" && !t.isMethodDeclaration(node)) continue
    if (c.kind === "function" && !t.isFunctionDeclaration(node) && !t.isFunctionExpression(node)) continue
    effectFunctions.add(c.next)
    effectNodes.add(node)
    // An earlier stage's `effect function` argument of its helper call ($task, $workflow) is spelled `function`.
    let callee: ts.Node | undefined = t.isCallExpression(node.parent) ? node.parent.expression : undefined
    while (callee && t.isCallExpression(callee)) callee = callee.expression
    if (callee && t.isIdentifier(callee) && dropCallees.has(callee.text)) dropped.set(c.at, c.next)
    let width = "      "
    if (t.isMethodDeclaration(node) && t.isClassLike(node.parent) && (node.asteriskToken || t.isComputedPropertyName(node.name)) &&
      !(t.canHaveModifiers(node) && t.getModifiers(node)?.length)) width = ";     "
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
      parseOnly.push({ at, with: "(()=> " }, { at: end, with: ")" })
      standInParens.add(at)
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
      !dos.some(d => d.at === startOf(inner))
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
  // fork and join: reserved in effect code (the innermost function is written effect), else recovered only in
  // their unambiguous legacy shapes.
  const ranges = functions.map(fn => ({ start: skipTrivia(text1, fn.pos), end: fn.end, effect: effectNodes.has(fn),
    async: !!(t.canHaveModifiers(fn) && t.getModifiers(fn)?.some(m => m.kind === K.AsyncKeyword)), fn }))
  const innermost = (pos: number): (typeof ranges)[number] | undefined => {
    let best: (typeof ranges)[number] | undefined
    for (const r of ranges) if (r.start <= pos && pos < r.end && (!best || r.start >= best.start)) best = r
    return best
  }
  const inEffect = (pos: number): boolean => {
    let best: { start: number; end: number; effect: boolean } | undefined
    for (const r of ranges) if (r.start <= pos && pos < r.end && (!best || r.start >= best.start)) best = r
    return !!best?.effect
  }
  const fibers = fiberWords(t, tokens, inEffect)
  parseOnly.push(...fibers.parseOnly)
  // VibeLang's await ($await): in effect code, an operand on its line.
  const awaits = new Set<number>()
  for (let i = 0; i + 1 < tokens.length; i++) {
    const token = tokens[i], next = tokens[i + 1]
    const home = innermost(token.start)
    if (token.kind !== K.AwaitKeyword || next.lineBreak || !home || home.async || !t.isFunctionLike(home.fn)) continue
    if ([K.OpenBracketToken, K.OpenBraceToken, K.OpenParenToken, K.NoSubstitutionTemplateLiteral, K.TemplateHead, K.Identifier,
      K.StringLiteral, K.NumericLiteral, K.BigIntLiteral].includes(next.kind) || next.kind >= K.FirstKeyword && next.kind <= K.LastKeyword) awaits.add(token.start)
  }
  keywords.sort((a, b) => a.at - b.at)
  const base = blank(text, keywords)
  return { base, parse: blank(base, parseOnly), keywords, effectFunctions, effectBlocks, tryValues, tried, tryOperations,
    errorDeclarations: errors.names, mutableWords: mutable.words, commas: errors.commas, catches,
    fibers: fibers.marks, loops: loops.marks, masks: masks.marks, dos, standInParens, provides: provides.marks, awaits, dropped, throws: voids.throws, retiredAwaits: voids.awaits }
}

/** A fiber form the parser writes as a call: fork, a fork owner, or join, by the stand-in's position. */
export interface FiberMark {
  readonly kind: "fork" | "join" | "forkScoped" | "forkDetach" | "forkIn"
  /** The keyword's position (the call's start). */
  readonly at: number
  /** For fork.in(scope): the scope's parentheses. */
  readonly open?: number
  readonly close?: number
}

/** fork and join operators (vibelang_fibers.go): their words read as `void`, an owner's tail as spaces. */
function fiberWords(t: typeof ts, tokens: readonly SourceToken[], inEffect: (pos: number) => boolean): { marks: Map<number, FiberMark>; parseOnly: Keyword[] } {
  const K = t.SyntaxKind
  const marks = new Map<number, FiberMark>()
  const parseOnly: Keyword[] = []
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (token.kind !== K.Identifier || token.text !== "fork" && token.text !== "join") continue
    const prev = tokens[i - 1], next = tokens[i + 1]
    if (prev && (prev.kind === K.DotToken || prev.kind === K.QuestionDotToken)) continue
    if (!next) continue
    if (prev && [K.FunctionKeyword, K.ConstKeyword, K.LetKeyword, K.VarKeyword, K.ClassKeyword].includes(prev.kind)) continue
    const effect = inEffect(token.start)
    if (token.text === "fork" && next.kind === K.DotToken) {
      const owner = tokens[i + 2]?.text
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
      }
      continue
    }
    if (next.kind === K.EqualsGreaterThanToken || next.kind === K.EqualsToken || next.kind === K.ColonToken ||
      next.kind === K.CommaToken || next.kind === K.CloseParenToken || next.kind === K.SemicolonToken || next.kind === K.CloseBraceToken ||
      next.kind === K.CloseBracketToken || next.kind === K.DotToken || next.kind === K.QuestionDotToken) continue
    let ok = effect && startsOperand(t, next)
    if (!effect && !next.lineBreak) {
      ok = token.text === "fork"
        ? [K.Identifier, K.ThisKeyword, K.NewKeyword, K.SuperKeyword, K.AwaitKeyword].includes(next.kind)
        : [K.Identifier, K.ThisKeyword].includes(next.kind)
    }
    if (!ok || next.kind === K.OpenBraceToken && !effect) continue
    marks.set(token.start, { kind: token.text === "fork" ? "fork" : "join", at: token.start })
    parseOnly.push({ at: token.start, with: "void" })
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
function loopWords(t: typeof ts, tokens: readonly SourceToken[]): { marks: Map<number, LoopMark>; parseOnly: Keyword[] } {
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
    if (word.text !== "concurrent" || word.kind !== K.Identifier) continue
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

function maskWords(t: typeof ts, tokens: readonly SourceToken[]): { marks: Map<number, MaskMark>; parseOnly: Keyword[] } {
  const K = t.SyntaxKind
  const marks = new Map<number, MaskMark>()
  const parseOnly: Keyword[] = []
  for (let i = 0; i + 1 < tokens.length; i++) {
    const token = tokens[i], next = tokens[i + 1]
    if (token.kind !== K.Identifier || !["uninterruptible", "restore", "interruptible"].includes(token.text)) continue
    if (next.kind !== K.OpenBraceToken || next.lineBreak || !startsDeclaration(t, tokens, i)) continue
    marks.set(next.start, { word: token.text as MaskMark["word"], at: token.start })
    parseOnly.push({ at: token.start, with: " ".repeat(token.text.length) })
  }
  return { marks, parseOnly }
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
      if (member.kind === K.CommaToken) { commas.add(member.start); parseOnly.push({ at: member.start, with: ";" }) }
      if (member.kind === K.OpenBraceToken || member.kind === K.OpenParenToken || member.kind === K.OpenBracketToken) {
        if (member.match > m) m = member.match
      }
    }
  }
  return { names, mutable, commas, parseOnly }
}

/** The brace ranges of class bodies: the first { after `class` outside parentheses and type arguments. */
function classBodyRanges(t: typeof ts, tokens: readonly SourceToken[]): [number, number][] {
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
function innermostBrace(tokens: readonly SourceToken[], i: number): number {
  for (let j = i; j >= 0; j--) {
    const token = tokens[j]
    if (token.text === "}" && token.match >= 0 && token.match < j) { j = token.match; continue }
    if ((token.text === ")" || token.text === "]") && token.match >= 0 && token.match < j) { j = token.match; continue }
    if (token.text === "{") return token.start
  }
  return -1
}

/** Whether the effect word at token i stands as the operand of fork, join or a fork owner. */
function operandBlock(t: typeof ts, tokens: readonly SourceToken[], i: number): boolean {
  const prev = tokens[i - 1]
  if (!prev) return false
  if (prev.text === "fork" || prev.text === "join") return true
  return (prev.text === "scoped" || prev.text === "detached") && tokens[i - 2]?.text === "." && tokens[i - 3]?.text === "fork"
}

const STATEMENT_BOUNDARY = new Set(["", ";", "{", "}", "else", "do", ":"])

/** Throw expressions and retired await operations: their words read as `void` and spaces. */
function voidWords(t: typeof ts, tokens: readonly SourceToken[]): { throws: Set<number>; awaits: Set<number>; parseOnly: Keyword[] } {
  const K = t.SyntaxKind
  const throws = new Set<number>(), awaits = new Set<number>()
  const parseOnly: Keyword[] = []
  for (let i = 0; i + 1 < tokens.length; i++) {
    const token = tokens[i], prev = tokens[i - 1], next = tokens[i + 1]
    if (token.kind === K.ThrowKeyword) {
      if (!prev || STATEMENT_BOUNDARY.has(prev.text) || prev.kind === K.CloseParenToken && prev.controlHeader || token.lineBreak && prev.kind !== K.EqualsGreaterThanToken &&
        ![K.QuestionQuestionToken, K.BarBarToken, K.AmpersandAmpersandToken, K.EqualsToken, K.OpenParenToken, K.CommaToken].includes(prev.kind)) continue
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
function mutableWords(t: typeof ts, tokens: readonly SourceToken[]): { words: Map<number, number>; parseOnly: Keyword[] } {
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
