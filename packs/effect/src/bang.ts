// Reading `A!E!R` (the fork parser's parseVibeLangEffectType). Stock TypeScript reads the first `!` after a type
// as a JSDoc postfix non-null type; that tells where an Effect type's result ends. The slots that follow are
// scanned by tokens. The pass writes a placeholder type reference (`_` and spaces) over the whole Effect type for
// the main parse, and parses the result and each slot on their own, at their own offsets.
import type { ts } from "vibelang-lang-mapper"
import { parseFile, skipTrivia, type SourceToken } from "./source.ts"
import { parseVibe, type DoRegion } from "./parse.ts"

/** One slot after a `!`: written (node), empty on its own `!`, or omitted (no `!`). */
export interface BangSlot {
  /** The slot's `!`, or -1 when the slot is omitted. */
  readonly bang: number
  readonly node?: ts.TypeNode
}

export interface BangType {
  readonly start: number
  readonly end: number
  readonly result: ts.TypeNode
  /** The errors and requirements slots. */
  readonly slots: readonly [BangSlot, BangSlot]
}

interface Region {
  start: number
  end: number
  result: [number, number]
  slots: { bang: number; range?: [number, number] }[]
}

const TYPE_KEYWORDS = new Set(["string", "number", "boolean", "bigint", "symbol", "object", "any", "unknown", "never", "void",
  "undefined", "null", "this", "true", "false", "typeof", "keyof", "unique", "readonly", "infer", "new", "asserts"])

/** Scans types by tokens: the end index of a union-level type starting at index i, or i when none starts there. */
class TypeScanner {
  private readonly t: typeof ts
  private readonly tokens: readonly SourceToken[]
  constructor(t: typeof ts, tokens: readonly SourceToken[]) { this.t = t; this.tokens = tokens }

  startsType(i: number): boolean {
    const token = this.tokens[i], K = this.t.SyntaxKind
    if (!token) return false
    switch (token.kind) {
      case K.Identifier: case K.OpenParenToken: case K.OpenBracketToken: case K.OpenBraceToken:
      case K.StringLiteral: case K.NumericLiteral: case K.BigIntLiteral: case K.NoSubstitutionTemplateLiteral:
      case K.TemplateHead: case K.MinusToken: case K.BarToken: case K.AmpersandToken:
        return true
      case K.LessThanToken:
        // `<` starts a type only for a generic function type `<T>(...) => R`, never binary `< 3` (VIP-39 #17).
        return this.tokens[this.group(i)]?.kind === K.OpenParenToken
    }
    return TYPE_KEYWORDS.has(token.text) || token.kind >= K.FirstKeyword && token.kind <= K.LastKeyword && !this.reserved(token.kind)
  }

  private reserved(kind: ts.SyntaxKind): boolean {
    const K = this.t.SyntaxKind
    return [K.ExtendsKeyword, K.ImplementsKeyword, K.InKeyword, K.InstanceOfKeyword, K.ReturnKeyword, K.ThrowKeyword, K.ConstKeyword, K.LetKeyword, K.VarKeyword, K.IfKeyword, K.ElseKeyword].includes(kind)
  }

  /** Index after the balanced group opened at i (uses the scanner's matches for ( [ {, counts < >). */
  private group(i: number): number {
    const token = this.tokens[i], K = this.t.SyntaxKind
    if (token.kind === K.LessThanToken) {
      let depth = 0
      for (let j = i; j < this.tokens.length; j++) {
        const k = this.tokens[j].kind
        if (k === K.LessThanToken) depth++
        else if (k === K.GreaterThanToken && --depth === 0) return j + 1
        else if (k === K.OpenParenToken || k === K.OpenBracketToken || k === K.OpenBraceToken) {
          if (this.tokens[j].match < 0) return j
          j = this.tokens[j].match
        } else if (k === K.SemicolonToken || k === K.CloseParenToken || k === K.CloseBracketToken || k === K.CloseBraceToken) return j
      }
      return this.tokens.length
    }
    if (token.match < 0) return this.tokens.length
    if (token.kind === K.TemplateHead) return token.match + 1
    return token.match + 1
  }

