// Statement structure over scanner tokens, and the lexical home of an `is` whose pattern binds names (chapter 004,
// Pattern bindings; the Go fork's hoistVibeLangIs, hoistStatementIs, hoistConciseBody, hoistInitializerBody,
// hoistForHead, restructureVibeLangWhile and parseEmbeddedStatement in internal/parser/vibelang_match.go).
import type ts from "typescript"
import type { Token } from "vibelang-lang-mapper"
import { isIdent } from "./parse.ts"

/**
 * Where the lets of a binding `is` live. `list`: the statement list holding statement `at` (before it, or in a
 * block wrapped around it when it is an unbraced body, EK0705); `concise`: an arrow's expression body, which becomes
 * a block; `field`: a class field initializer, which becomes a function called where it stands; `for`: a for head's
 * let list; `while`: a while loop, which becomes a for loop whose head declares them; `arm`: the arm of the match
 * whose arms open at `brace`; `none`: no home (EK4703, as a var for head has none).
 */
export type Home =
  | { kind: "list"; at: number; embedded: boolean }
  | { kind: "concise" | "field"; first: number; last: number }
  | { kind: "for"; open: number; init: [number, number] | undefined; inInit: boolean }
  | { kind: "while"; keyword: number }
  | { kind: "arm"; brace: number }
  | { kind: "none" }

