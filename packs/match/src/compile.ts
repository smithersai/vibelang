// Pattern compilation: a port of the Go fork's compilePattern and helpers (typescript/tsc/internal/parser/
// vibelang_match.go) that writes each test and declaration directly in the form vibelangmapper prints it.
import type { Token } from "vibelang-lang-mapper"
import { bin, call, declText, helper, join, paren, prop, read, type Decl, type Path, type Read, type Step, type X } from "./ir.ts"
import type { Clause, Pattern, Span } from "./parse.ts"

/** Go's json.Marshal of a string: JSON with <, >, & and the line separators escaped. */
export const jsonString = (s: string): string => JSON.stringify(s).replace(/[<>&\u2028\u2029]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`)

export const BUILTINS: Record<string, { module?: string; guard?: string; values?: string[]; typeOf?: string }> = {
  "Option.Some": { module: "Option", guard: "isSome", values: ["value"] }, "Option.None": { module: "Option", guard: "isNone" },
  "Exit.Success": { module: "Exit", guard: "isSuccess", values: ["value"] }, "Exit.Failure": { module: "Exit", guard: "isFailure", values: ["cause"] },
  "Result.Success": { module: "Result", guard: "isSuccess", values: ["success"] }, "Result.Failure": { module: "Result", guard: "isFailure", values: ["failure"] },
  String: { typeOf: "string" }, Number: { typeOf: "number" }, Boolean: { typeOf: "boolean" }, BigInt: { typeOf: "bigint" }, Symbol: { typeOf: "symbol" },
}

export interface Ctx {
  cache: string
  inline: boolean
  narrow?: boolean
  coverage?: boolean
  uncovered?: boolean
  bound: Set<string>
  /** Temporaries an is function declares in its body (inlineLocals). */
  locals?: Decl[]
}

/** What compilation needs of the source: token texts and the shared temporary counter. */
export interface Source {
  readonly tokens: readonly Token[]
  readonly text: string
  next(prefix: string): string
  /** Records a temporary named without the counter ($matchKey3Source). */
  temp(name: string): string
  /** The text of an identifier expression (name or this, then .name and literal [i]), or undefined. */
  clone(span: Span): string | undefined
  isKind(span: Span, kind: string): boolean
  /** The `$tag` parameter name of a tag test. */
  tagName(): string
}

export class Compiler {
  /** Let statements hoisted out of inline tests, in order (the parser's reparseList). */
  hoists: Decl[] = []
  readonly src: Source
  constructor(src: Source) { this.src = src }

  hoist(decl: Decl): X {
    if (decl.value === undefined) { this.hoists.push(decl); return "true" }
    this.hoists.push({ keyword: "let", name: decl.name, temp: decl.temp, type: decl.type })
    return paren(bin(paren(bin(decl.name, "=", decl.value)), ",", "true"))
  }

  /** x with its source spans as unmapped copies (the printer's patternText). */
  plain(x: X): X {
    if (typeof x === "string") return x
    if (Array.isArray(x)) return (x as readonly X[]).map(y => this.plain(y))
    const o = x as { src?: Span; read?: string; x?: X }
    if (o.read) return { read: o.read, x: this.plain(o.x!) }
    return o.src ? this.src.text.slice(o.src.start, o.src.end) : x
  }

  cacheCall(ctx: Ctx, method: string, ...args: X[]): X { return call(prop(ctx.cache, method), ...args) }

  /** subjectReads: how many times compilePattern reads the subject of pat outside inline patterns. */
  reads(pat: Pattern): number {
    const part = (p: Pattern): number => Math.min(this.reads(p), 1)
    const inline = (p: Pattern): number => ["object", "array", "variant", "extractor"].includes(p.kind) ? Math.max(this.reads(p), 2) : this.reads(p)
    if (pat.code === 4705) return 1
    let n = 0
    switch (pat.kind) {
      case "relation": return admitted(pat.operator!) ? 2 : 1
      case "literal": case "value": case "binding": return 1
      case "array": n = 2; for (const item of pat.items) n += part(item); break
      case "object": case "variant":
        n = pat.kind === "object" ? 2 : 1
        for (const c of pat.clauses) { if (pat.kind === "object" || !c.pattern) n++; if (c.pattern) n += part(c.pattern) }
        for (const item of pat.items) n += this.reads(item)
        break
      case "extractor": n = 1; if (BUILTINS[this.dotted(pat.expr!)]) for (const item of pat.items) n += part(item); break
      case "and": for (const item of pat.items) n += this.reads(item); break
      case "or": case "not": for (const item of pat.items) n += inline(item); break
    }
    if (pat.rest) n += part(pat.rest)
    return n
  }

  dotted(span: Span): string {
    const t = this.src.tokens
    if (span.first === span.last && t[span.first].kind !== undefined) return t[span.first].text
    if (span.last === span.first + 2 && t[span.first + 1].text === ".") return `${t[span.first].text}.${t[span.last].text}`
    return ""
  }

  enter(path: Path, pat: Pattern, steps: Step[], ctx: Ctx): Path {
    if (this.reads(pat) < 2 || ctx.inline && path().chain) return path
    const name = this.src.next("$match"), value = path()
    steps.push({ decl: { keyword: "const", name, value: value.x, temp: true, capture: value.id ? name : undefined } })
    return () => ({ x: value.id ? { read: name, x: this.plain(value.x) } : name, ident: true, id: true, chain: true, temp: name, subject: value.id ? this.plain(value.x) : undefined })
  }

  /** $is(matcher, subject), or the built-in test vibelangmapper writes for String or Option.None. */
  matcherTest(expr: Span, path: Path): X {
    const builtin = BUILTINS[this.dotted(expr)]
    const subject = path()
    if (builtin?.typeOf) return ["typeof ", subject.subject ?? this.plain(subject.x), ` === ${jsonString(builtin.typeOf)}`]
    if (builtin?.guard) return [{ module: builtin.module! }, `.${builtin.guard}(`, subject.x, ")"]
    return call(helper("$is"), { src: expr }, subject.x)
  }

  extraction(expr: Span, path: Path): X {
    const builtin = BUILTINS[this.dotted(expr)]
    const subject = path().x
    if (builtin?.guard) return ["(", { module: builtin.module! }, `.${builtin.guard}(`, subject, ") ? [", ...(builtin.values ?? []).flatMap((v, i) => [i ? ", " : "", subject, `.${v}`]), "] : false)"]
    const t = this.src.text.slice(expr.start, expr.end)
    const global = this.src.isKind(expr, "regex") && t.slice(t.lastIndexOf("/") + 1).includes("g")
    return [helper("$extract"), global ? "<\"g\">" : "", "(", { src: expr }, ", ", subject, ")"]
  }

  error(code: number, detail = ""): X { return call(helper("$patternError"), String(code), ...detail ? [jsonString(detail)] : []) }

  /** inlinePattern: pat as one boolean expression. */
  inline(pat: Pattern, path: Path, ctx: Ctx): X {
    const inner: Ctx = { ...ctx, inline: true }
    const mark = this.hoists.length
    const steps: Step[] = []
    if (this.reads(pat) >= 2) {
      const original = path()
      if (!original.chain) path = this.enter(() => original, pat, steps, inner)
    }
    this.compile(pat, path, steps, inner)
    const tests: X[] = steps.flatMap(s => s.decl ? [this.hoist(s.decl)] : s.test !== undefined ? [s.test] : [])
    if (ctx.locals) {
      const moved = this.hoists.splice(mark)
      for (const h of moved) (h.temp ? ctx.locals : this.hoists).push(h)
    }
    return tests.length ? join(tests, "&&") : "true"
  }

  compile(pat: Pattern, path: Path, steps: Step[], ctx: Ctx): void {
    const start = steps.length
    const covered = ctx.coverage && coverage(pat).kind !== "or" && hasCoverageCombinator(pat)
    this.compileInner(pat, path, steps, ctx)
    if (covered && ctx.uncovered && !steps.slice(start).some(s => s.test !== undefined)) steps.push({ test: "0 === 0" })
  }

  private compileInner(pat: Pattern, path: Path, steps: Step[], ctx: Ctx): void {
    const test = (t: X): void => { steps.push({ test: t }) }
    if (pat.code === 4705) { test(this.error(4705)); return }
    switch (pat.kind) {
      case "invalid": if (pat.code) test(this.error(pat.code, pat.detail)); return
      case "literal": {
        const p = path()
        const tok = this.src.tokens[pat.expr!.first]
        if (signedZero(this.src.tokens, pat.expr!)) test(call("$global.Object.is", p.x, { src: pat.expr! }))
        else if (p.tagOf && pat.expr!.first === pat.expr!.last && tok.text[0] !== "`" && (tok.text[0] === "\"" || tok.text[0] === "'")) test(this.tagTest(p.tagOf, pat.expr!))
        else test(bin(p.x, "===", { src: pat.expr! }))
        return
      }
      case "value":
        if (pat.expr!.first === pat.expr!.last && this.src.tokens[pat.expr!.first].text === "undefined") test(bin(path().x, "===", { src: pat.expr! }))
        else test(this.matcherTest(pat.expr!, path))
        return
      case "binding": {
        if (!pat.name) return
        if (ctx.inline) { test(this.inlineBinding(pat, path, ctx)); return }
        let value: X = path().x, keyword: "const" | "let" = pat.bind === "const" ? "const" : "let"
        if (pat.bind === "var") value = paren(bin(this.error(107), ",", value)), keyword = "let"
        steps.push({ decl: { keyword, name: { src: tokSpan(this.src.tokens, pat.name) }, value, temp: false } })
        return
      }
      case "guard": test(paren({ src: pat.expr! })); return
      case "relation": test(this.relation(pat, path)); return
      case "array": return this.array(pat, path, steps, ctx)
      case "object": case "variant": return this.object(pat, path, steps, ctx)
      case "extractor": {
        const name = this.src.next("$extracted")
        const decl: Decl = { keyword: "const", name, value: this.extraction(pat.expr!, path), temp: true }
        if (ctx.inline) test(this.hoist(decl))
        else steps.push({ decl })
        test(`${name} !== false`)
        return this.list(pat, i => () => read(`${name}[${i}]`), n => `${name}.slice(${n})`, `${name}.length`, steps, ctx)
      }
      case "and": {
        const outer = ctx.narrow
        ctx.narrow = true
        const first = steps.length
        for (const item of pat.items) this.compile(item, path, steps, ctx)
        if (!bindsBesideOneTest(pat.items)) markUncovered(steps, first, ctx)
        ctx.narrow = outer
        return
      }
      case "or": test(paren(join(pat.items.map(item => paren(this.inline(item, path, ctx))), "||"))); return
      case "not": {
        const first = steps.length
        test(["!", paren(this.inlineNot(pat.items[0], path, steps, ctx))])
        markUncovered(steps, first, ctx)
        return
      }
    }
  }

  tagTest(base: Read, literal: Span): X {
    const v = this.src.tagName()
    const subject = base.subject ?? base.x
    return [`((${v}: typeof `, subject, `): ${v} is `, helper("$TagMatch"), "<typeof ", subject, `, ${jsonString(literalValue(this.src.tokens[literal.first].text))}> => ${v}._tag === `, { src: literal }, ")(", subject, ")"]
  }

  inlineBinding(pat: Pattern, path: Path, ctx: Ctx): X {
    let value: X = path().x
    if (pat.bind === "var") value = paren(bin(this.error(107), ",", value))
    const key = `${pat.name!.text}/${pat.bind === "const" ? "const" : "let"}`
    const assign = this.hoist({ keyword: pat.bind === "const" ? "const" : "let", name: pat.name!.text, value, temp: false })
    if (ctx.bound.has(key)) this.hoists.pop()
    ctx.bound.add(key)
    return assign
  }

  inlineNot(pat: Pattern, path: Path, outer: Step[], ctx: Ctx): X {
    if (ctx.inline) return this.inline(pat, path, ctx)
    const steps: Step[] = []
    this.compile(pat, path, steps, ctx)
    const tests: X[] = []
    for (const s of steps) {
      if (s.decl) {
        const mark = this.hoists.length
        tests.push(this.hoist(s.decl))
        for (const d of this.hoists.splice(mark)) outer.push({ decl: d })
      } else tests.push(s.test!)
    }
    return tests.length ? join(tests, "&&") : "true"
  }

  relation(pat: Pattern, path: Path): X {
    const op = pat.operator!
    if (!admitted(op)) return paren(bin(path().x, op, { src: pat.expr! }))
    return paren(bin(call(helper("$relates"), jsonString(op), path().x), "&&", call(helper("$relation"), jsonString(op), path().x, { src: pat.expr! })))
  }

  array(pat: Pattern, path: Path, steps: Step[], ctx: Ctx): void {
    const test = (t: X): void => { steps.push({ test: t }) }
    test(this.cacheCall(ctx, "iterable", path().x))
    pat.items.forEach((item, i) => {
      const has = (): X => this.cacheCall(ctx, "has", path().x, String(i))
      const value: Path = () => read(this.cacheCall(ctx, "at", path().x, String(i)))
      if (item.kind === "elision") test(has())
      else if (!item.optional) { test(has()); this.compile(item, this.enter(value, item, steps, ctx), steps, ctx) }
      else test(paren(join([bin(has(), "===", "false"), paren(this.inline(item, value, ctx))], "||")))
    })
    if (pat.hasRest) {
      if (pat.rest) { const rest: Path = () => read(this.cacheCall(ctx, "rest", path().x, String(pat.items.length))); this.compile(pat.rest, this.enter(rest, pat.rest, steps, ctx), steps, ctx) }
    } else test(this.cacheCall(ctx, "end", path().x, String(pat.items.length)))
  }

  object(pat: Pattern, path: Path, steps: Step[], ctx: Ctx): void {
    const test = (t: X): void => { steps.push({ test: t }) }
    const names: (() => X)[] = []
    if (pat.kind === "variant") { test(this.matcherTest(pat.expr!, path)); names.push(() => "\"_tag\"") }
    else {
      const p = path().x
      test(paren(bin(bin(["typeof ", p], "===", "\"function\""), "||", bin(["typeof ", path().x], "===", "\"object\""))))
      test(bin(path().x, "!==", "null"))
    }
    for (let clause of pat.clauses) {
      clause = this.captureKey(clause, steps, ctx)
      if (!clause.optional && (pat.kind === "object" || !clause.pattern)) test(this.keyTest(path, clause))
      const c = clause
      names.push(() => c.computed ? c.keyText : c.keyKind === "number" ? c.keyText : jsonString(c.keyText))
      if (clause.optional) {
        if (clause.pattern) test(paren(join([["!", paren(this.keyTest(path, clause))], paren(this.inline(clause.pattern, this.propertyPath(path, clause), ctx))], "||")))
        continue
      }
      if (clause.pattern) this.compile(clause.pattern, this.enter(this.propertyPath(path, clause), clause.pattern, steps, ctx), steps, ctx)
    }
    for (const item of pat.items) this.compile(item, path, steps, ctx)
    if (pat.rest) {
      const restPath: Path = () => read(call(helper("$rest"), path().x, ["[", ...names.flatMap((n, i) => [i ? ", " : "", n()]), "]"]))
      this.compile(pat.rest, this.enter(restPath, pat.rest, steps, ctx), steps, ctx)
    }
  }

  keyTest(path: Path, clause: Clause): X {
    const left = clause.computed ? clause.keyText : clause.keyKind === "number" ? clause.keyText : jsonString(clause.keyText)
    return bin(left, "in", path().x)
  }

  propertyPath(base: Path, clause: Clause): Path {
    return () => {
      const b = base()
      if (!clause.computed && clause.keyKind === "ident") return { x: prop(b.x, clause.keyText), chain: b.chain, id: b.id, tagOf: clause.keyText === "_tag" && b.ident ? b : undefined }
      const index = clause.computed ? clause.keyText : clause.keyKind === "number" ? clause.keyText : jsonString(clause.keyText)
      return { x: [b.x, "[", index, "]"], chain: false, id: b.id && !clause.computed }
    }
  }

  /** capturePatternKey: a computed key is evaluated and converted once, into $matchKeyN. */
  captureKey(clause: Clause, steps: Step[], ctx: Ctx): Clause {
    if (!clause.computed) return clause
    const name = this.src.next("$matchKey")
    const cloned = this.src.clone(clause.key)
    const push = (decl: Decl): void => { if (ctx.inline) steps.push({ test: this.hoist(decl) }); else steps.push({ decl }) }
    let key: X = { src: clause.key }, type: X = cloned ? `typeof ${cloned}` : ""
    if (!cloned) {
      const raw = this.src.temp(`${name}Source`)
      push({ keyword: "const", name: raw, value: ["(([", { src: clause.key }, "] as const) satisfies unknown)"], temp: true })
      key = `${raw}[0]`
      type = `typeof ${raw}[0]`
    }
    const value: X = ["((", call(helper("$propertyKey"), key), " as unknown)", type ? [" as ", type] : "", ")"]
    push({ keyword: "const", name, value, temp: true, type: type || undefined })
    return { ...clause, keyText: name }
  }

  list(pat: Pattern, element: (i: number) => Path, remaining: (n: number) => X, length: X, steps: Step[], ctx: Ctx): void {
    let required = 0, optional = false
    pat.items.forEach((item, i) => { if (item.optional) optional = true; else required = i + 1 })
    const n = pat.items.length
    if (optional) {
      steps.push({ test: bin(length, ">=", String(required)) })
      if (!pat.hasRest) steps.push({ test: bin(length, "<=", String(n)) })
    } else steps.push({ test: bin(length, pat.hasRest ? ">=" : "===", String(n)) })
    pat.items.forEach((item, i) => {
      if (item.kind === "elision") return
      if (!item.optional) this.compile(item, element(i), steps, ctx)
      else steps.push({ test: paren(join([bin(length, "<=", String(i)), paren(this.inline(item, element(i), ctx))], "||")) })
    })
    if (pat.rest) this.compile(pat.rest, () => read(remaining(n)), steps, ctx)
  }
}

