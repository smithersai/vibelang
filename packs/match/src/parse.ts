// Token-level parsing of TC39 pattern matching (chapter 004, VIP-7): `match (subject) { when P: value; }`,
// `async match` and the patterns of `subject is P`. A port of the Go fork's parser (internal/parser/
// vibelang_match.go: parseVibeLangMatchWith, parseMatchPattern, ...) over lang-mapper's scanner tokens.
import type ts from "typescript"
import type { Token } from "vibelang-lang-mapper"

export type Kind = "literal" | "value" | "binding" | "array" | "object" | "extractor" | "variant" | "and" | "or" | "not" | "guard" | "relation" | "invalid" | "elision"
/** Tokens [first, last] and their text offsets. */
export interface Span { first: number; last: number; start: number; end: number }
export interface Clause { keyKind: "ident" | "string" | "number" | "computed"; key: string; span: Span; optional: boolean; pattern?: Pattern }
export interface Pattern {
  kind: Kind; anchor: Token; items: Pattern[]; clauses: Clause[]; expr?: Span; bind?: string; name?: Token
  hasRest?: boolean; optional?: boolean; rest?: Pattern; parenthesized?: boolean; operator?: string; code?: number; detail?: string
}
export interface Arm { pattern?: Pattern; value: Span }
/** `close` is tokens.length for an unclosed match, which the parser recovers by reading its arms to the end of the file. */
export interface Match { async: number; keyword: number; subject: Span; brace: number; close: number; unclosed: boolean; arms: Arm[]; errors: [number, string][] }

let K: typeof ts.SyntaxKind, regexEnd: (start: number) => number
/** Sets the host's SyntaxKind and a rescan of `/` at an offset as a regular expression (its end, or -1). */
export const useKinds = (kinds: typeof ts.SyntaxKind, regex: (start: number) => number = () => -1): void => { K = kinds; regexEnd = regex }
const word = (t?: Token): boolean => !!t && (t.kind === K.Identifier || t.kind >= K.FirstKeyword && t.kind <= K.LastKeyword)
/** An identifier or contextual keyword, as TypeScript's isIdentifier. */
export const isIdent = (t?: Token): boolean => word(t) && !(t!.kind >= K.FirstReservedWord && t!.kind <= K.LastFutureReservedWord)
/** The scanner's cooked spelling of a word: `when` is `when`. */
export const cooked = (s: string): string => s.includes("\\") ? s.replace(/\\u\{(\w+)\}|\\u(\w{4})/g, (_, a: string, b: string) => String.fromCodePoint(parseInt(a ?? b, 16))) : s
export const isWord = (t: Token | undefined, w: string): boolean => t?.kind === K.Identifier && cooked(t.text) === w
export const span = (tokens: readonly Token[], first: number, last: number): Span => ({ first, last, start: tokens[first].start, end: tokens[last].end })
const literal = (t?: Token): boolean => !!t && [K.StringLiteral, K.NumericLiteral, K.BigIntLiteral, K.NoSubstitutionTemplateLiteral, K.TrueKeyword, K.FalseKeyword, K.NullKeyword].includes(t.kind)
const STARTS = new Set(["let", "const", "var", "[", "{", "(", "if", "-", "+", "/", "/=", "<", ">", "<=", ">=", "==", "!=", "===", "!==", "instanceof", "in", "this", "super"])
const GO = "A pattern goes here: a literal, a binding, a name, or an array or object pattern."
const REST_LAST = "A rest pattern comes last, with nothing after it."

export class Parser {
  i: number; tokens: readonly Token[]; limit: number
  constructor(tokens: readonly Token[], start: number, limit: number) { this.tokens = tokens; this.i = start; this.limit = limit }
  get tok(): Token | undefined { return this.i < this.limit ? this.tokens[this.i] : undefined }
  at(text: string): boolean { return this.tok?.text === text && this.tok.kind !== K.StringLiteral }
  eat(text: string): boolean { return this.at(text) && !!++this.i }
  skip(): void { const t = this.tok!; this.i = t.match > this.i ? t.match + 1 : this.i + 1 }
  call(): boolean { return this.at("(") && !this.tok!.lineBreak }
  bad(anchor: Token, detail: string, code = 707): Pattern { return { kind: "invalid", anchor, code, detail, items: [], clauses: [] } }