const CLOSE = /^[)\]}]$/
const OPEN = /^[([{]$/

export class Structure {
  readonly tokens: readonly Token[]
  readonly arms: ReadonlySet<number>
  private readonly K: typeof ts.SyntaxKind
  constructor(tokens: readonly Token[], kinds: typeof ts.SyntaxKind, arms: ReadonlySet<number>) { this.tokens = tokens; this.K = kinds; this.arms = arms }

  private opens(i: number): boolean { const t = this.tokens[i]; return t.match > i && (OPEN.test(t.text) || t.kind === this.K.TemplateHead) }

  /** Whether tokens[j], a `{`, opens a block (a statement list) rather than an object literal or a match's arms. */
  block(j: number): boolean {
    const t = this.tokens, before = t[j - 1]
    if (t[j].text !== "{" || this.arms.has(j)) return false
    if (!before) return true
    // `function f(): Foo<Bar> {` ends its return type with `>` or `>>`; distinguish that from JSX `<p>{`.
    if (before.text === ">" || before.text === ">>") {
      let depth = 0
      for (let k = j - 1; k >= 0; k--) {
        if (t[k].text === ">") depth++
        else if (t[k].text === ">>") depth += 2
        else if (t[k].text === "<") {
          if (--depth <= 0) {
            let m = k - 1
            while (m >= 0 && (isIdent(t[m]) || t[m].text === ".")) m--
            if (m >= 0 && t[m].text === ":") return true
            break
          }
        } else if (t[k].text === ";" || t[k].text === "{") break
      }
      return false
    }
    return !(/^(=|\(|\[|,|:|\?|return|throw|yield|&&|\|\||\?\?|\+|-|!|}|\.\.\.|typeof|void|await|case|in|of|delete|new)$/.test(before.text) ||
      before.kind === this.K.JsxText || before.kind === this.K.JsxTextAllWhiteSpaces || before.kind === this.K.TemplateHead || before.kind === this.K.TemplateMiddle)
  }

  /** Whether tokens[j], a `{`, opens a class body: `class [Name] [extends X] [implements Y] {`. */
  classBody(j: number): boolean {
    const t = this.tokens
    for (let k = j - 1; k >= 0; k--) {
      if (CLOSE.test(t[k].text) && t[k].match >= 0 && t[k].match < k) { k = t[k].match; continue }
      if (t[k].text === "class") return true
      if (/^([;{}(,=]|=>)$/.test(t[k].text) || t[k].text === ")" && t[k].controlHeader) return false
    }
    return false
  }

  /** Whether tokens[i] starts a statement: in a block or at top level, after one statement ends. */
  statementStart(i: number): boolean {
    const tokens = this.tokens, K = this.K
    let j = i - 1
    for (; j >= 0 && !/^[([{]$/.test(tokens[j].text) && tokens[j].kind !== K.TemplateHead; j--) if (CLOSE.test(tokens[j].text) && tokens[j].match >= 0) j = tokens[j].match
    if (j >= 0 && !this.block(j)) return false
    const prev = tokens[i - 1]
    if (!prev || /^([;{}:]|else|do)$/.test(prev.text) || prev.text === ")" && prev.controlHeader) return true
    return tokens[i].lineBreak && (isIdent(prev) || /^([)\]]|\+\+|--|this|true|false|null)$/.test(prev.text) || [K.NumericLiteral, K.StringLiteral, K.NoSubstitutionTemplateLiteral, K.TemplateTail].includes(prev.kind))
  }

  /** The last token of the expression starting at tokens[first]: up to a `,` or `;`, an unmatched close, or a new statement. */
  expressionEnd(first: number): number {
    const t = this.tokens
    for (let k = first; ; k++) {
      if (this.opens(k)) k = t[k].match
      const next = t[k + 1]
      if (!next || /^[,;]$/.test(next.text) && next.kind !== this.K.StringLiteral || CLOSE.test(next.text) && next.match < k + 1 || next.lineBreak && this.statementStart(k + 1)) return k
    }
  }

  /** The last token of the statement starting at tokens[s] (its `;` included). */
  statementEnd(s: number): number {
    const t = this.tokens, word = t[s]?.text
    const body = (k: number): number => this.statementEnd(t[k].match + 1)
    if (!t[s]) return t.length - 1
    if (word === "{") return t[s].match >= 0 ? t[s].match : t.length - 1
    if (isIdent(t[s]) && t[s + 1]?.text === ":") return this.statementEnd(s + 2)
    if (word === "if") { const e = body(s + 1); return t[e + 1]?.text === "else" ? this.statementEnd(e + 2) : e }
    if (word === "for") return body(t[s + 1]?.text === "await" ? s + 2 : s + 1)
    if (word === "while" || word === "with") return body(s + 1)
    if (word === "do") {
      const e = this.statementEnd(s + 1), close = t[e + 2]?.match ?? e
      return t[close + 1]?.text === ";" ? close + 1 : close
    }
    if (word === "switch") return t[t[s + 1].match + 1].match
    if (word === "try") {
      let e = t[s + 1].match
      if (t[e + 1]?.text === "catch") e = t[e + 2]?.text === "(" ? t[t[e + 2].match + 1].match : t[e + 2].match
      if (t[e + 1]?.text === "finally") e = t[e + 2].match
      return e
    }
    if (/^(function|class|async|export|declare|abstract)$/.test(word) && t.slice(s, s + 4).some(u => /^(function|class)$/.test(u.text))) {
      let k = s
      while (k < t.length && t[k].text !== "{") k = this.opens(k) && t[k].text !== "{" ? t[k].match + 1 : k + 1
      return t[k]?.match ?? t.length - 1
    }
    const e = this.expressionEnd(s)
    return t[e + 1]?.text === ";" ? e + 1 : e
  }

  /** The start of the statement of the list opened at `container` (-1: top level) that holds tokens[p]. */
  private statementOf(container: number, p: number): number {
    let s = container + 1
    for (let k = container + 1; k <= p;) {
      if (this.statementStart(k)) s = k
      if (this.opens(k)) { if (this.tokens[k].match >= p) break; k = this.tokens[k].match + 1 } else k++
    }
    return s
  }

  /** Whether the statement starting at tokens[s] is the unbraced body of an if, else, loop or label. */
  embedded(s: number): boolean {
    const t = this.tokens, prev = t[s - 1]
    if (!prev) return false
    if (/^(else|do)$/.test(prev.text) || prev.text === ")" && prev.controlHeader && !/^(switch|catch)$/.test(t[prev.match - 1]?.text)) return true
    return prev.text === ":" && isIdent(t[s - 2]) && t[s - 3]?.text !== "case" && this.statementStart(s - 2)
  }

  /** The statement home of the statement holding tokens[p] in the list opened at `container` (by default, its block). */
  private list(container: number | undefined, p: number): Home {
    if (container === undefined) {
      container = -1
      for (let j = p - 1; j >= 0; j--) {
        const u = this.tokens[j]
        if (CLOSE.test(u.text) && u.match >= 0 && u.match < j) j = u.match
        else if (u.text === "{" && u.match > p && this.block(j)) { container = j; break }
      }
    }
    const at = this.statementOf(container, p)
    return { kind: "list", at, embedded: this.embedded(at) }
  }

  /** Whether the while at tokens[k] ends a do statement. */
  private doTail(k: number): boolean {
    const t = this.tokens, prev = t[k - 1]
    if (prev?.text === "}" && prev.match >= 0 && t[prev.match - 1]?.text === "do") return true
    for (let j = k - 1; j > 0; j--) {
      if (CLOSE.test(t[j].text) && t[j].match >= 0) { j = t[j].match; continue }
      if (this.statementStart(j)) return t[j - 1]?.text === "do"
    }
    return false
  }

  /** The home of the `is` whose subject starts at tokens[lhs]. */
  home(lhs: number): Home {
    const t = this.tokens
    let ended = false, assign = -1
    for (let j = lhs - 1; j >= 0; j--) {
      const u = t[j]
      if (CLOSE.test(u.text) && u.match >= 0 && u.match < j || u.kind === this.K.TemplateTail && u.match >= 0) { j = u.match; continue }
      if (/^[,;]$/.test(u.text) && u.kind !== this.K.StringLiteral) { ended = true; continue }
      if (u.text === "=" && assign < 0) assign = j
      if (u.text === "=>" && !ended && t[j + 1]?.text !== "{") {
        const last = this.expressionEnd(j + 1)
        if (last >= lhs) return { kind: "concise", first: j + 1, last }
        ended = true
        continue
      }
      if (!(OPEN.test(u.text) || u.kind === this.K.TemplateHead || u.kind === this.K.TemplateMiddle)) continue
      if (u.text === "{") {
        if (this.arms.has(j)) return { kind: "arm", brace: j }
        if (this.classBody(j)) return assign > j ? { kind: "field", first: assign + 1, last: this.expressionEnd(assign + 1) } : { kind: "none" }
        if (this.block(j)) return this.list(j, lhs)
      } else if (u.text === "(") {
        const keyword = t[j - 1]?.text === "await" ? j - 2 : j - 1, kw = t[keyword]?.text ?? ""
        if (u.controlHeader && this.statementStart(keyword)) {
          if (kw === "for") return this.forHome(j, lhs)
          if (kw === "while") return this.doTail(keyword) ? this.list(undefined, this.doStart(keyword)) : { kind: "while", keyword }
          if (/^(if|switch|with)$/.test(kw)) return this.list(undefined, keyword)
          return { kind: "none" }
        }
        const after = t[u.match + 1]?.text
        if (after === "=>" || after === "{" && !u.controlHeader) return { kind: "none" } // a parameter's default value
      }
      ended = false
      assign = -1
    }
    return this.list(-1, lhs)
  }

  /** The start of the do statement whose `while` is tokens[k]. */
  private doStart(k: number): number {
    const t = this.tokens, prev = t[k - 1]
    if (prev?.text === "}" && prev.match >= 0) return prev.match - 1
    for (let j = k - 1; j > 0; j--) {
      if (CLOSE.test(t[j].text) && t[j].match >= 0) { j = t[j].match; continue }
      if (this.statementStart(j)) return j - 1
    }
    return k
  }

  /** A for head: its let list, or for-in/of, whose expression's home is the statement holding the loop. */
  private forHome(open: number, lhs: number): Home {
    const t = this.tokens, close = t[open].match, semis: number[] = []
    let of = -1
    for (let k = open + 1; k < close; k++) {
      if (this.opens(k)) { k = t[k].match; continue }
      if (t[k].text === ";") semis.push(k)
      else if (/^(of|in)$/.test(t[k].text) && of < 0 && !semis.length) of = k
    }
    const keyword = t[open - 1]?.text === "await" ? open - 2 : open - 1
    if (semis.length !== 2) return of >= 0 && lhs > of ? this.list(undefined, keyword) : { kind: "none" }
    const init: [number, number] | undefined = semis[0] > open + 1 ? [open + 1, semis[0] - 1] : undefined
    if (init && (t[init[0]].text === "var" || t[init[0]].text === "using" || t[init[0]].text === "await")) return { kind: "none" }
    return { kind: "for", open, init, inInit: lhs < semis[0] }
  }
}