const admitted = (op: string): boolean => !["===", "!==", "==", "!=", "instanceof"].includes(op)

const tokSpan = (tokens: readonly Token[], t: Token): Span => { const i = tokens.indexOf(t); return { first: i, last: i, start: t.start, end: t.end } }

function literalValue(text: string): string {
  const body = text.slice(1, -1)
  if (!body.includes("\\")) return body
  try { return new Function(`return ${text}`)() as string } catch { return body }
}

function signedZero(tokens: readonly Token[], span: Span): boolean {
  if (span.last !== span.first + 1 || !["-", "+"].includes(tokens[span.first].text)) return false
  const text = tokens[span.last].text.toLowerCase().replace(/_/g, "")
  if (text.endsWith("n")) return false
  if (/^0[xob]/.test(text)) return /^0[xob]0*$/.test(text)
  return Number(text) === 0
}

export function coverage(pat: Pattern): Pattern {
  if (pat.kind !== "and") return pat
  let tested: Pattern | undefined, binding: Pattern | undefined
  for (let item of pat.items) {
    item = coverage(item)
    if (item.kind === "binding") binding = item
    else if (!tested) tested = item
    else return pat
  }
  return tested ?? binding ?? pat
}

export function hasCoverageCombinator(pat: Pattern | undefined): boolean {
  if (!pat) return false
  pat = coverage(pat)
  if (pat.kind === "and" || pat.kind === "not") return true
  return pat.items.some(hasCoverageCombinator) || pat.clauses.some(c => hasCoverageCombinator(c.pattern)) || hasCoverageCombinator(pat.rest)
}

