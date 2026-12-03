// The match pack's lower hook (chapter 004, VIP-7): `match (subject) { arms }`, `async match` and `subject is P`
// as splice edits. It reproduces what the Go fork's parser writes for them (vibelang_match.go) and how
// vibelangmapper prints it (synth.go, captures.go): a match expression is a function called where it stands, a
// returned match a block whose arms return, a match statement a labeled block, and an is without bindings one
// boolean expression. Temporaries ($match1, $matchCache2, ...) are numbered per file in the parser's order.
import type { EditText, LowerContext, Token } from "vibelang-lang-mapper"
import { Compiler, hasBindings, usesCache, type Ctx, type Source } from "./compile.ts"
import { call, declText, helper, join, paren, type Decl, type Path, type Step, type X } from "./ir.ts"
import { brandClaims, brands, isTypePredicate, lhsStart, typeTokens, useIsKinds } from "./is.ts"
import { isIdent, isWord, parseMatch, Parser, useKinds, type Match, type Pattern, type Span } from "./parse.ts"
import { DECLARATIONS, declaredNames, emit, type Out } from "./print.ts"

/** A construct the Go parser compiles when it finishes parsing it, at `end`; `run(true)` only consumes temporaries. */
const MEMBER_MODIFIERS = new Set(["get", "set", "static", "async", "readonly", "public", "private", "protected", "declare", "abstract", "override", "accessor"])

interface Site { start: number; end: number; subject?: [number, number]; run(dry: boolean): void }

