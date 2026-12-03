// Token-level parsing of TC39 pattern matching (chapter 004, VIP-7): `match (subject) { when P: value; default:
// value; }`, `async match`, and `subject is P`. A port of the Go fork's parser (typescript/tsc/internal/parser/
// vibelang_match.go: parseVibeLangMatchWith, parseMatchPattern and the rest) over lang-mapper's scanner tokens.
import type ts from "typescript"
import type { Token } from "vibelang-lang-mapper"

export type Kind = "literal" | "value" | "binding" | "array" | "object" | "extractor" | "variant" | "and" | "or" | "not" |
  "guard" | "relation" | "invalid" | "elision"

/** A source range of tokens [first, last] with its text offsets. */
export interface Span { readonly first: number; readonly last: number; readonly start: number; readonly end: number }

export interface Clause { key: Span; keyKind: "ident" | "string" | "number" | "bigint" | "private" | "computed"; keyText: string; computed: boolean; optional: boolean; pattern?: Pattern; shorthand?: boolean }

export interface Pattern {
  kind: Kind
  anchor: Token
  expr?: Span
  bind?: "let" | "const" | "var"
  name?: Token
  items: Pattern[]
  hasRest?: boolean
  optional?: boolean
  rest?: Pattern
  clauses: Clause[]
  parenthesized?: boolean
  operator?: string
  code?: number
  detail?: string
}

export interface Arm { anchor: Token; pattern?: Pattern; value: Span; end: number }

export interface MatchError { code: number; detail: string; start: number; end: number }

export interface Match {
  /** `async` token index, or -1. */
  readonly async: number
  readonly keyword: number
  readonly subject: Span
  readonly open: number
  readonly close: number
  readonly arms: Arm[]
  readonly errors: MatchError[]
}

let K: typeof ts.SyntaxKind
let regexEnd: (start: number) => number = () => -1
/** Sets the host's SyntaxKind and a rescan of `/` at an offset as a regular expression (its end, or -1). */
export const useKinds = (kinds: typeof ts.SyntaxKind, regex: (start: number) => number = () => -1): void => { K = kinds; regexEnd = regex }

const isWordKind = (t: Token | undefined): boolean => !!t && (t.kind === K.Identifier || t.kind >= K.FirstKeyword && t.kind <= K.LastKeyword)
const isReserved = (t: Token): boolean => t.kind >= K.FirstReservedWord && t.kind <= K.LastReservedWord
/** An identifier or contextual keyword, as TypeScript's isIdentifier. */
export const isIdent = (t: Token | undefined): boolean => !!t && isWordKind(t) && !isReserved(t) && !(t.kind >= K.FirstFutureReservedWord && t.kind <= K.LastFutureReservedWord)
/** A word spelled literally or with escapes (the scanner's cooked value): `wh\u0065n` is `when`. */
export const cooked = (text: string): string => text.includes("\\") ? text.replace(/\\u\{([0-9a-fA-F]+)\}|\\u([0-9a-fA-F]{4})/g, (_, a: string, b: string) => String.fromCodePoint(parseInt(a ?? b, 16))) : text
export const isWord = (t: Token | undefined, word: string): boolean => !!t && t.kind === K.Identifier && cooked(t.text) === word

const span = (tokens: readonly Token[], first: number, last: number): Span => ({ first, last, start: tokens[first].start, end: tokens[last].end })

const ENDS_EXPRESSION = (t: Token): boolean => isWordKind(t) && t.kind !== K.ReturnKeyword && t.kind !== K.TypeOfKeyword ||
  [K.NumericLiteral, K.BigIntLiteral, K.StringLiteral, K.NoSubstitutionTemplateLiteral, K.TemplateTail,
    K.RegularExpressionLiteral, K.CloseParenToken, K.CloseBracketToken, K.CloseBraceToken, K.PlusPlusToken, K.MinusMinusToken].includes(t.kind)

export class Parser {
  i: number
  readonly tokens: readonly Token[]
  readonly limit: number
  constructor(tokens: readonly Token[], start: number, limit: number) { this.tokens = tokens; this.i = start; this.limit = limit }
  get tok(): Token | undefined { return this.i < this.limit ? this.tokens[this.i] : undefined }
  at(kind: ts.SyntaxKind): boolean { return this.tok?.kind === kind }
  eat(kind: ts.SyntaxKind): boolean { if (this.at(kind)) { this.i++; return true } return false }
  /** Skips a bracketed group starting at the current token. */
  skipGroup(): void { const t = this.tok; this.i = t && t.match > this.i ? t.match + 1 : this.i + 1 }