  pattern(): Pattern {
    const first = this.unary(), w = this.combinator()
    if (!w) return first
    const r: Pattern = { kind: w, anchor: first.anchor, items: [first], clauses: [] }
    let mixed = first.kind === "not" && !first.parenthesized
    for (let c: string | undefined = w; c; c = this.combinator()) {
      if (c !== w) mixed = true
      this.i++
      const item = this.unary()
      if (item.kind === "not" && !item.parenthesized) mixed = true
      r.items.push(item)
    }
    if (mixed) r.code = 4705
    return r
  }
  combinator(): "and" | "or" | undefined { return isWord(this.tok, "and") ? "and" : isWord(this.tok, "or") ? "or" : undefined }
  unary(): Pattern {
    if (!isWord(this.tok, "not") || !this.startsPattern(this.i + 1)) return this.primary()
    const anchor = this.tokens[this.i++], operand = this.unary()
    return { kind: "not", anchor, items: [operand], clauses: [], code: operand.kind === "not" && !operand.parenthesized ? 4705 : undefined }
  }
  startsPattern(j: number): boolean {
    const t = this.tokens[j]
    if (j >= this.limit || t.lineBreak) return false
    if (t.text === "import" || t.text === "new") return this.tokens[j + 1]?.text === "."
    return isIdent(t) || literal(t) || t.kind === K.TemplateHead || t.kind === K.RegularExpressionLiteral || STARTS.has(t.text) && t.kind !== K.StringLiteral
  }

  primary(): Pattern {
    const anchor = this.tok
    if (!anchor) return this.bad(this.tokens[this.limit - 1], GO)
    const t = anchor.text, base = { anchor, items: [] as Pattern[], clauses: [] as Clause[] }
    const make = (kind: Kind, first: number): Pattern => ({ ...base, kind, expr: span(this.tokens, first, this.i - 1) })
    if (t === "(") { this.i++; const inner = this.pattern(); this.eat(")"); inner.parenthesized = true; return inner }
    if (t === "let" || t === "const" || t === "var") {
      const name = this.tokens[++this.i]
      if (isIdent(name) && this.i < this.limit) this.i++
      return { ...base, kind: "binding", bind: t, name: isIdent(name) ? name : undefined }
    }
    if (t === "[") { const r: Pattern = { ...base, kind: "array" }; this.list(r, "]"); return r }
    if (t === "{") return this.object(anchor)
    if (t === "if") {
      const open = ++this.i
      if (!this.at("(") || this.tok!.match < open) return this.bad(anchor, GO)
      this.skip()
      return { ...base, kind: "guard", expr: span(this.tokens, open + 1, this.i - 2) }
    }
    if (anchor.kind === K.TemplateHead) { this.skip(); return this.bad(anchor, "A template pattern cannot interpolate. Bind the value and compare it in a guard: when let v and if (v === `…`): ….") }
    if (literal(anchor)) { this.i++; return make("literal", this.i - 1) }
    if (t === "-" || t === "+") {
      const first = this.i++
      if (this.tok?.kind === K.NumericLiteral || this.tok?.kind === K.BigIntLiteral) { this.i++; return make("literal", first) }
      this.value()
      return make("value", first)
    }
    const end = anchor.kind === K.RegularExpressionLiteral ? anchor.end : t[0] === "/" ? regexEnd(anchor.start) : -1
    if (end > 0) {
      // After `when` the shared scanner read `/` as division; a pattern rescans it as a regular expression.
      const first = this.i
      while (this.i < this.limit && this.tokens[this.i].start < end) this.i++
      const r: Pattern = { ...base, kind: "value", expr: { first, last: this.i - 1, start: anchor.start, end } }
      if (this.call()) { r.kind = "extractor"; this.list(r, ")") }
      return r
    }
    if (/^(<|>|<=|>=|==|!=|===|!==|instanceof|in)$/.test(t)) {
      // The scanner reads `>` alone; the parser rescans `>=`, `>>`, `>>>`, `>>=` and `>>>=`.
      let op = t
      for (this.i++; t === ">" && this.tok?.start === this.tokens[this.i - 1].end && /^>{0,2}=?$/.test(op.slice(1) + this.tok.text);) op += this.tokens[this.i++].text
      const first = this.i
      this.operand(op.startsWith(">>") ? ">" : op)
      if (op.startsWith(">>")) {
        if (this.call()) this.skip()
        return this.bad(anchor, `${op} starts no pattern. A relational pattern compares with <, <=, > or >=. Compute anything else in a guard: when let v and if (…): ….`)
      }
      const expr = this.i > first ? span(this.tokens, first, this.i - 1) : undefined
      if (this.call()) { this.skip(); return this.bad(anchor, "A relational pattern compares with a literal or a property, not a call. Bind the value and compare it in a guard: when let v and if (v <= limit()): ….") }
      return { ...base, kind: "relation", operator: op, expr }
    }
    if (isIdent(anchor) || t === "this" || t === "super" || (t === "import" || t === "new") && this.tokens[this.i + 1]?.text === ".") {
      const first = this.i
      this.value()
      const r = make("value", first)
      if (this.call()) { r.kind = "extractor"; this.list(r, ")") }
      else if (this.at("{") && !this.tok!.lineBreak) return { ...this.object(this.tok!), kind: "variant", anchor, expr: r.expr }
      return r
    }
    return this.bad(anchor, GO)
  }
  operand(op: string): void {
    if (op !== "instanceof" && op !== "in") {
      if (literal(this.tok)) { this.i++; return }
      if ((this.at("-") || this.at("+")) && ++this.i && (this.tok?.kind === K.NumericLiteral || this.tok?.kind === K.BigIntLiteral)) { this.i++; return }
    }
    this.value()
  }
  /** A name, this, super or a meta property, then `.name` and `[expression]` accesses. */
  value(): void {
    if ((this.at("import") || this.at("new")) && this.tokens[this.i + 1]?.text === ".") this.i += 3
    else if (word(this.tok) || this.tok?.kind === K.PrivateIdentifier) this.i++
    for (;;) if (this.at(".") && this.i + 1 < this.limit) this.i += 2; else if (this.at("[")) this.skip(); else return
  }
  rest(r: Pattern): void {
    if (r.rest?.kind === "value" && !r.rest.parenthesized && !/^[-+/]/.test(this.tokens[r.rest.expr!.first].text)) {
      r.items.push(this.bad(r.rest.anchor, "A rest pattern cannot be a bare name, which would be called as a matcher and bind nothing. Bind the rest with ...let name, or parenthesize a matcher: ...(matcher)."))
    }
  }