export function lower(ctx: LowerContext): void {
  const text = ctx.source
  if (!text.includes("match") && !/\bis\b/.test(text)) return
  const K = ctx.ts.SyntaxKind
  const scanner = ctx.ts.createScanner(ctx.ts.ScriptTarget.Latest, false, ctx.ts.LanguageVariant.Standard, text)
  useKinds(K, start => {
    scanner.resetTokenState(start)
    scanner.scan()
    return scanner.reScanSlashToken() === K.RegularExpressionLiteral && !scanner.isUnterminated() ? scanner.getTokenEnd() : -1
  })
  useIsKinds(K)
  const tokens = ctx.tokens
  let counter = 0, tag: string | undefined
  const temps: string[] = []
  const tokenAt = new Map(tokens.map((t, i) => [t.start, i]))
  const src: Source = {
    tokens, text,
    next: prefix => src.temp(`${prefix}${++counter}`),
    temp: name => { temps.push(name); return name },
    clone: s => cloneText(tokens, s.first, s.last, K),
    isKind: (s, kind) => kind === "regex" && text[s.start] === "/",
    tagName: () => tag ??= ctx.scope.fresh("$tag"),
  }
  const outs: Out[] = []
  const sites: Site[] = []
  // The host recognizes `match` as written; the Go parser also reads an escaped spelling (m\u0061tch), with TS1260.
  const escaped = tokens.filter((t, i) => t.text !== "match" && isWord(t, "match") && tokens[i + 1]?.kind === K.OpenParenToken).map(t => t.start)
  for (const offset of [...ctx.keywords.get("match") ?? [], ...escaped].sort((a, b) => a - b)) {
    const k = tokenAt.get(offset)
    if (k === undefined) continue
    const m = parseMatch(tokens, k)
    if (!m || m.close >= tokens.length) continue
    sites.push({ start: tokens[m.async >= 0 ? m.async : m.keyword].start, end: tokens[m.close].end, subject: [m.subject.start, m.subject.end], run: dry => lowerMatch(m, dry) })
  }
  const inType = typeTokens(tokens), declaredBrands = brands(tokens)
  for (let i = 1; i < tokens.length - 1; i++) {
    const t = tokens[i]
    if (t.kind !== K.IsKeyword || t.lineBreak || [K.DotToken, K.QuestionDotToken].includes(tokens[i - 1].kind)) continue
    if (DECLARATIONS.has(tokens[i - 1].text) && statementStart(i - 1)) continue // `data is …` declares a data type named is
    // `get is() { … }`: a method named is, not an is expression.
    const after = tokens[i + 1].kind === K.OpenParenToken && tokens[i + 1].match > 0 ? tokens[tokens[i + 1].match + 1] : undefined
    if (MEMBER_MODIFIERS.has(tokens[i - 1].text) && (after?.kind === K.OpenBraceToken || after?.kind === K.ColonToken)) continue
    const p = new Parser(tokens, i + 1, tokens.length)
    if (!p.startsPattern(i + 1)) continue
    const lhs = lhsStart(tokens, i)
    if (lhs < 0 || isTypePredicate(tokens, lhs, inType)) continue
    const pattern = p.pattern()
    if (pattern.kind === "value" && pattern.expr!.first === pattern.expr!.last && brandClaims(declaredBrands, tokens[i + 1].text)) continue
    if (hasBindings(pattern)) continue // an is that binds names hoists into its home: not ported (packs/match/README)
    const last = p.i - 1
    sites.push({ start: tokens[lhs].start, end: tokens[last].end, run: dry => lowerIs(lhs, i - 1, pattern, last, dry) })
  }
  // The parser compiles each construct when it finishes it, and once more for each enclosing match whose
  // subject its lookahead (scanStartOfVibeLangMatch) parsed first.
  const events: [number, number, Site, boolean][] = sites.map(s => [s.end, 0, s, false])
  for (const m of sites) {
    if (!m.subject) continue
    for (const s of sites) if (s !== m && s.start >= m.subject[0] && s.end <= m.subject[1]) events.push([m.start, s.end, s, true])
  }
  events.sort((a, b) => a[0] - b[0] || a[1] - b[1])
  for (const [, , site, dry] of events) site.run(dry)
  if (!outs.length) return
  emit(ctx, outs, declaredNames(ctx), freshen())

  /** freshenVibeLangTemps: a temporary the file spells takes the next free number, in every reference. */
  function freshen(): Map<string, string> {
    const spelled = new Set(tokens.filter(t => t.kind === K.Identifier).map(t => t.text))
    const names = new Set(temps), renamed = new Map<string, string>()
    for (const name of temps) {
      if (renamed.has(name) || !spelled.has(name)) continue
      const prefix = name.replace(/\d+$/, "")
      let fresh: string
      do fresh = `${prefix}${++counter}`; while (spelled.has(fresh) || names.has(fresh))
      names.add(fresh)
      renamed.set(name, fresh)
    }
    return renamed
  }

  /** The text of the subject as the checking rendering reads a capture: the source as written. */
  function subjectRead(s: Span): Path | undefined {
    let first = s.first, last = s.last
    while (tokens[first].kind === K.OpenParenToken && tokens[first].match === last) { first++; last-- }
    if (cloneText(tokens, first, last, K, true) === undefined) return undefined
    const copy = text.slice(s.start, s.end)
    return () => ({ x: copy, ident: true, id: true, chain: true, subject: copy })
  }

  function statements(m: Match, success: (value: Span) => X[], unmatched: (noMatch: X) => X): X[] {
    const c = new Compiler(src)
    const temp = src.next("$match")
    const capture = subjectRead(m.subject)
    const path: Path = capture ?? (() => ({ x: temp, ident: true, id: true, chain: true, temp }))
    const cache = m.arms.some(a => usesCache(a.pattern)) ? src.next("$matchCache") : ""
    const out: X[] = []
    if (cache) out.push(declText({ keyword: "const", name: cache, value: call(helper("$matchCache")), temp: true }))
    out.push(capture ? ["void ", { src: m.subject }, "; "] : declText({ keyword: "const", name: temp, value: { src: m.subject }, temp: true }))
    for (const e of m.errors) out.push([c.error(e.code, e.detail), "; "])
    const hasDefault = m.arms.some(a => !a.pattern)
    let defaulted = false
    for (const arm of m.arms) {
      if (!arm.pattern) { out.push(...success(arm.value)); defaulted = true; continue }
      const steps: Step[] = []
      const mark = c.hoists.length
      c.compile(arm.pattern, path, steps, { cache, inline: false, coverage: true, uncovered: !hasDefault, bound: new Set() })
      const hoisted = c.hoists.splice(mark)
      const hoists = [...hoisted.filter(h => !h.temp), ...hoisted.filter(h => h.temp)]
      out.push(["{ ", ...hoists.map(declText), ...emitSteps(steps, success(arm.value)), "} "])
    }
    if (!defaulted && m.arms.length) out.push(unmatched(call(helper("$noMatch"), path().x)))
    return out
  }

  function lowerMatch(m: Match, dry: boolean): void {
    const ret: (v: Span) => X[] = v => [["return ", { src: v }, "; "]]
    const iife = statements(m, ret, n => ["return ", n, "; "])
    if (dry) return
    const start = tokens[m.async >= 0 ? m.async : m.keyword].start
    const before = tokens[(m.async >= 0 ? m.async : m.keyword) - 1]
    const after = tokens[m.close + 1]
    const ends = !after || after.lineBreak || after.kind === K.SemicolonToken || after.kind === K.CloseBraceToken
    const stmtEnd = after?.kind === K.SemicolonToken ? after.end : tokens[m.close].end
    if (m.async < 0 && ends && before?.kind === K.ReturnKeyword && !tokens[m.keyword].lineBreak) {
      const body = statements(m, ret, n => ["return ", n, "; "])
      outs.push({ start: before.start, end: stmtEnd, x: ["{ ", ...body, "}"] })
    } else if (m.async < 0 && ends && statementStart(m.keyword)) {
      const label = src.next("$match")
      const body = statements(m, v => [[{ src: v }, "; "], `break ${label}; `], n => [n, "; "])
      outs.push({ start, end: stmtEnd, x: [`${label}: { `, ...body, "} "] })
    } else outs.push({ start, end: tokens[m.close].end, x: ["(() => { ", ...iife, "})()"] })
  }

  function lowerIs(lhs: number, subjectLast: number, pattern: Pattern, last: number, dry: boolean): void {
    const subject: Span = { first: lhs, last: subjectLast, start: tokens[lhs].start, end: tokens[subjectLast].end }
    const c = new Compiler(src)
    const ctxIs: Ctx = { cache: usesCache(pattern) ? src.next("$matchCache") : "", inline: true, bound: new Set() }
    let first = lhs, inner = subjectLast
    while (tokens[first].kind === K.OpenParenToken && tokens[first].match === inner) { first++; inner-- }
    const range = { start: subject.start, end: tokens[last].end }
    if (cloneText(tokens, first, inner, K) !== undefined) {
      const saved = counter
      let reads = 0
      const locals: Decl[] = []
      new Compiler(src).inline(pattern, () => { reads++; return { x: "", chain: true } }, { ...ctxIs, bound: new Set(), locals })
      counter = saved
      if (reads === 1 && !ctxIs.cache && !locals.length) {
        if (dry) return
        const innerSpan: Span = { first, last: inner, start: tokens[first].start, end: tokens[inner].end }
        const chain = cloneText(tokens, first, inner, K, true) !== undefined && !text.slice(innerSpan.start, innerSpan.end).includes("[")
        outs.push({ ...range, x: paren(c.inline(pattern, () => ({ x: { src: innerSpan }, chain, ident: first === inner }), ctxIs)) })
        return
      }
    }
    const name = src.next("$is")
    const capture = subjectRead(subject)
    let read = false
    const locals: Decl[] = []
    // A read is the subject's text when the checking rendering inlines the function (isFunction), else $isN.
    const path: Path = () => { read = true; return capture ? { ...capture(), x: { read: name, x: capture().x } } : { x: name, ident: true, id: true, chain: true, temp: name } }
    const body = c.inline(pattern, path, { ...ctxIs, locals })
    const block = ctxIs.cache || locals.length
    if (dry) return
    if (capture && !locals.length) {
      if (block) outs.push({ start: witnessAt(), end: witnessAt(), x: [`declare const ${ctxIs.cache}: typeof `, helper("$matchCache"), " extends (...args: any[]) => infer Cached ? Cached : never;\n"], witness: true })
      outs.push({ ...range, x: [{ capture: name, x: "" }, "(", read ? "" : ["void ", capture().x, ", "], block ? c.plain(body) : body, ")"] })
      return
    }
    const fnBody: X = block ? ["{ ", ...ctxIs.cache ? [declText({ keyword: "const", name: ctxIs.cache, value: call(helper("$matchCache")), temp: true })] : [], ...locals.map(declText), "return ", body, "; }"] : body
    outs.push({ ...range, x: [`((${name}) => `, fnBody, ")(", capture ? text.slice(subject.start, subject.end) : { src: subject }, ")"] })
  }

  /** Whether tokens[i] starts a statement: in a block or at top level, after one statement ends. */
  function statementStart(i: number): boolean {
    let j = i - 1
    for (; j >= 0; j--) {
      const t = tokens[j]
      if ([K.CloseParenToken, K.CloseBracketToken, K.CloseBraceToken].includes(t.kind) && t.match >= 0 && t.match < j) j = t.match
      else if ([K.OpenParenToken, K.OpenBracketToken, K.OpenBraceToken, K.TemplateHead].includes(t.kind)) break
    }
    if (j >= 0 && (tokens[j].kind !== K.OpenBraceToken || j > 0 && [K.EqualsToken, K.OpenParenToken, K.OpenBracketToken,
      K.CommaToken, K.ColonToken, K.QuestionToken, K.ReturnKeyword, K.ThrowKeyword, K.YieldKeyword, K.AmpersandAmpersandToken,
      K.BarBarToken, K.QuestionQuestionToken, K.PlusToken, K.MinusToken, K.ExclamationToken, K.GreaterThanToken, K.JsxText,
      K.JsxTextAllWhiteSpaces, K.CloseBraceToken].includes(tokens[j - 1].kind))) return false
    const prev = tokens[i - 1]
    if (!prev || [K.SemicolonToken, K.OpenBraceToken, K.CloseBraceToken, K.ElseKeyword, K.DoKeyword, K.ColonToken].includes(prev.kind)) return true
    if (prev.kind === K.CloseParenToken && prev.controlHeader) return true
    return tokens[i].lineBreak && (isIdent(prev) || [K.NumericLiteral, K.StringLiteral, K.CloseParenToken, K.CloseBracketToken,
      K.PlusPlusToken, K.MinusMinusToken, K.NoSubstitutionTemplateLiteral, K.TemplateTail, K.ThisKeyword, K.TrueKeyword, K.FalseKeyword, K.NullKeyword].includes(prev.kind))
  }

  function witnessAt(): number { return tokens[0]?.start ?? 0 }
}

