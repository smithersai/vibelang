// The match pack's lower hook (chapter 004, VIP-7): `match (subject) { arms }`, `async match` and `subject is P`
// as splice edits, reproducing what the Go fork's parser writes for them (vibelang_match.go) as vibelangmapper
// prints it (synth.go, captures.go): a match expression is a function called where it stands, a returned match a
// block whose arms return, a match statement a labeled block, an is without bindings one boolean expression.
// Temporaries ($match1, $matchCache2, ...) are numbered per file in the order the parser writes them.
import type ts from "typescript"
import type { LowerContext, SourceCopy } from "vibelang-lang-mapper"
import { call, Compiler, decl, hasBindings, join, paren, usesCache, type Ctx, type Decl, type Path, type Source, type Step, type X } from "./compile.ts"
import { brandClaims, brands, isTypePredicate, lhsStart, typeTokens, useIsKinds } from "./is.ts"
import { isIdent, isWord, parseMatch, Parser, span, useKinds, type Match, type Pattern, type Span } from "./parse.ts"

const PRELUDE = "vibelang-ts-mapper/prelude"
const DECLARATIONS = new Set(["data", "schema", "error", "service", "brand", "task", "workflow"])
const MODIFIERS = new Set(["get", "set", "static", "async", "readonly", "public", "private", "protected", "declare", "abstract", "override", "accessor"])
const CACHE: X = { helper: "$matchCache" }

/** A lowered form: replace [start, end) with x; a witness inserts x at start. */
interface Out { start: number; end: number; x: X; witness?: boolean }
/** A construct the parser compiles once it has read it (at end); a dry run only takes its temporaries. */
interface Site { start: number; end: number; subject?: Span; run(dry: boolean): void }