  // ---------------------------------------------------------------- patterns

  pattern(): Pattern {
    const first = this.unary()
    const word = this.combinator()
    if (!word) return first
    const result: Pattern = { kind: word, anchor: first.anchor, items: [first], clauses: [] }
    let mixed = first.kind === "not" && !first.parenthesized
    for (let w = this.combinator(); w; w = this.combinator()) {
      if (w !== word) mixed = true
      this.i++
      const item = this.unary()
      if (item.kind === "not" && !item.parenthesized) mixed = true
      result.items.push(item)
    }
    if (mixed) result.code = 4705
    return result
  }

  combinator(): "and" | "or" | undefined {
    return isWord(this.tok, "and") ? "and" : isWord(this.tok, "or") ? "or" : undefined
  }

  unary(): Pattern {
    if (isWord(this.tok, "not") && this.startsPattern(this.i + 1)) {
      const anchor = this.tokens[this.i++]
      const operand = this.unary()
      const result: Pattern = { kind: "not", anchor, items: [operand], clauses: [] }
      if (operand.kind === "not" && !operand.parenthesized) result.code = 4705
      return result
    }
    return this.primary()
  }

  startsPattern(j: number): boolean {
    const t = j < this.limit ? this.tokens[j] : undefined
    if (!t || t.lineBreak) return false
    if ([K.Identifier, K.ThisKeyword, K.SuperKeyword, K.LetKeyword, K.ConstKeyword, K.VarKeyword, K.OpenBracketToken,
      K.OpenBraceToken, K.OpenParenToken, K.IfKeyword, K.StringLiteral, K.NumericLiteral, K.BigIntLiteral,
      K.NoSubstitutionTemplateLiteral, K.TemplateHead, K.TrueKeyword, K.FalseKeyword, K.NullKeyword, K.MinusToken,
      K.PlusToken, K.SlashToken, K.SlashEqualsToken, K.RegularExpressionLiteral, K.LessThanToken, K.GreaterThanToken,
      K.LessThanEqualsToken, K.GreaterThanEqualsToken, K.EqualsEqualsToken, K.ExclamationEqualsToken,
      K.EqualsEqualsEqualsToken, K.ExclamationEqualsEqualsToken, K.InstanceOfKeyword, K.InKeyword,
      K.GreaterThanGreaterThanToken, K.GreaterThanGreaterThanGreaterThanToken, K.GreaterThanGreaterThanEqualsToken,
      K.GreaterThanGreaterThanGreaterThanEqualsToken].includes(t.kind)) return true
    if (t.kind === K.ImportKeyword || t.kind === K.NewKeyword) return this.tokens[j + 1]?.kind === K.DotToken
    return isIdent(t)
  }

  invalid(anchor: Token, detail: string, code = 707): Pattern { return { kind: "invalid", anchor, code, detail, items: [], clauses: [] } }