  /** A union-level type (parseUnionTypeOrHigher, or a function type) from i; returns the index after it. */
  type(i: number): number {
    const K = this.t.SyntaxKind
    const tokens = this.tokens
    // A function or constructor type: (…) => T, <T>(…) => T, new (…) => T.
    let j = i
    if (tokens[j]?.text === "new" || tokens[j]?.text === "abstract" && tokens[j + 1]?.text === "new") j += tokens[j].text === "new" ? 1 : 2
    if (tokens[j]?.kind === K.LessThanToken) {
      const after = this.group(j)
      if (tokens[after]?.kind === K.OpenParenToken) j = after
    }
    if (tokens[j]?.kind === K.OpenParenToken && tokens[j].match > 0 && tokens[tokens[j].match + 1]?.kind === K.EqualsGreaterThanToken &&
      this.isParamList(j, tokens[j].match)) {
      return this.returnType(tokens[j].match + 2)
    }
    if (tokens[i]?.kind === K.BarToken || tokens[i]?.kind === K.AmpersandToken) i++
    for (;;) {
      i = this.operand(i)
      const next = tokens[i]
      if (next && (next.kind === K.BarToken || next.kind === K.AmpersandToken)) { i++; continue }
      return i
    }
  }

  /** Whether tokens[open..close] can be a function type's parameter list (not e.g. `(infer E)` before an arrow's `=>`). */
  private isParamList(open: number, close: number): boolean {
    const K = this.t.SyntaxKind, tokens = this.tokens
    let i = open + 1
    while (i < close) {
      if (tokens[i].kind === K.DotDotDotToken) i++
      const name = tokens[i]
      if (!name) return false
      if (name.kind === K.OpenBraceToken || name.kind === K.OpenBracketToken) {
        if (name.match < 0 || name.match >= close) return false
        i = name.match + 1
      } else if (name.kind === K.Identifier || name.kind === K.ThisKeyword || name.kind >= K.AbstractKeyword && name.kind <= K.LastKeyword) {
        if (name.text === "infer" && i + 1 < close && tokens[i + 1].kind !== K.ColonToken && tokens[i + 1].kind !== K.QuestionToken && tokens[i + 1].kind !== K.CommaToken) return false
        i++
      } else return false
      if (tokens[i]?.kind === K.QuestionToken) i++
      if (tokens[i]?.kind === K.ColonToken) {
        i++
        let depth = 0
        while (i < close && (depth > 0 || tokens[i].kind !== K.CommaToken)) {
          const k = tokens[i].kind
          if (k === K.OpenParenToken || k === K.OpenBracketToken || k === K.OpenBraceToken) { if (tokens[i].match < 0) return false; i = tokens[i].match + 1; continue }
          if (k === K.LessThanToken) depth++
          else if (k === K.GreaterThanToken && depth > 0) depth--
          i++
        }
      }
      if (i < close) { if (tokens[i].kind !== K.CommaToken) return false; i++ }
    }
    return true
  }

  private returnType(i: number): number {
    const end = this.type(i)
    // `asserts x is T`, `x is T`
    if (this.tokens[end]?.kind === this.t.SyntaxKind.IsKeyword) return this.type(end + 1)
    return end
  }

  private operand(i: number): number {
    const K = this.t.SyntaxKind
    const tokens = this.tokens
    while (tokens[i] && ["keyof", "unique", "readonly", "infer"].includes(tokens[i].text) && this.startsType(i + 1)) {
      if (tokens[i].text === "infer") {
        i += 2
        if (tokens[i]?.kind === K.ExtendsKeyword) i = this.operand(i + 1)
        return this.postfix(i)
      }
      i++
    }
    const token = tokens[i]
    if (!token) return i
    if (token.text === "typeof") {
      i++
      while (tokens[i] && (tokens[i + 1]?.kind === K.DotToken)) i += 2
      i++
      if (tokens[i]?.kind === K.LessThanToken && !tokens[i].lineBreak) i = this.group(i)
      return this.postfix(i)
    }
    if (token.kind === K.MinusToken) i++
    const primary = tokens[i]
    if (!primary) return i
    switch (primary.kind) {
      case K.OpenParenToken: case K.OpenBracketToken: case K.OpenBraceToken: case K.TemplateHead:
        i = this.group(i)
        break
      default:
        i++
        while (tokens[i]?.kind === K.DotToken && tokens[i + 1]) i += 2
        if (tokens[i]?.kind === K.LessThanToken && !tokens[i].lineBreak) i = this.group(i)
    }
    return this.postfix(i)
  }

