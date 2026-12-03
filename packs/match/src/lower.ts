// The match pack's lower hook (chapter 004, VIP-7): `match (subject) { arms }`, `async match` and `subject is P`
// as splice edits, reproducing what the Go fork's parser writes for them (vibelang_match.go) as vibelangmapper
// prints it (synth.go, captures.go): a match expression is a function called where it stands, a returned match a
// block whose arms return, a match statement a labeled block, an is without bindings one boolean expression, and an
// is that binds names an assigning test whose lets go into its home (bind.ts).
// Temporaries ($match1, $matchCache2, ...) are numbered per file in the order the parser writes them.
import type { LowerContext } from "vibelang-lang-mapper"
import { declare, homeKey, letStatements, lowerBinding, type Bound } from "./bind.ts"
import { call, Compiler, decl, hasBindings, join, paren, usesCache, type Ctx, type Decl, type Path, type Source, type Step, type X } from "./compile.ts"
import { Structure } from "./homes.ts"
import { brandClaims, brands, isTypePredicate, lhsStart, typeTokens, useIsKinds } from "./is.ts"
import { isIdent, isWord, parseMatch, Parser, span, useKinds, type Match, type Pattern, type Span } from "./parse.ts"
import { DECLARATIONS, emit, type Out } from "./splice.ts"

