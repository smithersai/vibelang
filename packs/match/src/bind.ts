// An `is` whose pattern binds names (chapter 004, Pattern bindings): the Go fork's hoistVibeLangIs as splices. The is
// becomes one boolean expression whose tests run in order and assign the names as they succeed,
//
//   x is { id: let id }   ->   (($is1 = x) , true) && typeof $is1 === "object" && ... && ((id = $is1.id) , true)
//
// and its lets are inserted into its lexical home (homes.ts) instead of reprinting the statement list that holds it:
// before the statement, in a for head's let list (a while loop becomes `for (let …; condition; )`, whose head gives
// each iteration fresh cells), at the start of a concise arrow body or class field initializer turned into a block,
// or in the arm of a match. Untouched TypeScript is never reprinted.
import { call, Compiler, json, paren, usesCache, type Decl, type Source, type Step, type X } from "./compile.ts"
import type { Home, Structure } from "./homes.ts"
import type { Pattern, Span } from "./parse.ts"
import type { Out } from "./splice.ts"

const CACHE: X = { helper: "$matchCache" }

/** A binding is, compiled: its test, its lets (with a leading match cache when it has one), and its home. */
export interface Bound { start: number; home: Home; lets: Decl[]; cache: string }

/** Compiles `subject is pattern` (tokens [subject.first, last]) into its test, pushed on outs, and returns its lets. */
export function lowerBinding(src: Source, subject: Span, pattern: Pattern, last: number, home: Home, outs: Out[]): Bound | undefined {
  const range = { start: subject.start, end: src.tokens[last].end }
  if (home.kind === "none") {
    // No home declares the names: the parser's marker, with the pattern's own errors (EK4703).
    outs.push({ ...range, x: paren([...errors(pattern).map(([code, detail]) => [call({ helper: "$patternError" }, String(code), ...detail ? [json(detail)] : []), ", "]), call({ helper: "$patternError" }, "4703")]) })
    return undefined
  }
  const name = src.next("$is"), cache = usesCache(pattern) ? src.next("$matchCache") : "", c = new Compiler(src)
  const steps: Step[] = [{ decl: { keyword: "const", name, value: { src: subject }, temp: true } }]
  c.compile(pattern, () => ({ x: name, ident: true, chain: true }), steps, { cache, inline: false, hoist: true, bound: new Set() })
  const tests = steps.flatMap(s => s.decl ? [c.hoist({ ...s.decl, name: c.plain(s.decl.name), capture: undefined })] : s.test !== undefined ? [s.test] : [])
  const joined: X = tests.slice(1).reduce<X>((a, t) => [a, " && ", t], tests[0])
  const x: X = cache ? paren(paren([paren([`${cache}.start() && `, joined]), ` && (${cache}.finish() , true)`])) : paren(joined)
  outs.push({ ...range, x })
  return { start: range.start, home, lets: c.hoists, cache }
}

/** The errors a pattern of an is without a home still reports: its own grammar errors, and a var binding's EK0107. */
function errors(p: Pattern | undefined, out: [number, string][] = []): [number, string][] {
  if (!p) return out
  if (p.code !== undefined) { out.push([p.code, p.detail ?? ""]); return out }
  if (p.kind === "binding" && p.bind === "var") out.push([107, ""])
  for (const q of p.items) errors(q, out)
  for (const c of p.clauses) errors(c.pattern, out)
  return errors(p.rest, out)
}

/** The lets of binding is tests as statements: the match caches first, as the printer writes a block's. */
export function letStatements(bound: readonly Bound[]): X[] {
  return [...bound.filter(b => b.cache).map(b => [`const ${b.cache} = `, call(CACHE), "; "]), ...bound.flatMap(b => b.lets.map(d => ["let ", d.name, "; "]))]
}
/** The lets as declarators of one let list: each test's lets, then its cache. */
const declarators = (bound: readonly Bound[]): X[] => bound.flatMap(b => [...b.lets.map(d => d.name), ...b.cache ? [[b.cache, " = ", call(CACHE)]] : []])
const list = (xs: readonly X[]): X => xs.flatMap((x, i) => i ? [", ", x] : [x])

/** A home's identity: the binding is tests that share one insertion. */
export function homeKey(home: Home): string {
  switch (home.kind) {
    case "list": return `list:${home.at}`
    case "concise": case "field": return `${home.kind}:${home.first}`
    case "for": return `for:${home.open}`
    case "while": return `while:${home.keyword}`
    case "arm": return `arm:${home.brace}`
    case "none": return "none"
  }
}

/** Inserts the lets of the binding is tests of one home (every home but an arm, which its match writes). */
export function declare(s: Structure, group: readonly Bound[], outs: Out[], src: Source): void {
  const t = s.tokens, home = group[0].home, at = (i: number): number => t[i].start, after = (i: number): number => t[i].end
  const insert = (pos: number, x: X): void => { outs.push({ start: pos, end: pos, x, insert: true }) }
  switch (home.kind) {
    case "list":
      if (!home.embedded) return insert(at(home.at), letStatements(group))
      // A lexical declaration cannot live in an unbraced body (TS1156): the recovery block, with EK0705.
      insert(at(home.at), ["{ ", ...letStatements(group), call({ helper: "$patternError" }, "705"), "; "])
      return insert(after(s.statementEnd(home.at)), " }")
    case "concise":
      insert(at(home.first), ["{ ", ...letStatements(group), "return "])
      return insert(after(home.last), "; }")
    case "field":
      insert(at(home.first), ["(() => { ", ...letStatements(group), "return "])
      return insert(after(home.last), "; })()")
    case "while": {
      // while (C) S is for (let cells; C; ) S: a for head gives each iteration fresh cells that S shares.
      const open = home.keyword + 1
      outs.push({ start: at(home.keyword), end: after(home.keyword), x: "for" })
      insert(after(open), ["let ", list(declarators(group)), "; "])
      return insert(at(t[open].match), "; ")
    }
    case "for": {
      // Bindings of the init first, then the cells of the test and the update (hoistForHead).
      const inInit = (b: Bound): boolean => b.home.kind === "for" && b.home.inInit
      const ordered = [...group.filter(inInit), ...group.filter(b => !inInit(b))]
      const names = list(declarators(ordered)), init = home.init
      if (!init) return insert(after(home.open), ["let ", names])
      const first = t[init[0]]
      if (first.text === "let") return insert(first.end, [" ", names, ","])
      if (first.text === "const") { outs.push({ start: first.start, end: first.end, x: ["let ", names, ","] }); return }
      insert(first.start, ["let ", names, `, ${src.next("$for")} = (`])
      return insert(after(init[1]), ")")
    }
  }
}