  private postfix(i: number): number {
    const K = this.t.SyntaxKind
    while (this.tokens[i]?.kind === K.OpenBracketToken && !this.tokens[i].lineBreak) i = this.group(i)
    return i
  }
}

const isTypeNode = (t: typeof ts, node: ts.Node): boolean => node.kind >= t.SyntaxKind.FirstTypeNode && node.kind <= t.SyntaxKind.LastTypeNode

/** The Effect types of text: regions found through the JSDoc postfix ! nodes of a parse of it. */
function regions(t: typeof ts, text: string, file: ts.SourceFile, tokens: readonly SourceToken[]): Region[] {
  const K = t.SyntaxKind
  const scanner = new TypeScanner(t, tokens)
  const tokenAt = new Map(tokens.map((token, i) => [token.start, i]))
  const found: Region[] = []
  const visit = (start: ts.Node): void => {
    if (t.isJSDocNonNullableType(start) && start.postfix) {
      let node: ts.JSDocNonNullableType = start
      while (t.isJSDocNonNullableType(node.type) && node.type.postfix) node = node.type
      const bang = node.type.end <= node.end - 1 ? text.lastIndexOf("!", node.end - 1) : -1
      let outer: ts.Node = node.type
      for (let n: ts.Node = node; n.parent && (t.isUnionTypeNode(n.parent) || t.isIntersectionTypeNode(n.parent) || t.isTypeOperatorNode(n.parent) ||
        t.isJSDocNonNullableType(n.parent)) && n.parent.pos <= node.pos; n = n.parent) {
        if (!t.isJSDocNonNullableType(n.parent)) { if (n.parent.end === node.end || n.parent.end > node.end && t.isTypeOperatorNode(n.parent)) outer = n.parent; else break }
      }
      const resultStart = skipTrivia(text, (outer === node.type ? node.type : outer).pos)
      const before = tokens[(tokenAt.get(resultStart) ?? 0) - 1]
      const assertion = !!before && (before.kind === K.AsKeyword || before.kind === K.SatisfiesKeyword)
      const region = bang >= 0 ? slotsAfter(t, text, scanner, tokens, tokenAt, bang, callableAt(t, tokens, tokenAt, resultStart), assertion) : undefined
      if (region) found.push({ ...region, start: resultStart, result: [resultStart, outer === node.type ? node.type.end : bang] })
      return
    }
    t.forEachChild(start, visit)
  }
  visit(file)
  // Bangs the parse could not reach (an arrow's head TypeScript gave up on): a ! after a type's end and before a
  // slot on its line is never TypeScript, so it is an Effect type's; its result runs back to the annotation.
  const covered = (pos: number): boolean => found.some(r => r.start <= pos && pos < r.end)
  for (let i = 1; i + 1 < tokens.length; i++) {
    const token = tokens[i], prev = tokens[i - 1], next = tokens[i + 1]
    if (token.kind !== K.ExclamationToken || token.start >= text.length || text[token.start] !== "!" || covered(token.start)) continue
    if (prev.end !== token.start || next.lineBreak) continue
    const prevEndsType = prev.kind === K.Identifier || prev.kind === K.CloseParenToken || prev.kind === K.CloseBracketToken ||
      prev.kind === K.GreaterThanToken || prev.kind === K.StringLiteral || prev.kind >= K.FirstKeyword && prev.kind <= K.LastKeyword
    const nextStartsSlot = next.kind === K.ExclamationToken || next.kind === K.ExclamationEqualsToken || next.kind === K.ExclamationEqualsEqualsToken ||
      next.kind === K.Identifier || next.kind === K.OpenBraceToken || next.kind === K.StringLiteral || TYPE_KEYWORDS.has(next.text)
    if (!prevEndsType || !nextStartsSlot) continue
    const start = resultStart(t, tokens, i)
    if (start < 0) continue
    const region = slotsAfter(t, text, scanner, tokens, tokenAt, token.start, callableAt(t, tokens, tokenAt, start))
    if (region) found.push({ ...region, start, result: [start, token.start] })
  }
  return found
}