function emitSteps(steps: readonly Step[], success: X[]): X[] {
  const out: X[] = []
  let i = 0
  for (; i < steps.length && steps[i].decl; i++) out.push(declText(steps[i].decl!))
  if (i === steps.length) return [...out, ...success]
  const tests: X[] = []
  for (; i < steps.length && steps[i].test !== undefined; i++) tests.push(steps[i].test!)
  out.push(["if (", join(tests, "&&"), ") { ", ...emitSteps(steps.slice(i), success), "} "])
  return out
}

/** An identifier expression's text (cloneIdentExpression): a name or this, then `.name` and literal `[i]`. */
function cloneText(tokens: readonly Token[], first: number, last: number, K: LowerContext["ts"]["SyntaxKind"], capture = false): string | undefined {
  const t = tokens[first]
  if (!t || first > last || !(isIdent(t) || t.kind === K.ThisKeyword)) return undefined
  let out = t.text
  for (let j = first + 1; j <= last;) {
    const u = tokens[j]
    if (u.kind === K.DotToken && j + 1 <= last && (tokens[j + 1].kind === K.Identifier || tokens[j + 1].kind >= K.FirstKeyword && tokens[j + 1].kind <= K.LastKeyword)) { out += "." + tokens[j + 1].text; j += 2; continue }
    if (u.kind === K.OpenBracketToken && u.match === j + 2 && j + 2 <= last && (tokens[j + 1].kind === K.StringLiteral || tokens[j + 1].kind === K.NumericLiteral)) {
      out += `[${tokens[j + 1].kind === K.StringLiteral ? JSON.stringify(tokens[j + 1].text.slice(1, -1)) : tokens[j + 1].text}]`
      j += 3
      continue
    }
    return undefined
  }
  void capture
  return out
}

export type { EditText }