export function lower(ctx: LowerContext): void {
  const text = ctx.source, K = ctx.ts.SyntaxKind, tokens = ctx.tokens
  if (!text.includes("match") && !/\bis\b/.test(text)) return
  const scanner = ctx.ts.createScanner(ctx.ts.ScriptTarget.Latest, false, ctx.ts.LanguageVariant.Standard, text)
  useKinds(K, start => {
    scanner.resetTokenState(start)
    scanner.scan()
    return scanner.reScanSlashToken() === K.RegularExpressionLiteral && !scanner.isUnterminated() ? scanner.getTokenEnd() : -1
  })
  useIsKinds(K)
  let counter = 0, tag: string | undefined
  const temps: string[] = [], outs: Out[] = [], sites: Site[] = [], arms = new Set<number>()
  const src: Source = {
    tokens, text, next: prefix => src.temp(`${prefix}${++counter}`), temp: name => { temps.push(name); return name },
    clone: s => clone(s.first, s.last), tag: () => tag ??= ctx.scope.fresh("$tag"),
  }
  const at = new Map(tokens.map((t, i) => [t.start, i]))
  // The host finds `match` as written; the Go parser also reads an escaped spelling, with TS1260.
  const escaped = tokens.filter((t, i) => t.text !== "match" && isWord(t, "match") && tokens[i + 1]?.text === "(").map(t => t.start)
  for (const offset of [...ctx.keywords.get("match") ?? [], ...escaped].sort((a, b) => a - b)) {
    const m = parseMatch(tokens, at.get(offset)!)
    if (m) arms.add(tokens[m.close].match)
    if (m) sites.push({ start: tokens[m.async >= 0 ? m.async : m.keyword].start, end: tokens[m.close].end, subject: m.subject, run: dry => lowerMatch(m, dry) })
  }
  const inType = typeTokens(tokens), declaredBrands = brands(tokens)
  for (let i = 1; i < tokens.length - 1; i++) {
    const t = tokens[i], prev = tokens[i - 1], next = tokens[i + 1]
    if (t.kind !== K.IsKeyword || t.lineBreak || prev.text === "." || prev.text === "?.") continue
    if (DECLARATIONS.has(prev.text) && statementStart(i - 1)) continue // `data is …` declares a data type named is
    if (MODIFIERS.has(prev.text) && next.text === "(" && /^[{:]$/.test(tokens[next.match + 1]?.text)) continue // a method named is
    const p = new Parser(tokens, i + 1, tokens.length), lhs = lhsStart(tokens, i)
    if (!p.startsPattern(i + 1) || lhs < 0 || isTypePredicate(tokens, lhs, inType)) continue
    const pattern = p.pattern(), last = p.i - 1
    if (pattern.kind === "value" && pattern.expr!.first === pattern.expr!.last && brandClaims(declaredBrands, next.text)) continue
    // An is that binds names hoists its lets into its home's statement list, which vibelangmapper reprints: not ported.
    if (!hasBindings(pattern)) sites.push({ start: tokens[lhs].start, end: tokens[last].end, run: dry => lowerIs(span(tokens, lhs, i - 1), pattern, last, dry) })
  }
  // The parser compiles each construct when it has read it, and once more for each enclosing match whose subject
  // its lookahead (scanStartOfVibeLangMatch) parsed first.
  const events: [number, number, Site, boolean][] = sites.map(s => [s.end, 0, s, false])
  for (const m of sites) for (const s of sites) if (m.subject && s !== m && s.start >= m.subject.start && s.end <= m.subject.end) events.push([m.start, s.end, s, true])
  events.sort((a, b) => a[0] - b[0] || a[1] - b[1])
  for (const [, , site, dry] of events) site.run(dry)
  if (outs.length) emit()

  /** An identifier expression's text (cloneIdentExpression): a name or this, then `.name` and literal `[i]`. */
  function clone(first: number, last: number): string | undefined {
    if (first > last || !(isIdent(tokens[first]) || tokens[first].text === "this")) return undefined
    let out = tokens[first].text
    for (let j = first + 1; j <= last;) {
      const u = tokens[j], v = tokens[j + 1]
      if (u.text === "." && j < last && (v.kind === K.Identifier || v.kind >= K.FirstKeyword && v.kind <= K.LastKeyword)) { out += "." + v.text; j += 2 }
      else if (u.text === "[" && u.match === j + 2 && j + 2 <= last && (v.kind === K.StringLiteral || v.kind === K.NumericLiteral)) { out += `[${v.kind === K.StringLiteral ? JSON.stringify(v.text.slice(1, -1)) : v.text}]`; j += 3 }
      else return undefined
    }
    return out
  }
  /** The subject without its parentheses, when an identifier expression: the checking rendering reads it in place. */
  function inner(s: Span): Span | undefined {
    let first = s.first, last = s.last
    while (tokens[first].text === "(" && tokens[first].match === last) { first++; last-- }
    return clone(first, last) === undefined ? undefined : span(tokens, first, last)
  }
  function capture(s: Span): Path | undefined {
    const copy = text.slice(s.start, s.end)
    return inner(s) && (() => ({ x: copy, ident: true, id: true, chain: true, subject: copy }))
  }

  function statements(m: Match, success: (value: Span) => X[], unmatched: (noMatch: X) => X): X[] {
    const c = new Compiler(src), temp = src.next("$match"), captured = capture(m.subject)
    const path: Path = captured ?? (() => ({ x: temp, ident: true, id: true, chain: true }))
    const cache = m.arms.some(a => usesCache(a.pattern)) ? src.next("$matchCache") : ""
    const out: X[] = cache ? [decl({ keyword: "const", name: cache, value: call(CACHE), temp: true })] : []
    out.push(captured ? ["void ", { src: m.subject }, "; "] : decl({ keyword: "const", name: temp, value: { src: m.subject }, temp: true }))
    for (const [code, detail] of m.errors) out.push([c.error(code, detail), "; "])
    const uncovered = !m.arms.some(a => !a.pattern)
    for (const arm of m.arms) {
      if (!arm.pattern) { out.push(...success(arm.value)); continue }
      const steps: Step[] = [], mark = c.hoists.length
      c.compile(arm.pattern, path, steps, { cache, inline: false, coverage: true, uncovered, bound: new Set() })
      const hoisted = c.hoists.splice(mark)
      out.push(["{ ", ...[...hoisted.filter(h => !h.temp), ...hoisted.filter(h => h.temp)].map(decl), ...emitSteps(steps, success(arm.value)), "} "])
    }
    if (uncovered && m.arms.length) out.push(unmatched(call({ helper: "$noMatch" }, path().x)))
    return out
  }

  function lowerMatch(m: Match, dry: boolean): void {
    const ret = (v: Span): X[] => [["return ", { src: v }, "; "]], returned = (n: X): X => ["return ", n, "; "]
    const iife = statements(m, ret, returned)
    if (dry) return
    const first = m.async >= 0 ? m.async : m.keyword, start = tokens[first].start, before = tokens[first - 1], after = tokens[m.close + 1]
    const ends = m.async < 0 && (!after || after.lineBreak || after.text === ";" || after.text === "}")
    const end = after?.text === ";" ? after.end : tokens[m.close].end
    if (ends && before?.text === "return" && !tokens[m.keyword].lineBreak) outs.push({ start: before.start, end, x: ["{ ", ...statements(m, ret, returned), "}"] })
    else if (ends && statementStart(m.keyword)) {
      const label = src.next("$match")
      outs.push({ start, end, x: [`${label}: { `, ...statements(m, v => [[{ src: v }, "; "], `break ${label}; `], n => [n, "; "]), "} "] })
    } else outs.push({ start, end: tokens[m.close].end, x: ["(() => { ", ...iife, "})()"] })
  }

  function lowerIs(subject: Span, pattern: Pattern, last: number, dry: boolean): void {
    const c = new Compiler(src), range = { start: subject.start, end: tokens[last].end }
    const ctxIs: Ctx = { cache: usesCache(pattern) ? src.next("$matchCache") : "", inline: true, bound: new Set() }
    const s = inner(subject)
    if (s) {
      // A pattern that reads an identifier expression once tests it where it stands (isExpression).
      const saved = counter, locals: Decl[] = []
      let reads = 0
      new Compiler(src).inline(pattern, () => { reads++; return { x: "", chain: true } }, { ...ctxIs, bound: new Set(), locals })
      counter = saved
      if (reads === 1 && !ctxIs.cache && !locals.length) {
        if (!dry) outs.push({ ...range, x: paren(c.inline(pattern, () => ({ x: { src: s }, chain: !text.slice(s.start, s.end).includes("["), ident: s.first === s.last }), ctxIs)) })
        return
      }
    }
    const name = src.next("$is"), captured = capture(subject), locals: Decl[] = []
    let read = false
    // A read prints the subject when the checking rendering inlines the function (isFunction), else $isN.
    const path: Path = () => { read = true; return captured ? { ...captured(), x: { read: name, x: captured().x } } : { x: name, ident: true, id: true, chain: true } }
    const body = c.inline(pattern, path, { ...ctxIs, locals }), block = !!(ctxIs.cache || locals.length)
    if (dry) return
    if (captured && !locals.length) {
      if (block) outs.push({ start: tokens[0].start, end: tokens[0].start, witness: true, x: [`declare const ${ctxIs.cache}: typeof `, CACHE, " extends (...args: any[]) => infer Cached ? Cached : never;\n"] })
      outs.push({ ...range, x: [{ capture: name, x: "" }, "(", read ? "" : ["void ", captured().x, ", "], block ? c.plain(body) : body, ")"] })
      return
    }
    const fn: X = block ? ["{ ", ctxIs.cache ? decl({ keyword: "const", name: ctxIs.cache, value: call(CACHE), temp: true }) : "", ...locals.map(decl), "return ", body, "; }"] : body
    outs.push({ ...range, x: [`((${name}) => `, fn, ")(", captured ? text.slice(subject.start, subject.end) : { src: subject }, ")"] })
  }

  /** Whether tokens[i] starts a statement: in a block or at top level, after one statement ends. */
  function statementStart(i: number): boolean {
    let j = i - 1
    for (; j >= 0 && !/^[([{]$/.test(tokens[j].text) && tokens[j].kind !== K.TemplateHead; j--) if (/^[)\]}]$/.test(tokens[j].text) && tokens[j].match >= 0) j = tokens[j].match
    const before = tokens[j - 1]
    if (j >= 0 && (tokens[j].text !== "{" || arms.has(j) || before && (/^(=|\(|\[|,|:|\?|return|throw|yield|&&|\|\||\?\?|\+|-|!|>|})$/.test(before.text) || before.kind === K.JsxText || before.kind === K.JsxTextAllWhiteSpaces))) return false
    const prev = tokens[i - 1]
    if (!prev || /^([;{}:]|else|do)$/.test(prev.text) || prev.text === ")" && prev.controlHeader) return true
    return tokens[i].lineBreak && (isIdent(prev) || /^([)\]]|\+\+|--|this|true|false|null)$/.test(prev.text) || [K.NumericLiteral, K.StringLiteral, K.NoSubstitutionTemplateLiteral, K.TemplateTail].includes(prev.kind))
  }

  /** Names some declaration of the file declares, at any depth (vibelangmapper names.go `declared`). */
  function declared(): Set<string> {
    const t = ctx.ts, names = new Set<string>(), S = t.SyntaxKind
    const members = new Set([S.PropertyAssignment, S.PropertyDeclaration, S.PropertySignature, S.MethodDeclaration, S.MethodSignature,
      S.GetAccessor, S.SetAccessor, S.EnumMember, S.PropertyAccessExpression, S.ShorthandPropertyAssignment, S.JsxAttribute])
    const visit = (node: ts.Node): void => {
      const name = (node as ts.Node & { name?: ts.Node }).name
      if (name && t.isIdentifier(name) && !members.has(node.kind)) names.add(name.text)
      t.forEachChild(node, visit)
    }
    visit(ctx.ast)
    // The host AST masks other packs' declaration keywords: `data Option { … }` reads as an expression there.
    tokens.forEach((tok, i) => { if (DECLARATIONS.has(tok.text) && tokens[i + 1]?.kind === K.Identifier && !tokens[i + 1].lineBreak) names.add(tokens[i + 1].text) })
    return names
  }

  /**
   * The forms as edits: each replaces its range, leaving the source spans it prints in order untouched between its
   * edits (so a form nested in an arm value lowers by its own); a span printed again or out of order is a copy.
   * A temporary the file spells takes the next free number (freshenVibeLangTemps).
   */
  function emit(): void {
    const spelled = new Set(tokens.filter(t => t.kind === K.Identifier).map(t => t.text)), names = new Set(temps), renamed = new Map<string, string>()
    for (const name of temps) {
      if (renamed.has(name) || !spelled.has(name)) continue
      let fresh: string
      do fresh = name.replace(/\d+$/, "") + ++counter; while (spelled.has(fresh) || names.has(fresh))
      names.add(fresh)
      renamed.set(name, fresh)
    }
    const declaredNames = declared(), captured = new Set<string>(), kept: [number, number][] = []
    type Part = string | SourceCopy
    const flatten = (x: X, parts: Part[]): void => {
      if (typeof x === "string") { if (x) parts.push(renamed.size ? x.replace(/\$(match|matchCache|matchKey|extracted|is)\d+\b/g, t => renamed.get(t) ?? t) : x); return }
      if (Array.isArray(x)) { for (const y of x as X[]) flatten(y, parts); return }
      const o = x as { src?: Span; helper?: string; module?: string; capture?: string; read?: string; x?: X }
      if (o.capture) { captured.add(o.capture); if (o.x) flatten(["void ", o.x, "; "], parts) }
      else if (o.read) flatten(captured.has(o.read) ? o.x! : o.read, parts)
      else if (o.src) parts.push({ from: o.src.start, to: o.src.end })
      else if (o.helper) parts.push(ctx.prelude.use(PRELUDE, o.helper))
      else if (o.module) parts.push(declaredNames.has(o.module) ? ctx.prelude.use(PRELUDE, o.module) : o.module)
    }
    let reach = -1
    for (const o of outs.sort((a, b) => a.start - b.start || b.end - a.end)) {
      const parts: Part[] = []
      flatten(o.x, parts)
      if (o.witness) { ctx.edit.insert(o.start, parts.filter(p => typeof p === "string").join("")); continue }
      if (o.start < reach && !kept.some(([s, e]) => o.start >= s && o.end <= e)) continue
      let cursor = o.start, pending: Part[] = []
      const flush = (to: number): void => {
        if (to > cursor || pending.length) ctx.edit.replace(cursor, to, pending.reduce<Part[]>((a, p) => typeof p === "string" && typeof a.at(-1) === "string" ? [...a.slice(0, -1), a.at(-1) + p] : [...a, p], []))
        pending = []
      }
      for (const p of parts) {
        if (typeof p === "string") pending.push(p)
        else if (p.from >= cursor && p.to <= o.end) { flush(p.from); cursor = p.to; kept.push([p.from, p.to]) }
        else pending.push(text.slice(p.from, p.to))
      }
      flush(o.end)
      reach = Math.max(reach, o.end)
    }
  }
}

function emitSteps(steps: readonly Step[], success: X[]): X[] {
  let i = 0
  const out: X[] = []
  for (; i < steps.length && steps[i].decl; i++) out.push(decl(steps[i].decl!))
  if (i === steps.length) return [...out, ...success]
  const tests: X[] = []
  for (; i < steps.length && steps[i].test !== undefined; i++) tests.push(steps[i].test!)
  return [...out, ["if (", join(tests, "&&"), ") { ", ...emitSteps(steps.slice(i), success), "} "]]
}