/** The start of the union-level type that ends before the ! at token index bang, scanning back to its context. */
function resultStart(t: typeof ts, tokens: readonly SourceToken[], bang: number): number {
  const K = t.SyntaxKind
  let i = bang - 1
  let start = -1
  for (; i >= 0; i--) {
    const token = tokens[i]
    if (token.kind === K.CloseParenToken || token.kind === K.CloseBracketToken || token.kind === K.CloseBraceToken) {
      if (token.match < 0 || token.match > i) return -1
      i = token.match
      start = tokens[i].start
      continue
    }
    if (token.kind === K.GreaterThanToken) {
      let depth = 0, j = i
      for (; j >= 0; j--) {
        if (tokens[j].kind === K.GreaterThanToken) depth++
        else if (tokens[j].kind === K.LessThanToken && --depth === 0) break
      }
      if (j < 0) return -1
      i = j
      continue
    }
    if (token.kind === K.ColonToken || token.kind === K.EqualsToken || token.kind === K.EqualsGreaterThanToken || token.kind === K.CommaToken ||
      token.kind === K.OpenParenToken || token.kind === K.OpenBracketToken || token.kind === K.OpenBraceToken || token.kind === K.LessThanToken ||
      token.kind === K.SemicolonToken || token.kind === K.AsKeyword || token.kind === K.SatisfiesKeyword || token.kind === K.QuestionToken ||
      token.kind === K.ExtendsKeyword || token.kind === K.ReturnKeyword) break
    if (token.kind === K.Identifier || token.kind === K.DotToken || token.kind === K.BarToken || token.kind === K.AmpersandToken ||
      token.kind === K.StringLiteral || token.kind === K.NumericLiteral || token.kind >= K.FirstKeyword && token.kind <= K.LastKeyword) {
      start = token.start
      continue
    }
    return -1
  }
  if (i < 0 || tokens[i].kind !== K.ColonToken && tokens[i].kind !== K.LessThanToken && tokens[i].kind !== K.CommaToken &&
    tokens[i].kind !== K.EqualsToken && tokens[i].kind !== K.EqualsGreaterThanToken && tokens[i].kind !== K.AsKeyword && tokens[i].kind !== K.SatisfiesKeyword) return -1
  // A leading | or & belongs to the union.
  return start
}

/** Whether the < at index i starts a generic function type: `<T, U>(…) =>`. */
function genericFunctionType(t: typeof ts, tokens: readonly SourceToken[], i: number): boolean {
  const K = t.SyntaxKind
  let depth = 0, j = i
  for (; j < tokens.length; j++) {
    if (tokens[j].kind === K.LessThanToken) depth++
    else if (tokens[j].kind === K.GreaterThanToken && --depth === 0) break
    else if (tokens[j].kind !== K.Identifier && tokens[j].kind !== K.CommaToken && tokens[j].kind !== K.ExtendsKeyword && tokens[j].kind !== K.EqualsToken &&
      !TYPE_KEYWORDS.has(tokens[j].text)) return false
  }
  const open = tokens[j + 1]
  return !!open && open.kind === K.OpenParenToken && open.match > j + 1 && tokens[open.match + 1]?.kind === K.EqualsGreaterThanToken
}

