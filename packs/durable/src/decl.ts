// Reads one `task` or `workflow` declaration (parser/vibelang_durable.go parseDurableDeclaration). The braces come
// from the scanner's tokens; the members are parsed by TypeScript as a class body, with the VibeLang syntax in it
// (the `effect` modifier, `A!E` return types, `try` and the other effect prefixes in the body) blanked to spaces
// at the same offsets, so every position maps back by one constant.
import type { LowerContext, Token, ts } from "vibelang-lang-mapper"

export type Kind = "task" | "workflow"
export interface Span { readonly start: number; readonly end: number }
export interface Option { readonly name: Span; readonly init: Span; readonly start: number }
/** A return type's `A!E!R` slots, split at its top-level `!`s; an empty slot is a `!` with nothing after it. */
export interface ReturnType extends Span { readonly slots: readonly Span[] }
/** A call body parsed on its own, with its source offsets. */
export interface Body { readonly block: ts.Block; readonly start: (node: ts.Node) => number; readonly at: (pos: number) => number }
export interface Call {
  readonly start: number
  readonly block?: Body
  readonly name: Span
  readonly fn: ts.MethodDeclaration
  readonly params: Span
  readonly returnType?: ReturnType
  readonly body?: Span
  readonly end: number
}
export interface Decl {
  readonly kind: Kind
  readonly word: Span
  readonly name: Span & { readonly text: string }
  readonly open: number
  readonly close: number
  readonly options: readonly Option[]
  readonly call?: Call
  readonly errors: readonly (Span & { readonly signature?: boolean })[]
  readonly file: ts.SourceFile
  /** Source offset of a node's first token, and of a synthetic offset. */
  readonly start: (node: ts.Node) => number
  readonly at: (pos: number) => number
}

const EXPECT_TYPE = new Set(["ColonToken", "ExclamationToken", "BarToken", "AmpersandToken", "EqualsGreaterThanToken", "CommaToken",
  "LessThanToken", "OpenParenToken", "OpenBracketToken", "QuestionToken", "KeyOfKeyword", "TypeOfKeyword", "ReadonlyKeyword", "InferKeyword", "NewKeyword"])
const CONTINUE_TYPE = new Set(["ExclamationToken", "BarToken", "AmpersandToken", "DotToken", "OpenBracketToken", "LessThanToken", "EqualsGreaterThanToken", "QuestionToken"])

/** Index of the first token after the type that starts at `from`: the body's `{`, a `;`, a new member, or `limit`. */
export function typeEnd(t: typeof ts, tokens: readonly Token[], from: number, limit: number): number {
  const K = t.SyntaxKind
  let angle = 0
  for (let i = from; i < limit; i++) {
    const token = tokens[i], kind = K[token.kind], prev = tokens[i - 1]
    // `A!!` leaves E out: the `{` after it is the body, not a type literal.
    const expecting = i === from || EXPECT_TYPE.has(K[prev.kind]) && !(prev.kind === K.ExclamationToken && tokens[i - 2]?.kind === K.ExclamationToken)
    if (angle === 0 && i > from && token.lineBreak && !expecting && !CONTINUE_TYPE.has(kind)) return i
    if (token.kind === K.LessThanToken) angle++
    else if (token.kind === K.GreaterThanToken) angle = Math.max(0, angle - 1)
    else if (token.kind === K.OpenParenToken || token.kind === K.OpenBracketToken) i = token.match >= 0 ? token.match : i
    else if (token.kind === K.OpenBraceToken) {
      if (angle === 0 && !expecting) return i
      i = token.match >= 0 ? token.match : i
    } else if (angle === 0 && (token.kind === K.SemicolonToken || token.kind === K.CloseBraceToken)) return i
  }
  return limit
}

const EFFECT_PREFIX = new Set(["fork", "join", "concurrent"])
const isWord = (t: typeof ts, token: Token): boolean => token.kind === t.SyntaxKind.Identifier || token.kind >= t.SyntaxKind.FirstKeyword && token.kind <= t.SyntaxKind.LastKeyword

/**
 * Source ranges to blank so TypeScript parses the members: the `effect` modifier, method return types (kept as
 * `A!E!R` slots) and the inside of method bodies (kept as spans, parsed on their own), all at member level.
 */
