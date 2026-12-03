// Recognition of `service` declarations (VIP-9, D281): the head from the scanner tokens, as the fork's parser
// reads it (parseServiceDeclaration, isVibeLangDefaultNamedExport), and the members from TypeScript's parser
// over a same-length copy of the body read as a class (`class C {` ... `}`), so every offset is a source offset.
import type ts from "typescript"
import type { LowerContext, Token } from "vibelang-lang-mapper"

export interface Member {
  readonly start: number
  /** Past the member, and past the comma a method signature consumes (the fork's interface separators). */
  readonly end: number
  readonly isStatic: boolean
  readonly semicolon: boolean
  /** A method or property without a body or initializer: the parser makes it abstract. */
  readonly abstractable: boolean
  /** A written `abstract` modifier: [its start, the next token's start). */
  readonly abstractRange?: readonly [number, number]
  /** `static readonly <name>`: its name, and a string literal initializer's value. */
  readonly staticReadonly?: string
  readonly stringValue?: string
}

export interface Decl {
  /** The first modifier or the keyword: the statement's first token. */
  readonly start: number
  /** Where the replaced head starts: after the last kept modifier (`export default` recovery: at `export`). */
  readonly headStart: number
  readonly kept: readonly string[]
  readonly exported: boolean
  readonly name: string
  readonly nameStart: number
  readonly nameEnd: number
  /** The end of the token before the name, where the name's leading trivia starts. */
  readonly namePos: number
  readonly typeParameters: boolean
  readonly shape?: { readonly start: number; readonly end: number }
  /** The body's `{` and `}`, when written. */
  readonly open?: number
  readonly close?: number
  readonly members: readonly Member[]
  /** TypeScript read the whole body as class members. */
  readonly complete: boolean
  /** The declaration's end: past the body's `}`, the shape, or the name. */
  readonly end: number
}

type Kinds = typeof ts.SyntaxKind

/** The index of the first token starting at or after `pos`, or -1 (binary search). */
export function tokenAt(tokens: readonly Token[], pos: number): number {
  let lo = 0, hi = tokens.length
  while (lo < hi) { const mid = (lo + hi) >> 1; if (tokens[mid].start < pos) lo = mid + 1; else hi = mid }
  return lo < tokens.length ? lo : -1
}

const isIdentifierToken = (K: Kinds, t: Token | undefined): boolean =>
  !!t && (t.kind === K.Identifier || t.kind > K.LastReservedWord && t.kind <= K.LastKeyword)

/** The index just past a balanced `<...>` starting at `i`, or -1. */
function skipAngles(K: Kinds, tokens: readonly Token[], i: number): number {
  let depth = 0
  for (let j = i; j < tokens.length; j++) {
    const k = tokens[j].kind
    if (k === K.LessThanToken) depth++
    else if (k === K.GreaterThanToken) { if (--depth === 0) return j + 1 }
    else if (k === K.GreaterThanGreaterThanToken) { depth -= 2; if (depth <= 0) return j + 1 }
    else if (k === K.OpenBraceToken || k === K.SemicolonToken) return -1
  }
  return -1
}

/** Type-ending tokens a `!` of an A!E!R type follows. */
function endsType(K: Kinds, t: Token): boolean {
  return t.kind === K.Identifier || t.kind === K.GreaterThanToken || t.kind === K.CloseBracketToken ||
    t.kind === K.CloseParenToken || t.kind === K.CloseBraceToken || t.kind === K.StringLiteral || t.kind === K.NumericLiteral ||
    t.kind >= K.FirstKeyword && t.kind <= K.LastKeyword
}

/**
 * The text of [from, to) made TypeScript for the member parse, at the same length: each `!` of an `A!E!R` type
 * becomes `|` before a written slot and a space otherwise, and the effect pack's `try e` and `effect` words become
 * spaces, so the member boundaries TypeScript finds are the fork's.
 */