  list(r: Pattern, close: string): void {
    this.i++
    let optional = false, after: Pattern | undefined
    while (this.tok && !this.at(close)) {
      if (this.at(",")) {
        if (optional && !after) after = this.bad(this.tok, "A list pattern cannot skip a position after an optional element. Write an optional element there, such as let _?.")
        r.items.push({ kind: "elision", anchor: this.tokens[this.i++], items: [], clauses: [] })
        continue
      }
      if (this.eat("...")) {
        r.hasRest = true
        if (!this.at(close) && !this.at(",")) { r.rest = this.pattern(); this.rest(r) }
        if (this.tok && !this.at(close)) {
          const misplaced = this.tok
          while (this.tok && !this.at(close)) if (!this.eat(",")) { const s = this.i; this.pattern(); if (this.i === s) this.i++ }
          r.items.push(this.bad(misplaced, REST_LAST))
        }
        break
      }
      const item = this.pattern()
      if (this.eat("?")) item.optional = optional = true
      else if (optional && !after) after = this.bad(item.anchor, "A required element cannot follow an optional one in a list pattern. Make it optional too, P?, or move it before the optional elements.")
      r.items.push(item)
      if (!this.eat(",")) break
    }
    this.eat(close)
    if (after) r.items.push(after)
  }

  object(anchor: Token): Pattern {
    const r: Pattern = { kind: "object", anchor, items: [], clauses: [] }
    for (this.i++; this.tok && !this.at("}");) {
      const t = this.tok, k = this.i
      if (this.eat("...")) {
        r.hasRest = true
        r.rest = this.pattern()
        this.rest(r)
        if (this.tok && !this.at("}")) r.items.push(this.bad(this.tok, REST_LAST))
      } else if (/^(let|const|var)$/.test(t.text) && !/^[:?,}]$/.test(this.tokens[k + 1]?.text)) {
        const binding = this.primary()
        const c: Clause = { keyKind: "ident", key: binding.name?.text ?? "", span: span(this.tokens, this.i - 1, this.i - 1), optional: this.eat("?"), pattern: binding }
        if (this.eat(":")) c.pattern = { kind: "and", anchor: binding.anchor, items: [binding, this.pattern()], clauses: [] }
        r.clauses.push(c)
      } else if (t.text === "[") {
        this.skip()
        const s = span(this.tokens, k + 1, this.i - 2), one = s.first === s.last ? this.tokens[s.first] : undefined
        const keyKind = one?.kind === K.StringLiteral ? "string" : one?.kind === K.NumericLiteral ? "number" : "computed"
        r.clauses.push({ keyKind, key: keyKind === "computed" ? "" : text(one!), span: s, optional: this.eat("?"), pattern: this.eat(":") ? this.pattern() : undefined })
      } else {
        this.i++
        const keyKind = t.kind === K.NumericLiteral ? "number" : word(t) ? "ident" : "string"
        const key = t.kind === K.Identifier ? cooked(t.text) : text(t)
        if (t.kind === K.PrivateIdentifier) r.items.push(this.bad(t, `A pattern key cannot be a private name. Test it in a guard: when let v and if (${t.text} in v).`))
        else if (t.kind === K.BigIntLiteral) r.items.push(this.bad(t, `A pattern key cannot be a bigint literal. Write the computed key [${t.text}]:.`))
        else if (key === "__proto__" && keyKind !== "number") r.items.push(this.bad(t, "A pattern cannot name __proto__ as a key. Write the computed key [\"__proto__\"]:."))
        r.clauses.push({ keyKind, key, span: span(this.tokens, k, k), optional: this.eat("?"), pattern: this.eat(":") ? this.pattern() : undefined })
      }
      if (!this.eat(",")) break
    }
    this.eat("}")
    return r
  }
}