function memberMasks(t: typeof ts, tokens: readonly Token[], from: number, to: number, effects: Map<number, number>,
  types: Map<number, ReturnType>, bodies: Map<number, Span>): [number, number][] {
  const K = t.SyntaxKind, out: [number, number][] = []
  for (let i = from; i < to; i++) {
    const token = tokens[i], next = tokens[i + 1]
    if (token.match > i && token.kind !== K.TemplateHead) { i = token.match; continue }
    if (!isWord(t, token) || !next) continue
    if (token.text === "effect" && !next.lineBreak && (next.kind === K.Identifier || next.kind === K.AsteriskToken)) {
      out.push([token.start, token.end]); effects.set(next.start, token.start)
    } else if (next.kind === K.OpenParenToken && next.match > 0) {
      let k = next.match + 1
      if (tokens[k]?.kind === K.ColonToken) {
        const end = typeEnd(t, tokens, k + 1, to)
        if (end > k + 1) {
          const last = tokens[end - 1], slots: Span[] = []
          let slot = tokens[k + 1].start
          for (let j = k + 1; j < end; j++) {
            if (tokens[j].kind === K.ExclamationToken && !angleDepth(t, tokens, k + 1, j)) { slots.push({ start: slot, end: tokens[j].start }); slot = tokens[j].end }
            else if (tokens[j].match > j) j = tokens[j].match
          }
          slots.push({ start: slot, end: Math.max(slot, last.end) })
          types.set(token.start, { start: tokens[k + 1].start, end: last.end, slots })
          out.push([tokens[k].start, last.end])
        }
        k = end
      }
      const open = tokens[k]
      if (open?.kind === K.OpenBraceToken && open.match > k) {
        bodies.set(token.start, { start: open.start, end: tokens[open.match].end })
        out.push([open.end, tokens[open.match].start])
        i = open.match
      } else i = Math.max(i, k - 1)
    }
  }
  return out
}

/** Source ranges to blank in a call body so TypeScript parses it: `try` (and `try.all`), `effect`, `fork`, `join`. */
function bodyMasks(t: typeof ts, tokens: readonly Token[], from: number, to: number): [number, number][] {
  const K = t.SyntaxKind, out: [number, number][] = []
  for (let i = from; i < to; i++) {
    const token = tokens[i], next = tokens[i + 1]
    if (!isWord(t, token) || !next || next.lineBreak) continue
    if (token.kind === K.TryKeyword && next.kind !== K.OpenBraceToken) {
      out.push([token.start, next.kind === K.DotToken && tokens[i + 2] ? tokens[i + 2].end : token.end])
    } else if (token.text === "effect" && next.kind !== K.DotToken || EFFECT_PREFIX.has(token.text) &&
      (next.kind === K.Identifier || next.kind === K.OpenParenToken || next.kind === K.OpenBracketToken)) {
      out.push([token.start, token.end])
    }
  }
  return out
}

/** text with each range blanked to spaces (line breaks kept); overlapping ranges are clipped. */
function blanked(source: string, from: number, to: number, ranges: [number, number][]): string {
  let out = "", cursor = from
  for (const [a, b] of ranges.sort((x, y) => x[0] - y[0])) {
    if (b <= cursor) continue
    out += source.slice(cursor, Math.max(cursor, a)) + blank(source.slice(Math.max(cursor, a), b)); cursor = b
  }
  return out + source.slice(cursor, to)
}

function angleDepth(t: typeof ts, tokens: readonly Token[], from: number, at: number): number {
  let angle = 0
  for (let k = from; k < at; k++) {
    if (tokens[k].kind === t.SyntaxKind.LessThanToken) angle++
    else if (tokens[k].kind === t.SyntaxKind.GreaterThanToken) angle = Math.max(0, angle - 1)
    else if (tokens[k].match > k) k = tokens[k].match
  }
  return angle
}

const blank = (text: string): string => text.replace(/[^\r\n]/g, " ")