function maskVibe(K: Kinds, text: string, tokens: readonly Token[], from: number, to: number): string {
  let out = "", cursor = from
  const blank = (t: Token, by: string): void => { out += text.slice(cursor, t.start) + by.padEnd(t.end - t.start); cursor = t.end }
  for (let i = 1; i < tokens.length - 1; i++) {
    const t = tokens[i], next = tokens[i + 1]
    if (t.start < from) continue
    if (t.start >= to) break
    if (t.kind === K.TryKeyword && !next.lineBreak && next.kind !== K.OpenBraceToken) { blank(t, ""); continue }
    // A service's `constructor?(): T` is a method signature named constructor.
    if (t.kind === K.ConstructorKeyword && next.kind !== K.DotToken) { blank(t, "_onstructor"); continue }
    if (t.text === "effect" && t.kind === K.Identifier && !next.lineBreak && (isIdentifierToken(K, next) ||
      [K.FunctionKeyword, K.OpenParenToken, K.OpenBraceToken, K.AsteriskToken].includes(next.kind))) { blank(t, ""); continue }
    if (t.kind !== K.ExclamationToken || t.lineBreak || !endsType(K, tokens[i - 1])) continue
    const slot = !next.lineBreak && next.kind !== K.ExclamationToken && next.kind !== K.OpenBraceToken &&
      (isIdentifierToken(K, next) || next.kind === K.OpenParenToken || next.kind === K.OpenBracketToken ||
        next.kind === K.StringLiteral || next.kind === K.NumericLiteral || next.kind >= K.FirstKeyword && next.kind <= K.LastKeyword)
    blank(t, slot ? "|" : "")
  }
  return out + text.slice(cursor, to)
}

function parseSnippet(ctx: LowerContext, text: string): ts.SourceFile {
  const t = ctx.ts
  return t.createSourceFile("service" + ctx.file.virtualExtension, text, t.ScriptTarget.Latest, true,
    ctx.file.virtualExtension === ".tsx" ? t.ScriptKind.TSX : t.ScriptKind.TS)
}

/**
 * The members of the body [open, close], parsed as a class body at their own offsets, and whether TypeScript read
 * the whole body as class members (a call signature, EK0902, ends its class early).
 */
function membersOf(ctx: LowerContext, open: number, close: number): { members: Member[]; complete: boolean } {
  const t = ctx.ts, K = t.SyntaxKind, text = ctx.source
  const head = "class C "
  const snippet = " ".repeat(open - head.length) + head + maskVibe(K, text, ctx.tokens, open, close + 1)
  const sf = parseSnippet(ctx, snippet)
  const statement = sf.statements[0]
  if (!statement || !t.isClassDeclaration(statement)) return { members: [], complete: false }
  const members: Member[] = []
  for (const m of statement.members) {
    let start = m.getStart(sf)
    // An `effect` member's word, blanked for the parse, is the member's first token.
    const at = tokenAt(ctx.tokens, start)
    if (at > 0 && ctx.tokens[at - 1].text === "effect" && ctx.tokens[at - 1].start > open) start = ctx.tokens[at - 1].start
    let end = m.end
    const modifiers = t.canHaveModifiers(m) ? t.getModifiers(m) ?? [] : []
    const isStatic = t.isClassStaticBlockDeclaration(m) || modifiers.some(x => x.kind === K.StaticKeyword)
    // A bodiless `constructor()` is a method signature in a service body.
    const method = t.isMethodDeclaration(m) || t.isConstructorDeclaration(m), property = t.isPropertyDeclaration(m)
    // TypeScript recovers `find(): T,` with a missing body.
    const body = method && m.body && m.body.end > m.body.pos
    // Trailing bangs of an `A!E!R` contract (`string!`, `T!!`) are the member's, as the fork parses them.
    let next = tokenAt(ctx.tokens, end)
    while (next >= 0 && ctx.tokens[next].kind === K.ExclamationToken && !ctx.tokens[next].lineBreak && ctx.tokens[next].start < close) end = ctx.tokens[next++].end
    if (method && !body && !/[;,]/.test(text[end - 1]) && ctx.tokens[next]?.kind === K.CommaToken) end = ctx.tokens[next].end
    const written = modifiers.find(x => x.kind === K.AbstractKeyword)
    const after = written ? ctx.tokens[tokenAt(ctx.tokens, written.end)] : undefined
    const name = (t.isMethodDeclaration(m) || property) && t.isIdentifier(m.name) ? m.name.text : undefined
    const readonly = modifiers.some(x => x.kind === K.ReadonlyKeyword)
    const init = property ? m.initializer : undefined
    members.push({
      start, end, isStatic, semicolon: t.isSemicolonClassElement(m),
      abstractable: method && !body || property && !m.initializer,
      ...written && after ? { abstractRange: [written.getStart(sf), after.start] as const } : {},
      ...isStatic && readonly && property && name ? { staticReadonly: name } : {},
      ...init && t.isStringLiteralLike(init) ? { stringValue: init.text } : {},
    })
  }
  const complete = statement.end === close + 1
  if (!complete) members.push(unreadMember(ctx, statement.end, close))
  return { members, complete }
}