  primary(): Pattern {
    const anchor = this.tok
    if (!anchor) return this.invalid(this.tokens[this.limit - 1], "A pattern goes here: a literal, a binding, a name, or an array or object pattern.")
    const base = { anchor, items: [] as Pattern[], clauses: [] as Clause[] }
    const k = anchor.kind
    if (k === K.OpenParenToken) {
      this.i++
      const inner = this.pattern()
      this.eat(K.CloseParenToken)
      inner.parenthesized = true
      return inner
    }
    if (k === K.LetKeyword || k === K.ConstKeyword || k === K.VarKeyword) {
      this.i++
      const name = this.tok
      if (name && isIdent(name)) this.i++
      return { ...base, kind: "binding", bind: anchor.text as "let" | "const" | "var", name }
    }
    if (k === K.OpenBracketToken) { const r: Pattern = { ...base, kind: "array" }; this.list(r, K.CloseBracketToken); return r }
    if (k === K.OpenBraceToken) return this.object(anchor)
    if (k === K.IfKeyword) {
      this.i++
      const open = this.i
      if (this.at(K.OpenParenToken) && this.tok!.match > open) {
        this.i = this.tok!.match + 1
        return { ...base, kind: "guard", expr: span(this.tokens, open + 1, this.i - 2) }
      }
      return this.invalid(anchor, "A pattern goes here: a literal, a binding, a name, or an array or object pattern.")
    }
    if (k === K.TemplateHead) {
      this.i = anchor.match >= 0 ? anchor.match + 1 : this.i + 1
      return this.invalid(anchor, "A template pattern cannot interpolate. Bind the value and compare it in a guard: when let v and if (v === `…`): ….")
    }
    if ([K.NoSubstitutionTemplateLiteral, K.StringLiteral, K.NumericLiteral, K.BigIntLiteral, K.TrueKeyword, K.FalseKeyword, K.NullKeyword].includes(k)) {
      this.i++
      return { ...base, kind: "literal", expr: span(this.tokens, this.i - 1, this.i - 1) }
    }
    if (k === K.MinusToken || k === K.PlusToken) {
      const start = this.i++
      if (this.at(K.NumericLiteral) || this.at(K.BigIntLiteral)) {
        this.i++
        return { ...base, kind: "literal", expr: span(this.tokens, start, this.i - 1) }
      }
      this.valueExpression()
      return { ...base, kind: "value", expr: span(this.tokens, start, this.i - 1) }
    }
    if (k === K.RegularExpressionLiteral || (k === K.SlashToken || k === K.SlashEqualsToken) && regexEnd(anchor.start) > 0) {
      // After `when` the shared scanner read `/` as division; the pattern rescans it as a regular expression.
      const first = this.i, end = k === K.RegularExpressionLiteral ? anchor.end : regexEnd(anchor.start)
      while (this.i < this.limit && this.tokens[this.i].start < end) this.i++
      const expr: Span = { first, last: this.i - 1, start: anchor.start, end }
      if (this.at(K.OpenParenToken) && !this.tok!.lineBreak) { const r: Pattern = { ...base, kind: "extractor", expr }; this.list(r, K.CloseParenToken); return r }
      return { ...base, kind: "value", expr }
    }
    if (k === K.GreaterThanToken) {
      // The scanner reads `>` alone; the parser rescans `>=`, `>>`, `>>>`, `>>=` and `>>>=`.
      let op = ">", j = this.i + 1
      while (j < this.limit && this.tokens[j].start === this.tokens[j - 1].end && [">>>=", ">>=", ">>>", ">>", ">="].some(o => o.startsWith(op + this.tokens[j].text))) op += this.tokens[j++].text
      if (op !== ">") {
        this.i = j
        const start = this.i
        if (op === ">=") this.relationOperand(K.GreaterThanEqualsToken)
        const expr = this.i > start ? span(this.tokens, start, this.i - 1) : undefined
        if (op !== ">=") {
          this.relationOperand(K.GreaterThanToken)
          if (this.at(K.OpenParenToken) && !this.tok!.lineBreak) this.skipGroup()
          return this.invalid(anchor, `${op} starts no pattern. A relational pattern compares with <, <=, > or >=. Compute anything else in a guard: when let v and if (…): ….`)
        }
        if (this.at(K.OpenParenToken) && !this.tok!.lineBreak) {
          this.skipGroup()
          return this.invalid(anchor, "A relational pattern compares with a literal or a property, not a call. Bind the value and compare it in a guard: when let v and if (v <= limit()): ….")
        }
        return { ...base, kind: "relation", operator: op, expr }
      }
    }
    const relational = [K.LessThanToken, K.GreaterThanToken, K.LessThanEqualsToken, K.GreaterThanEqualsToken, K.EqualsEqualsToken,
      K.ExclamationEqualsToken, K.EqualsEqualsEqualsToken, K.ExclamationEqualsEqualsToken, K.InstanceOfKeyword, K.InKeyword]
    const shifts = [K.GreaterThanGreaterThanToken, K.GreaterThanGreaterThanGreaterThanToken, K.GreaterThanGreaterThanEqualsToken, K.GreaterThanGreaterThanGreaterThanEqualsToken]
    if (relational.includes(k) || shifts.includes(k)) {
      this.i++
      const start = this.i
      this.relationOperand(k)
      const expr = this.i > start ? span(this.tokens, start, this.i - 1) : undefined
      if (shifts.includes(k)) {
        if (this.at(K.OpenParenToken) && !this.tok!.lineBreak) this.skipGroup()
        return this.invalid(anchor, `${anchor.text} starts no pattern. A relational pattern compares with <, <=, > or >=. Compute anything else in a guard: when let v and if (…): ….`)
      }
      if (this.at(K.OpenParenToken) && !this.tok!.lineBreak) {
        this.skipGroup()
        return this.invalid(anchor, "A relational pattern compares with a literal or a property, not a call. Bind the value and compare it in a guard: when let v and if (v <= limit()): ….")
      }
      return { ...base, kind: "relation", operator: anchor.text, expr }
    }
    if (k === K.ThisKeyword || k === K.SuperKeyword || isIdent(anchor) || (k === K.ImportKeyword || k === K.NewKeyword) && this.tokens[this.i + 1]?.kind === K.DotToken) {
      const start = this.i
      this.valueExpression()
      const expr = span(this.tokens, start, this.i - 1)
      if (this.at(K.OpenParenToken) && !this.tok!.lineBreak) { const r: Pattern = { ...base, kind: "extractor", expr }; this.list(r, K.CloseParenToken); return r }
      if (this.at(K.OpenBraceToken) && !this.tok!.lineBreak) {
        const r = this.object(this.tok!)
        return { ...r, kind: "variant", anchor, expr }
      }
      return { ...base, kind: "value", expr }
    }
    return this.invalid(anchor, "A pattern goes here: a literal, a binding, a name, or an array or object pattern.")
  }