/** Reads the declaration whose word is tokens[i], or undefined when it has no `{ … }` body to lower. */
export function readDecl(ctx: LowerContext, index: ReadonlyMap<number, number>, i: number, kind: Kind): Decl | undefined {
  const t = ctx.ts, K = t.SyntaxKind, tokens = ctx.tokens, source = ctx.source
  const word = tokens[i], nameToken = tokens[i + 1]
  const errors: (Span & { signature?: boolean })[] = []
  let j = i + 2
  if (tokens[j]?.kind === K.LessThanToken) {
    const from = j
    for (let angle = 0; j < tokens.length; j++) {
      if (tokens[j].kind === K.LessThanToken) angle++
      else if (tokens[j].kind === K.GreaterThanToken && --angle === 0) break
    }
    errors.push({ start: tokens[from].start, end: tokens[j]?.end ?? tokens[from].end })
    j++
  }
  const open = tokens[j]
  if (open?.kind !== K.OpenBraceToken || open.match < 0) return undefined
  const close = tokens[open.match]
  const effects = new Map<number, number>(), types = new Map<number, ReturnType>(), bodies = new Map<number, Span>()
  const members = memberMasks(t, tokens, j + 1, open.match, effects, types, bodies)
  const body = blanked(source, nameToken.start, close.end, members)
  const base = nameToken.start - "class ".length
  const kindOf = ctx.file.virtualExtension === ".tsx" ? t.ScriptKind.TSX : t.ScriptKind.TS
  const file = t.createSourceFile(`durable${ctx.file.virtualExtension}`, "class " + body, t.ScriptTarget.Latest, true, kindOf)
  const at = (pos: number): number => pos + base
  const start = (node: ts.Node): number => at(node.getStart(file))
  const decl = file.statements[0]
  if (!decl || !t.isClassDeclaration(decl)) return undefined
  const options: Option[] = []
  let call: Call | undefined
  for (const member of decl.members) {
    if (t.isSemicolonClassElement(member)) continue
    const memberStart = start(member), effect = effects.has(memberStart), from = effects.get(memberStart) ?? memberStart
    const modifiers = (t.canHaveModifiers(member) ? t.getModifiers(member) : undefined) ?? []
    const has = (k: ts.SyntaxKind): boolean => modifiers.some(m => m.kind === k)
    if (t.isMethodDeclaration(member) && t.isIdentifier(member.name) && member.name.text === "call" && !has(K.StaticKeyword) &&
      !call && effect && !member.asteriskToken && !member.questionToken && !member.exclamationToken) {
      const returnType = types.get(start(member.name))
      let k = index.get(start(member.name)) ?? tokens.length
      while (k < tokens.length && tokens[k].kind !== K.OpenParenToken) k++
      const paren = tokens[k]
      const closeParen = paren && paren.match > 0 ? tokens[paren.match] : undefined
      const span = bodies.get(start(member.name))
      call = { start: from, name: { start: start(member.name), end: at(member.name.end) }, fn: member, block: span && parseBody(ctx, index, span, kindOf),
        params: { start: paren?.start ?? at(member.name.end), end: closeParen?.end ?? at(member.name.end) }, returnType,
        body: member.body ? { start: start(member.body), end: at(member.body.end) } : undefined,
        end: Math.max(at(member.end), returnType?.end ?? 0) }
    } else if (t.isPropertyDeclaration(member) && has(K.StaticKeyword) && has(K.ReadonlyKeyword) && member.initializer &&
      (t.isIdentifier(member.name) || t.isStringLiteral(member.name))) {
      options.push({ start: memberStart, name: { start: start(member.name), end: at(member.name.end) },
        init: { start: start(member.initializer), end: at(member.initializer.end) } })
    } else errors.push({ start: from, end: Math.max(at(member.end), types.get(start(member.name ?? member))?.end ?? 0) })
  }
  if (!call) errors.push({ start: word.start, end: nameToken.end })
  if (call && kind === "task" && !signatureWritten(t, source, call)) errors.push({ start: call.start, end: call.name.end, signature: true })
  if (call && kind === "workflow" && !call.body) errors.push({ start: call.start, end: call.end })
  return { kind, word: { start: word.start, end: word.end }, name: { start: nameToken.start, end: nameToken.end, text: nameToken.text },
    open: open.start, close: close.start, options, call, errors, file, start, at }
}

function parseBody(ctx: LowerContext, index: ReadonlyMap<number, number>, span: Span, kind: ts.ScriptKind): Body | undefined {
  const t = ctx.ts, tokens = ctx.tokens, open = index.get(span.start)
  if (open === undefined) return undefined
  const prefix = "function _() ", base = span.start - prefix.length
  const text = prefix + blanked(ctx.source, span.start, span.end, bodyMasks(t, tokens, open + 1, tokens[open].match))
  const file = t.createSourceFile(`call${ctx.file.virtualExtension}`, text, t.ScriptTarget.Latest, true, kind)
  const fn = file.statements[0]
  if (!fn || !t.isFunctionDeclaration(fn) || !fn.body) return undefined
  return { block: fn.body, start: node => node.getStart(file) + base, at: pos => pos + base }
}

/** A task's call writes a type for every parameter and its return type, and leaves R out (durableSignatureWritten). */
function signatureWritten(t: typeof ts, source: string, call: Call): boolean {
  if (!call.returnType) return false
  if (call.fn.parameters.some(p => !p.type || !t.isIdentifier(p.name) || p.dotDotDotToken)) return false
  const r = call.returnType.slots[2]
  return !r || r.start === r.end || source.slice(r.start, r.end).trim() === "never"
}