/** The member TypeScript could not read, from the first token at `from` to its line's end, as an instance member. */
function unreadMember(ctx: LowerContext, from: number, close: number): Member {
  const K = ctx.ts.SyntaxKind, tokens = ctx.tokens
  let j = tokenAt(tokens, from)
  const start = tokens[j].start
  let end = tokens[j].end
  for (; j < tokens.length && tokens[j].start < close; j++) {
    const tok = tokens[j]
    if (tok.start > start && tok.lineBreak) break
    if (tok.start > start && (tok.kind === K.SemicolonToken || tok.kind === K.CommaToken)) { end = tok.end; break }
    if (tok.match > j && [K.OpenParenToken, K.OpenBracketToken, K.OpenBraceToken].includes(tok.kind)) j = tok.match
    end = tokens[j].end
  }
  return { start, end, isStatic: false, semicolon: false, abstractable: false }
}

/** The shape type of `service Name: Shape`, parsed as `type Name = Shape` at its own offsets. */
function shapeOf(ctx: LowerContext, keyword: Token, colon: Token): { start: number; end: number } | undefined {
  const t = ctx.ts, K = t.SyntaxKind, text = ctx.source
  const head = "type" + " ".repeat(keyword.end - keyword.start - 4)
  const snippet = " ".repeat(keyword.start) + head + text.slice(keyword.end, colon.start) + "=" +
    maskVibe(K, text, ctx.tokens, colon.end, text.length)
  const sf = parseSnippet(ctx, snippet)
  const alias = sf.statements[0]
  if (!alias || !t.isTypeAliasDeclaration(alias) || alias.type.end <= colon.end) return undefined
  return { start: alias.type.getStart(sf), end: alias.type.end }
}

const MODIFIER_WORDS = new Set(["export", "default", "declare", "abstract"])

/**
 * The `schema service Name` heads (VIP-57): the token indices of `schema` and of `service`, with `service` and the
 * name on the schema's line (the fork's isStartOfVibeLangSchemaService) and `schema` starting a statement.
 */
export function schemaServices(ctx: LowerContext): { schema: number; service: number }[] {
  const K = ctx.ts.SyntaxKind, tokens = ctx.tokens, out: { schema: number; service: number }[] = []
  tokens.forEach((t, i) => {
    const next = tokens[i + 1], name = tokens[i + 2], before = tokens[i - 1]
    if (t.kind !== K.Identifier || t.text !== "schema" || before?.kind === K.DotToken || before?.kind === K.QuestionDotToken) return
    if (next?.kind !== K.Identifier || next.text !== "service" || next.lineBreak || !isIdentifierToken(K, name) || name.lineBreak) return
    let j = i
    while (j > 0 && !tokens[j].lineBreak && MODIFIER_WORDS.has(tokens[j - 1].text)) j--
    if (j === 0 || tokens[j].lineBreak || [K.SemicolonToken, K.OpenBraceToken, K.CloseBraceToken].includes(tokens[j - 1].kind)) out.push({ schema: i, service: i + 1 })
  })
  return out
}