  relationOperand(operator: ts.SyntaxKind): void {
    if (operator !== K.InstanceOfKeyword && operator !== K.InKeyword) {
      if ([K.NoSubstitutionTemplateLiteral, K.StringLiteral, K.NumericLiteral, K.BigIntLiteral, K.TrueKeyword, K.FalseKeyword, K.NullKeyword].includes(this.tok?.kind ?? K.Unknown)) { this.i++; return }
      if (this.at(K.MinusToken) || this.at(K.PlusToken)) {
        this.i++
        if (this.at(K.NumericLiteral) || this.at(K.BigIntLiteral)) { this.i++; return }
      }
    }
    this.valueExpression()
  }

  /** A name, this, super or a meta property, then `.name` and `[expression]` accesses. */
  valueExpression(): void {
    if ((this.at(K.ImportKeyword) || this.at(K.NewKeyword)) && this.tokens[this.i + 1]?.kind === K.DotToken) this.i += 3
    else if (this.tok && (isWordKind(this.tok) || this.at(K.PrivateIdentifier))) this.i++
    for (;;) {
      if (this.at(K.DotToken) && this.i + 1 < this.limit) this.i += 2
      else if (this.at(K.OpenBracketToken)) this.skipGroup()
      else return
    }
  }

  list(result: Pattern, close: ts.SyntaxKind): void {
    this.i++
    let sawOptional = false
    let afterOptional: Pattern | undefined
    while (this.tok && !this.at(close)) {
      if (this.at(K.CommaToken)) {
        if (sawOptional && !afterOptional) afterOptional = this.invalid(this.tok, "A list pattern cannot skip a position after an optional element. Write an optional element there, such as let _?.")
        result.items.push({ kind: "elision", anchor: this.tok, items: [], clauses: [] })
        this.i++
        continue
      }
      if (this.at(K.DotDotDotToken)) {
        this.i++
        result.hasRest = true
        if (!this.at(close) && !this.at(K.CommaToken)) {
          result.rest = this.pattern()
          const bad = invalidRest(this, result.rest)
          if (bad) result.items.push(bad)
        }
        if (!this.at(close) && this.tok) {
          const misplaced = this.tok
          while (this.tok && !this.at(close)) {
            if (!this.eat(K.CommaToken)) {
              const start = this.i
              this.pattern()
              if (this.i === start) this.i++
            }
          }
          result.items.push(this.invalid(misplaced, "A rest pattern comes last, with nothing after it."))
        }
        break
      }
      const item = this.pattern()
      if (this.eat(K.QuestionToken)) { item.optional = true; sawOptional = true }
      else if (sawOptional && !afterOptional) afterOptional = this.invalid(item.anchor, "A required element cannot follow an optional one in a list pattern. Make it optional too, P?, or move it before the optional elements.")
      result.items.push(item)
      if (!this.eat(K.CommaToken)) break
    }
    this.eat(close)
    if (afterOptional) result.items.push(afterOptional)
  }