function slotsAfter(t: typeof ts, text: string, scanner: TypeScanner, tokens: readonly SourceToken[], tokenAt: ReadonlyMap<number, number>, bang: number, callable: boolean,
  assertion = false): Omit<Region, "start" | "result"> | undefined {
  const K = t.SyntaxKind
  let i = tokenAt.get(bang)
  if (i === undefined) return undefined
  const isBang = (j: number): boolean => tokens[j]?.kind === K.ExclamationToken
  const isRescanBang = (j: number): boolean => {
    const k = tokens[j]?.kind
    return k === K.ExclamationToken || k === K.ExclamationEqualsToken || k === K.ExclamationEqualsEqualsToken
  }
  // Dangling: no slot on the line and no second ! (including != / !== rescanned as ! + = / ==).
  const next = tokens[i + 1]
  if (!next || next.lineBreak || !isRescanBang(i + 1) && !scanner.startsType(i + 1)) return undefined
  const slots: Region["slots"] = []
  const slot = (bangIndex: number, allowObject: boolean): number => {
    const after = tokens[bangIndex + 1]
    if (!after || isRescanBang(bangIndex + 1) || after.kind === K.OpenBraceToken && !allowObject || after.lineBreak || !scanner.startsType(bangIndex + 1) ||
      after.kind === K.AsteriskToken || after.kind === K.QuestionToken) {
      slots.push({ bang: tokens[bangIndex].start })
      return bangIndex + 1
    }
    const end = scanner.type(bangIndex + 1)
    slots.push({ bang: tokens[bangIndex].start, range: [after.start, tokens[end - 1].end] })
    return end
  }
  const errorsEnd = slot(i, true)
  const omittedError = !slots[0].range
  i = errorsEnd
  if (!(omittedError ? isRescanBang(i) : isBang(i)) || tokens[i].lineBreak) {
    slots.push({ bang: -1 })
  } else if (omittedError && !isBang(i)) {
    // ReScanExclamationToken: `!=` or `!==` splits into `!` (the second bang) followed by `=` or `==`.
    slots.push({ bang: tokens[i].start })
  } else {
    let allowObject = !omittedError
    if (allowObject && callable && tokens[i + 1]?.kind === K.OpenBraceToken) {
      const close = tokens[i + 1].match
      const after = tokens[close + 1]
      allowObject = close > i + 1 && (isValidNonEmptyTypeLiteral(t, text, tokens[i + 1].start, tokens[close].end) ||
        !!after && (after.kind === K.OpenBraceToken || after.kind === K.EqualsGreaterThanToken))
    }
    const r = tokens[i + 1]
    if (omittedError && r?.kind === K.LessThanToken && !r.lineBreak && !genericFunctionType(t, tokens, i + 1)) {
      // A relational < continues the enclosing expression (nextVibeLangRequirementIsComparison, detail 211).
      slots.push({ bang: tokens[i].start })
    } else {
      const bangIndex = i
      i = slot(i, allowObject)
      // An assertion's omitted E before the keyword as or satisfies: R is that keyword only when the expression
      // still completes with it (optionalVibeLangRequirementKeyword); a name after it means the keyword continues.
      const range = slots[1].range, after = tokens[i]
      if (assertion && omittedError && range && i === bangIndex + 2 && (tokens[bangIndex + 1].text === "as" || tokens[bangIndex + 1].text === "satisfies") &&
        after && !after.lineBreak && (after.kind === K.Identifier || TYPE_KEYWORDS.has(after.text)) && !["as", "satisfies", "in", "instanceof"].includes(after.text)) {
        slots[1] = { bang: tokens[bangIndex].start }
      }
    }
  }
  const last = slots[1].range ?? slots[0].range
  const end = slots[1].bang >= 0 && !slots[1].range ? slots[1].bang + 1 : last ? last[1] : slots[0].bang + 1
  return { end, slots }
}

/** Writes `_._` (a non-parameter TypeReferenceNode) and spaces (line breaks kept) over [start, end). */
const placeholder = (text: string, start: number, end: number): string => {
  const mark = end - start >= 3 && !/[\r\n]/.test(text.slice(start, start + 3)) ? "_._" : "_"
  return text.slice(0, start) + mark + text.slice(start + mark.length, end).replace(/[^\r\n]/g, " ") + text.slice(end)
}