const MODIFIERS = new Set(["get", "set", "static", "async", "readonly", "public", "private", "protected", "declare", "abstract", "override", "accessor"])
const CACHE: X = { helper: "$matchCache" }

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
  const n = { counter: 0 }
  let tag: string | undefined
  const temps: string[] = [], outs: Out[] = [], sites: Site[] = [], arms = new Set<number>(), bound: Bound[] = []
  const src: Source = {
    tokens, text, next: prefix => src.temp(`${prefix}${++n.counter}`), temp: name => { temps.push(name); return name },
    clone: s => clone(s.first, s.last), tag: () => tag ??= ctx.scope.fresh("$tag"),
  }
  const at = new Map(tokens.map((t, i) => [t.start, i]))
  const end = (m: Match): number => m.unclosed ? tokens[tokens.length - 1].end : tokens[m.close].end
  // The host finds `match` as written; the Go parser also reads an escaped spelling, with TS1260.
  const escaped = tokens.filter((t, i) => t.text !== "match" && isWord(t, "match") && tokens[i + 1]?.text === "(").map(t => t.start)
  for (const offset of [...ctx.keywords.get("match") ?? [], ...escaped].sort((a, b) => a - b)) {
    const m = parseMatch(tokens, at.get(offset)!)
    if (m) arms.add(m.brace)
    if (m) sites.push({ start: tokens[m.async >= 0 ? m.async : m.keyword].start, end: end(m), subject: m.subject, run: dry => lowerMatch(m, dry) })
  }
  const structure = new Structure(tokens, K, arms)
  const inType = typeTokens(tokens), declaredBrands = brands(tokens)
  for (let i = 1; i < tokens.length - 1; i++) {
    const t = tokens[i], prev = tokens[i - 1], next = tokens[i + 1]
    if (t.kind !== K.IsKeyword || t.lineBreak || prev.text === "." || prev.text === "?.") continue
    if (DECLARATIONS.has(prev.text) && structure.statementStart(i - 1)) continue // `data is …` declares a data type named is
    if (MODIFIERS.has(prev.text) && next.text === "(" && /^[{:]$/.test(tokens[next.match + 1]?.text)) continue // a method named is
    const p = new Parser(tokens, i + 1, tokens.length), lhs = lhsStart(tokens, i)
    if (!p.startsPattern(i + 1) || lhs < 0 || isTypePredicate(tokens, lhs, inType)) continue
    const pattern = p.pattern(), last = p.i - 1, subject = span(tokens, lhs, i - 1)
    if (pattern.kind === "value" && pattern.expr!.first === pattern.expr!.last && brandClaims(declaredBrands, next.text)) continue
    if (!hasBindings(pattern)) { sites.push({ start: tokens[lhs].start, end: tokens[last].end, run: dry => lowerIs(subject, pattern, last, dry) }); continue }
    // The parser compiles a binding is when its home claims it: a statement once it is read, a for head before its body.
    const home = structure.home(lhs)
    const claim = home.kind === "list" ? structure.statementEnd(home.at) : home.kind === "while" ? structure.statementEnd(home.keyword)
      : home.kind === "for" ? tokens[home.open].match : home.kind === "concise" || home.kind === "field" ? home.last : last
    sites.push({ start: tokens[lhs].start, end: tokens[Math.max(claim, last)].end, run: dry => {
      if (dry) return
      const b = lowerBinding(src, subject, pattern, last, home, outs)
      if (b) bound.push(b)
    } })
  }
  // The parser compiles each construct when it has read it, and once more for each enclosing match whose subject
  // its lookahead (scanStartOfVibeLangMatch) parsed first.
  const events: [number, number, Site, boolean][] = sites.map(s => [s.end, 0, s, false])
  for (const m of sites) for (const s of sites) if (m.subject && s !== m && s.start >= m.subject.start && s.end <= m.subject.end) events.push([m.start, s.end, s, true])
  events.sort((a, b) => a[0] - b[0] || a[1] - b[1])
  for (const [, , site, dry] of events) site.run(dry)
  const homes = new Map<string, Bound[]>()
  for (const b of [...bound].sort((x, y) => x.start - y.start)) if (b.home.kind !== "arm") homes.set(homeKey(b.home), [...homes.get(homeKey(b.home)) ?? [], b])
  for (const group of homes.values()) declare(structure, group, outs, src)
  if (outs.length) emit(ctx, outs, temps, n.counter)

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

  /** The lets of the binding is tests in an arm (its value or its guard), which the arm's block declares. */
  function armLets(m: Match, i: number): X[] {
    const arm = m.arms[i], from = i ? m.arms[i - 1].value.end : tokens[m.brace].end
    const own = bound.filter(b => b.home.kind === "arm" && b.home.brace === m.brace && b.start >= from && b.start < arm.value.end)
    return own.length ? letStatements(own) : []
  }

  function statements(m: Match, success: (value: Span) => X[], unmatched: (noMatch: X) => X): X[] {
    const c = new Compiler(src), temp = src.next("$match"), captured = capture(m.subject)
    const path: Path = captured ?? (() => ({ x: temp, ident: true, id: true, chain: true }))
    const cache = m.arms.some(a => usesCache(a.pattern)) ? src.next("$matchCache") : ""
    const out: X[] = cache ? [decl({ keyword: "const", name: cache, value: call(CACHE), temp: true })] : []
    out.push(captured ? ["void ", { src: m.subject }, "; "] : decl({ keyword: "const", name: temp, value: { src: m.subject }, temp: true }))
    for (const [code, detail] of m.errors) out.push([c.error(code, detail), "; "])
    const uncovered = !m.arms.some(a => !a.pattern)
    m.arms.forEach((arm, i) => {
      const lets = armLets(m, i)
      if (!arm.pattern) { out.push(...lets.length ? ["{ ", ...lets, ...success(arm.value), "} "] : success(arm.value)); return }
      const steps: Step[] = [], mark = c.hoists.length
      c.compile(arm.pattern, path, steps, { cache, inline: false, coverage: true, uncovered, bound: new Set() })
      const hoisted = c.hoists.splice(mark)
      out.push(["{ ", ...hoisted.filter(h => !h.temp).map(decl), ...lets, ...hoisted.filter(h => h.temp).map(decl), ...emitSteps(steps, success(arm.value)), "} "])
    })
    if (uncovered && m.arms.length) out.push(unmatched(call({ helper: "$noMatch" }, path().x)))
    return out
  }

  function lowerMatch(m: Match, dry: boolean): void {
    const ret = (v: Span): X[] => [["return ", { src: v }, "; "]], returned = (x: X): X => ["return ", x, "; "]
    const iife = statements(m, ret, returned)
    if (dry) return
    const first = m.async >= 0 ? m.async : m.keyword, start = tokens[first].start, before = tokens[first - 1], after = m.unclosed ? undefined : tokens[m.close + 1]
    const ends = m.async < 0 && (!after || after.lineBreak || after.text === ";" || after.text === "}")
    const stop = after?.text === ";" ? after.end : end(m)
    if (ends && before?.text === "return" && !tokens[m.keyword].lineBreak) outs.push({ start: before.start, end: stop, x: ["{ ", ...statements(m, ret, returned), "}"] })
    else if (ends && structure.statementStart(m.keyword)) {
      const label = src.next("$match")
      outs.push({ start, end: stop, x: [`${label}: { `, ...statements(m, v => [[{ src: v }, "; "], `break ${label}; `], x => [x, "; "]), "} "] })
    } else outs.push({ start, end: end(m), x: ["(() => { ", ...iife, "})()"] })
  }

  function lowerIs(subject: Span, pattern: Pattern, last: number, dry: boolean): void {
    const c = new Compiler(src), range = { start: subject.start, end: tokens[last].end }
    const ctxIs: Ctx = { cache: usesCache(pattern) ? src.next("$matchCache") : "", inline: true, bound: new Set() }
    const s = inner(subject)
    if (s) {
      // A pattern that reads an identifier expression once tests it where it stands (isExpression).
      const saved = n.counter, locals: Decl[] = []
      let reads = 0
      new Compiler(src).inline(pattern, () => { reads++; return { x: "", chain: true } }, { ...ctxIs, bound: new Set(), locals })
      n.counter = saved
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
      // The cache's type witness, in the text vibelangmapper writes (its `any[]` is output, not a type of this module).
      if (block) outs.push({ start: tokens[0].start, end: tokens[0].start, insert: true, x: [`declare const ${ctxIs.cache}: typeof `, CACHE, " extends (...args: any[]) => infer Cached ? Cached : never;\n"] })
      outs.push({ ...range, x: [{ capture: name, x: "" }, "(", read ? "" : ["void ", captured().x, ", "], block ? c.plain(body) : body, ")"] })
      return
    }
    const fn: X = block ? ["{ ", ctxIs.cache ? decl({ keyword: "const", name: ctxIs.cache, value: call(CACHE), temp: true }) : "", ...locals.map(decl), "return ", body, "; }"] : body
    outs.push({ ...range, x: [`((${name}) => `, fn, ")(", captured ? text.slice(subject.start, subject.end) : { src: subject }, ")"] })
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