  object(anchor: Token): Pattern {
    const result: Pattern = { kind: "object", anchor, items: [], clauses: [] }
    this.i++
    while (this.tok && !this.at(K.CloseBraceToken)) {
      const t = this.tok
      if (t.kind === K.DotDotDotToken) {
        this.i++
        result.hasRest = true
        result.rest = this.pattern()
        const bad = invalidRest(this, result.rest)
        if (bad) result.items.push(bad)
        if (!this.at(K.CloseBraceToken) && this.tok) result.items.push(this.invalid(this.tok, "A rest pattern comes last, with nothing after it."))
      } else if ((t.kind === K.LetKeyword || t.kind === K.ConstKeyword || t.kind === K.VarKeyword) &&
        ![K.ColonToken, K.QuestionToken, K.CommaToken, K.CloseBraceToken].includes(this.tokens[this.i + 1]?.kind)) {
        const binding = this.primary()
        const name = binding.name!
        const clause: Clause = { key: span(this.tokens, this.i - 1, this.i - 1), keyKind: "ident", keyText: name?.text ?? "", computed: false, optional: false, pattern: binding, shorthand: true }
        clause.optional = this.eat(K.QuestionToken)
        if (this.eat(K.ColonToken)) clause.pattern = { kind: "and", anchor: binding.anchor, items: [binding, this.pattern()], clauses: [] }
        result.clauses.push(clause)
      } else if (t.kind === K.OpenBracketToken) {
        const open = this.i
        this.skipGroup()
        const key = span(this.tokens, open + 1, this.i - 2)
        const optional = this.eat(K.QuestionToken)
        const pattern = this.eat(K.ColonToken) ? this.pattern() : undefined
        const single = key.first === key.last ? this.tokens[key.first] : undefined
        const literal = single && (single.kind === K.StringLiteral || single.kind === K.NumericLiteral)
        result.clauses.push({ key, keyKind: literal ? single.kind === K.StringLiteral ? "string" : "number" : "computed",
          keyText: literal ? literalText(single) : "", computed: !literal, optional, pattern })
      } else {
        this.i++
        const key = span(this.tokens, this.i - 1, this.i - 1)
        let keyKind: Clause["keyKind"] = t.kind === K.StringLiteral ? "string" : t.kind === K.NumericLiteral ? "number" : t.kind === K.BigIntLiteral ? "bigint" : t.kind === K.PrivateIdentifier ? "private" : "ident"
        let keyText = t.kind === K.StringLiteral ? literalText(t) : t.kind === K.Identifier ? cooked(t.text) : t.text
        if (keyKind === "private") {
          result.items.push(this.invalid(t, `A pattern key cannot be a private name. Test it in a guard: when let v and if (${t.text} in v).`))
          keyKind = "string"
        } else if (keyKind === "bigint") {
          result.items.push(this.invalid(t, `A pattern key cannot be a bigint literal. Write the computed key [${t.text}]:.`))
          keyKind = "string"
          keyText = t.text
        } else if ((keyKind === "ident" || keyKind === "string") && keyText === "__proto__") {
          result.items.push(this.invalid(t, "A pattern cannot name __proto__ as a key. Write the computed key [\"__proto__\"]:."))
        }
        const clause: Clause = { key, keyKind, keyText, computed: false, optional: this.eat(K.QuestionToken) }
        if (this.eat(K.ColonToken)) clause.pattern = this.pattern()
        result.clauses.push(clause)
      }
      if (!this.eat(K.CommaToken)) break
    }
    this.eat(K.CloseBraceToken)
    return result
  }
}

/** The value of a string literal token (quotes and escapes resolved). */
export function literalText(t: Token): string {
  if (t.kind !== K.StringLiteral) return t.text
  const body = t.text.slice(1, -1)
  if (!body.includes("\\")) return body
  try { return JSON.parse(`"${body.replace(/\\'/g, "'").replace(/"/g, "\\\"").replace(/\\\\"/g, "\\\"")}"`) as string } catch { return body }
}

function invalidRest(p: Parser, rest: Pattern | undefined): Pattern | undefined {
  if (!rest || rest.kind !== "value" || rest.parenthesized || !rest.expr) return undefined
  const first = p.tokens[rest.expr.first]
  if (first.kind === K.RegularExpressionLiteral || first.kind === K.MinusToken || first.kind === K.PlusToken) return undefined
  return p.invalid(rest.anchor, "A rest pattern cannot be a bare name, which would be called as a matcher and bind nothing. Bind the rest with ...let name, or parenthesize a matcher: ...(matcher).")
}

// ---------------------------------------------------------------- match expressions