/** Whether node is a TypeReferenceNode standing for a BangType placeholder (`_._` or `_`). */
export function isBangPlaceholder(t: typeof ts, node: ts.Node | undefined): node is ts.TypeReferenceNode {
  if (!node || !t.isTypeReferenceNode(node)) return false
  const name = node.typeName
  return t.isQualifiedName(name) && t.isIdentifier(name.left) && name.left.text === "_" && name.right.text === "_" ||
    t.isIdentifier(name) && name.text === "_"
}

export interface BangReading {
  /** The parse text with every outermost Effect type written over by a placeholder. */
  readonly text: string
  /** Effect types by start, at every depth. */
  readonly types: Map<number, BangType>
}

/** Finds the Effect types of text, parses their parts, and returns the text with placeholders. */
export function readBangTypes(t: typeof ts, text: string, tokens: readonly SourceToken[], jsx: boolean, dos: readonly DoRegion[]): BangReading {
  const types = new Map<number, BangType>()
  const out = place(t, text, tokens, jsx, types, 0, dos)
  return { text: out, types }
}

function place(t: typeof ts, text: string, tokens: readonly SourceToken[], jsx: boolean, types: Map<number, BangType>, depth: number,
  dos: readonly DoRegion[] = []): string {
  if (depth > 8 || !text.includes("!")) return text
  const file = dos.length ? parseVibe(t, text, dos, jsx) : parseFile(t, text, jsx)
  const found = regions(t, text, file, tokens).sort((a, b) => a.start - b.start)
  let out = text
  let reach = -1
  for (const region of found) {
    if (region.start < reach) continue
    reach = region.end
    const part = (range: [number, number]): ts.TypeNode => parseTypeAt(t, text, range, tokens, jsx, types, depth)
    const result = part(region.result)
    const slots = region.slots.map(s => ({ bang: s.bang, ...s.range ? { node: part(s.range) } : {} })) as unknown as [BangSlot, BangSlot]
    types.set(region.start, { start: region.start, end: region.end, result, slots })
    out = placeholder(out, region.start, region.end)
  }
  return out
}

/** Parses the type at range on its own, at its own offsets (nested Effect types read as placeholders). */
function parseTypeAt(t: typeof ts, text: string, [start, end]: [number, number], tokens: readonly SourceToken[], jsx: boolean,
  types: Map<number, BangType>, depth: number): ts.TypeNode {
  const prefix = "type _ ="
  const pad = Math.max(0, start - prefix.length)
  const frame = " ".repeat(pad) + prefix.slice(prefix.length - (start - pad)) + text.slice(start, end) + ";"
  const inner = place(t, frame, tokens, jsx, types, depth + 1)
  const file = parseFile(t, inner, jsx)
  const alias = file.statements.find(s => t.isTypeAliasDeclaration(s)) as ts.TypeAliasDeclaration | undefined
  return alias!.type
}

export { isTypeNode }

/** Whether `{ ... }` parses cleanly as a non-empty TypeLiteralNode (vibelang.go parseVibeLangEffectType). */
function isValidNonEmptyTypeLiteral(t: typeof ts, text: string, start: number, end: number): boolean {
  const file = parseFile(t, "type _ = " + text.slice(start, end) + ";", false)
  const diags = (file as unknown as { parseDiagnostics?: readonly unknown[] }).parseDiagnostics
  if (diags?.length) return false
  const alias = file.statements[0]
  return !!alias && t.isTypeAliasDeclaration(alias) && t.isTypeLiteralNode(alias.type) && alias.type.members.length > 0
}

/** Whether the type starting at start is a callable's return annotation: `): T`. */
function callableAt(t: typeof ts, tokens: readonly SourceToken[], tokenAt: ReadonlyMap<number, number>, start: number): boolean {
  const i = tokenAt.get(start)
  return i !== undefined && tokens[i - 1]?.kind === t.SyntaxKind.ColonToken && tokens[i - 2]?.kind === t.SyntaxKind.CloseParenToken
}