/**
 * The service declaration whose keyword is the token at `k`, or undefined when the fork reads none there. A schema
 * service's head starts at its `schema`, the token at `schema` (vibelangServiceHead).
 */
export function parseDecl(ctx: LowerContext, k: number, schema = k): Decl | undefined {
  const K = ctx.ts.SyntaxKind, tokens = ctx.tokens
  const keyword = tokens[k]
  // `<p>{service S {}}</p>`: a JSX expression container holds an expression, never a declaration.
  if (ctx.file.virtualExtension === ".tsx" && tokens[k - 1]?.kind === K.OpenBraceToken && tokens[k - 2]?.kind === K.GreaterThanToken) return undefined
  let n = k + 1
  if (tokens[n]?.kind === K.ClassKeyword && !tokens[n].lineBreak) n++
  const nameTok = tokens[n]
  if (!isIdentifierToken(K, nameTok) || nameTok.lineBreak) return undefined
  // Written modifiers: export and default may end a line, declare may not.
  let first = schema
  while (first > 0 && MODIFIER_WORDS.has(tokens[first - 1].text) && (!tokens[first].lineBreak || tokens[first - 1].text !== "declare")) first--
  const words = tokens.slice(first, schema).map(m => m.text)
  const defaultExport = words.length >= 2 && words.at(-1) === "default" && words.at(-2) === "export"
  if (defaultExport && (nameTok.kind === K.AsKeyword || nameTok.kind === K.SatisfiesKeyword)) return undefined
  let headStart = tokens[first].start
  const kept: string[] = []
  // A written abstract is dropped (TS1042) and replaced with the head.
  if (!defaultExport) for (let i = first; i < schema; i++) if (tokens[i].text !== "abstract") { kept.push(tokens[i].text); headStart = tokens[i].end }
  if (!defaultExport) headStart = tokens[tokenAt(tokens, headStart)]?.start ?? keyword.start
  let i = n + 1
  const typeParameters = tokens[i]?.kind === K.LessThanToken
  if (typeParameters) { i = skipAngles(K, tokens, i); if (i < 0) return undefined }
  const base = {
    start: tokens[first].start, headStart, kept, exported: words.includes("export"), name: nameTok.text,
    nameStart: nameTok.start, nameEnd: nameTok.end, namePos: tokens[n - 1].end, typeParameters,
  }
  let shape: { start: number; end: number } | undefined
  if (tokens[i]?.kind === K.ColonToken) {
    shape = shapeOf(ctx, keyword, tokens[i])
    if (!shape) return undefined
    const end = shape.end
    i = tokenAt(tokens, end)
  } else {
    // A written heritage clause (EK0904) is dropped by the parser and stays in the text.
    while (i >= 0 && i < tokens.length && (tokens[i].kind === K.ExtendsKeyword || tokens[i].kind === K.ImplementsKeyword)) {
      while (i < tokens.length && tokens[i].kind !== K.OpenBraceToken && !tokens[i].lineBreak) i++
    }
  }
  const open = i >= 0 ? tokens[i] : undefined
  if (open?.kind !== K.OpenBraceToken || open.match < 0) {
    const end = shape?.end ?? tokens[(typeParameters ? i : n + 1) - 1].end
    return { ...base, ...shape ? { shape } : {}, members: [], complete: true, end }
  }
  const close = tokens[open.match]
  return { ...base, ...shape ? { shape } : {}, open: open.start, close: close.start, ...membersOf(ctx, open.start, close.start), end: close.end }
}