/** The end (exclusive token index) of an arm value: an expression, the comma operator included. */
function armValueEnd(tokens: readonly Token[], start: number, close: number): number {
  let j = start, conditional = 0
  for (; j < close; j++) {
    const t = tokens[j]
    if (t.kind === K.SemicolonToken) return j
    if (t.kind === K.QuestionToken) conditional++
    else if (t.kind === K.ColonToken && conditional-- === 0) return j
    if (t.kind === K.CommaToken && startsArm(tokens, j + 1, close)) return j
    if (j > start && (t.kind === K.DefaultKeyword || isWord(t, "when") && ENDS_EXPRESSION(tokens[j - 1]) && tokens[j + 1]?.kind !== K.OpenParenToken)) return j
    if ((t.kind === K.OpenParenToken || t.kind === K.OpenBracketToken || t.kind === K.OpenBraceToken || t.kind === K.TemplateHead) && t.match > j) j = t.match
  }
  return j
}

function startsArm(tokens: readonly Token[], j: number, close: number): boolean {
  const t = tokens[j]
  if (j >= close) return true
  if (t.kind === K.DefaultKeyword) return tokens[j + 1]?.kind === K.ColonToken
  if (!isWord(t, "when")) return false
  const p = new Parser(tokens, j + 1, close)
  p.pattern()
  return p.at(K.ColonToken)
}

/** Parses `match (subject) { arms }` whose `match` is tokens[k] (and `async` before it when async). */
export function parseMatch(tokens: readonly Token[], k: number): Match | undefined {
  const open = k + 1
  if (tokens[open]?.kind !== K.OpenParenToken || tokens[open].lineBreak || tokens[open].match < 0) return undefined
  const closeParen = tokens[open].match
  const brace = closeParen + 1
  if (tokens[brace]?.kind !== K.OpenBraceToken || tokens[brace].lineBreak || closeParen === open + 1) return undefined
  const first = tokens[brace + 1]
  if (!first || !(isWord(first, "when") || first.kind === K.DefaultKeyword || first.kind === K.CloseBraceToken)) return undefined
  if (tokens[brace].match < 0) return undefined // an unclosed match: the Go parser's recovery is not ported
  const close = tokens[brace].match
  const asyncIndex = k > 0 && tokens[k - 1].kind === K.AsyncKeyword && !tokens[k].lineBreak ? k - 1 : -1
  const arms: Arm[] = [], errors: MatchError[] = []
  let sawDefault = false
  const armError = (t: Token, detail: string): void => { errors.push({ code: 707, detail, start: t.start, end: t.end }) }
  let j = brace + 1
  while (j < close) {
    const anchor = tokens[j]
    let pattern: Pattern | undefined
    if (anchor.kind === K.DefaultKeyword) {
      if (sawDefault) armError(anchor, "A match has one default arm. Remove this one.")
      sawDefault = true
      j++
    } else if (isWord(anchor, "when")) {
      if (sawDefault) armError(anchor, "The default arm comes last. Move this arm before it.")
      const p = new Parser(tokens, j + 1, close)
      pattern = p.pattern()
      j = p.i
    } else {
      armError(anchor, "An arm starts with when or default.")
      let depth = 0
      for (let first = true; j < close; first = false) {
        const t = tokens[j]
        if (!first && (t.kind === K.DefaultKeyword || isWord(t, "when"))) break
        if (t.kind === K.SemicolonToken) { j++; break }
        if ((t.kind === K.OpenParenToken || t.kind === K.OpenBracketToken || t.kind === K.OpenBraceToken) && t.match > j) j = t.match
        j++
      }
      void depth
      continue
    }
    if (tokens[j]?.kind === K.ColonToken && j < close) j++
    else if (j < close) armError(tokens[j], "Write : after the pattern, when P: value;.")
    const valueEnd = armValueEnd(tokens, j, close)
    const value = span(tokens, j, Math.max(j, valueEnd - 1))
    const end = valueEnd > j ? tokens[valueEnd - 1].end : tokens[j].start
    j = valueEnd
    if (tokens[j]?.kind === K.SemicolonToken && j < close) j++
    else if (tokens[j]?.kind === K.CommaToken && j < close) { errors.push({ code: 701, detail: "", start: tokens[j].start, end: tokens[j].end }); j++ }
    else errors.push({ code: 701, detail: "", start: end, end })
    arms.push({ anchor, pattern, value, end })
  }
  if (!arms.length) errors.push({ code: 707, detail: "A match has at least one arm. Add a when or default arm.", start: tokens[k].start, end: tokens[k].end })
  return { async: asyncIndex, keyword: k, subject: span(tokens, open + 1, closeParen - 1), open: brace, close, arms, errors }
}