/** A token's value: a string literal's with its quotes and escapes resolved. */
export function text(t: Token): string {
  if (t.kind !== K.StringLiteral) return t.text
  try { return new Function(`return ${t.text}`)() as string } catch { return t.text.slice(1, -1) }
}

const ENDS = (t: Token): boolean => word(t) && t.text !== "return" && t.text !== "typeof" || literal(t) || t.kind === K.TemplateTail ||
  t.kind === K.RegularExpressionLiteral || /^([)\]}]|\+\+|--)$/.test(t.text)

/** The end (exclusive token index) of an arm value: an expression, the comma operator included. */
function valueEnd(tokens: readonly Token[], j: number, close: number): number {
  for (let start = j, ternary = 0; j < close; j++) {
    const t = tokens[j], s = t.kind === K.StringLiteral ? "" : t.text
    if (s === ";" || s === ":" && ternary-- === 0 || s === "," && startsArm(tokens, j + 1, close)) return j
    if (s === "?") ternary++
    if (j > start && (s === "default" || isWord(t, "when") && ENDS(tokens[j - 1]) && tokens[j + 1]?.text !== "(")) return j
    if (t.match > j) j = t.match
  }
  return j
}
function startsArm(tokens: readonly Token[], j: number, close: number): boolean {
  if (j >= close) return true
  if (tokens[j].text === "default") return tokens[j + 1]?.text === ":"
  if (!isWord(tokens[j], "when")) return false
  const p = new Parser(tokens, j + 1, close)
  p.pattern()
  return p.at(":")
}

/** Parses `match (subject) { arms }` whose `match` is tokens[k]; arm and separator mistakes become $patternError calls. */
export function parseMatch(tokens: readonly Token[], k: number): Match | undefined {
  const open = k + 1, paren = tokens[open]?.match ?? -1, brace = paren + 1, unclosed = (tokens[brace]?.match ?? -1) < 0
  if (tokens[open]?.text !== "(" || tokens[open].lineBreak || paren < open + 2 || tokens[brace]?.text !== "{" || tokens[brace].lineBreak) return undefined
  if (!(isWord(tokens[brace + 1], "when") || /^(default|})$/.test(tokens[brace + 1]?.text))) return undefined
  // An unclosed match reads its arms to the end of the file: the parser's recovery, whose missing `}` the host reports.
  const close = unclosed ? tokens.length : tokens[brace].match
  const m: Match = { async: tokens[k - 1]?.text === "async" && !tokens[k].lineBreak ? k - 1 : -1, keyword: k, subject: span(tokens, open + 1, paren - 1), brace, close, unclosed, arms: [], errors: [] }
  const error = (detail: string, code = 707): void => { m.errors.push([code, detail]) }
  let sawDefault = false
  for (let j = brace + 1; j < close;) {
    const t = tokens[j]
    let pattern: Pattern | undefined
    if (t.text === "default") {
      if (sawDefault) error("A match has one default arm. Remove this one.")
      sawDefault = true
      j++
    } else if (isWord(t, "when")) {
      if (sawDefault) error("The default arm comes last. Move this arm before it.")
      const p = new Parser(tokens, j + 1, close)
      pattern = p.pattern()
      j = p.i
    } else {
      error("An arm starts with when or default.")
      for (let first = true; j < close; first = false, j++) {
        if (!first && (tokens[j].text === "default" || isWord(tokens[j], "when"))) break
        if (tokens[j].text === ";") { j++; break }
        if (tokens[j].match > j) j = tokens[j].match
      }
      continue
    }
    if (j < close && tokens[j].text === ":") j++
    else if (j < close || unclosed) error("Write : after the pattern, when P: value;.")
    const end = valueEnd(tokens, j, close)
    m.arms.push({ pattern, value: j < close ? span(tokens, j, Math.max(j, end - 1)) : { first: j, last: j - 1, start: tokens[close - 1].end, end: tokens[close - 1].end } })
    j = end
    if (j >= close || tokens[j].text !== ";") error("", 701)
    if (j < close && (tokens[j].text === ";" || tokens[j].text === ",")) j++
  }
  if (!m.arms.length) error("A match has at least one arm. Add a when or default arm.")
  return m
}