function onlyBinds(pat: Pattern): boolean {
  pat = coverage(pat)
  if (pat.kind === "binding") return true
  if (pat.kind !== "object") return false
  return pat.clauses.every(c => !c.computed && (!c.pattern || c.pattern.kind === "binding")) && (!pat.rest || pat.rest.kind === "binding")
}

const bindsBesideOneTest = (items: readonly Pattern[]): boolean => items.filter(i => !onlyBinds(i)).length <= 1

function markUncovered(steps: Step[], first: number, ctx: Ctx): void {
  if (!ctx.uncovered) return
  for (let i = first; i < steps.length; i++) if (steps[i].test !== undefined) steps[i].test = paren(steps[i].test!)
}

export function usesIterator(pat: Pattern | undefined): boolean {
  return !!pat && (pat.kind === "array" || pat.items.some(usesIterator) || pat.clauses.some(c => usesIterator(c.pattern)) || usesIterator(pat.rest))
}
export function usesPropertyCache(pat: Pattern | undefined): boolean {
  return !!pat && (pat.clauses.length > 0 || pat.items.some(usesPropertyCache) || usesPropertyCache(pat.rest))
}
export const usesCache = (pat: Pattern | undefined): boolean => usesIterator(pat) || usesPropertyCache(pat)

export function hasBindings(pat: Pattern | undefined): boolean {
  if (!pat) return false
  if (pat.kind === "binding") return true
  return pat.items.some(hasBindings) || pat.clauses.some(c => hasBindings(c.pattern)) || hasBindings(pat.rest)
}

export { declText }
