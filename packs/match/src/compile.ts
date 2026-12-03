// Pattern compilation: the Go fork's compilePattern and helpers (internal/parser/vibelang_match.go), writing each
// test and declaration in the form vibelangmapper prints it (synth.go, captures.go).
import type { Token } from "vibelang-lang-mapper"
import type { Clause, Pattern, Span } from "./parse.ts"

/**
 * Printed text: synthesized strings, source spans (mapped verbatim), prelude helpers and modules, and the
 * capture of a temporary (`void expr;`) with the reads that print the captured expression instead of its name.
 */
export type X = string | { src: Span } | { helper: string } | { module: string } | { capture: string; x: X } | { read: string; x: X } | readonly X[]
/**
 * A subject or part of one as a pattern reads it. `ident`: an identifier (a temporary or a capture's read);
 * `id`: an identifier expression, which a $match const captures; `chain`: a name or a property path from one.
 */
export interface Read { x: X; chain: boolean; ident?: boolean; id?: boolean; subject?: X; tagOf?: Read }
export type Path = () => Read
/** `wrapped`: a hoisted assignment the printer writes in its own parentheses (computedPatternKeyAssignment). */
export interface Decl { keyword: string; name: X; value?: X; temp: boolean; type?: X; capture?: string; wrapped?: boolean }
export interface Step { test?: X; decl?: Decl }
/** `hoist`: the declarations become lets of a binding is's home, assigned by its tests (bind.ts). */
export interface Ctx { cache: string; inline: boolean; hoist?: boolean; narrow?: boolean; coverage?: boolean; uncovered?: boolean; bound: Set<string>; locals?: Decl[] }
/** What compilation needs of the file: its tokens and text, and the per-file temporaries. */
export interface Source { tokens: readonly Token[]; text: string; next(prefix: string): string; temp(name: string): string; clone(s: Span): string | undefined; tag(): string }

export const call = (callee: X, ...args: X[]): X => [callee, "(", ...args.flatMap((a, i) => i ? [", ", a] : [a]), ")"]
export const paren = (x: X): X => ["(", x, ")"]
const bin = (l: X, op: string, r: X): X => [l, ` ${op} `, r]
export const join = (tests: readonly X[], op: string): X => tests.slice(1).reduce<X>((acc, t) => bin(acc, op, t), tests[0])
export const decl = (d: Decl): X => d.capture ? { capture: d.capture, x: d.value! } : [d.keyword, " ", d.name, d.type ? [": ", d.type] : "", d.value !== undefined ? [" = ", d.value] : "", "; "]
/** Go's json.Marshal of a string: JSON with <, >, & and the line separators escaped. */
export const json = (s: string): string => JSON.stringify(s).replace(/[<>&\u2028\u2029]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`)
const key = (c: Clause): string => c.keyKind === "computed" || c.keyKind === "number" ? c.key : json(c.key)
const admitted = (op: string): boolean => !/^(===|!==|==|!=|instanceof)$/.test(op)

const BUILTINS: Record<string, [string, string, string[]] | string> = {
  "Option.Some": ["Option", "isSome", ["value"]], "Option.None": ["Option", "isNone", []], "Exit.Success": ["Exit", "isSuccess", ["value"]],
  "Exit.Failure": ["Exit", "isFailure", ["cause"]], "Result.Success": ["Result", "isSuccess", ["success"]], "Result.Failure": ["Result", "isFailure", ["failure"]],
  String: "string", Number: "number", Boolean: "boolean", BigInt: "bigint", Symbol: "symbol",
}

export class Compiler {
  /** Let statements hoisted out of inline tests, in order (the parser's reparseList). */
  hoists: Decl[] = []
  src: Source
  constructor(src: Source) { this.src = src }

  hoist(d: Decl): X {
    this.hoists.push(d.value === undefined ? d : { keyword: "let", name: d.name, temp: d.temp, type: d.type })
    if (d.value === undefined) return "true"
    const assign = paren(bin(d.name, "=", d.value))
    return paren(bin(d.wrapped ? paren(assign) : assign, ",", "true"))
  }
  /** x with its source spans as unmapped copies (the printer's patternText). */
  plain(x: X): X {
    if (typeof x === "string") return x
    if (Array.isArray(x)) return x.map(y => this.plain(y))
    const o = x as { src?: Span; read?: string; x?: X }
    return o.read ? { read: o.read, x: this.plain(o.x!) } : o.src ? this.src.text.slice(o.src.start, o.src.end) : x
  }
  error(code: number, detail = ""): X { return call({ helper: "$patternError" }, String(code), ...detail ? [json(detail)] : []) }
  builtin(s: Span): [string, string, string[]] | string | undefined {
    const t = this.src.tokens, name = s.first === s.last ? t[s.first].text : s.last === s.first + 2 && t[s.first + 1].text === "." ? `${t[s.first].text}.${t[s.last].text}` : ""
    return Object.hasOwn(BUILTINS, name) ? BUILTINS[name] : undefined
  }

  /** subjectReads: how many times compile reads the subject of pat outside inline patterns. */
  reads(p: Pattern): number {
    const part = (q: Pattern): number => Math.min(this.reads(q), 1)
    if (p.code === 4705) return 1
    let n = 0
    switch (p.kind) {
      case "relation": return admitted(p.operator!) ? 2 : 1
      case "literal": case "value": case "binding": return 1
      case "array": n = 2; for (const q of p.items) n += part(q); break
      case "object": case "variant":
        n = p.kind === "object" ? 2 : 1
        for (const c of p.clauses) n += Number(p.kind === "object" || !c.pattern) + (c.pattern ? part(c.pattern) : 0)
        for (const q of p.items) n += this.reads(q)
        break
      case "extractor": n = 1; if (this.builtin(p.expr!)) for (const q of p.items) n += part(q); break
      case "and": for (const q of p.items) n += this.reads(q); break
      case "or": case "not": for (const q of p.items) n += /^(object|array|variant|extractor)$/.test(q.kind) ? Math.max(this.reads(q), 2) : this.reads(q)
    }
    return n + (p.rest ? part(p.rest) : 0)
  }

  /** enterSubject: a part read more than once is read once into a $match const (a capture when it can be). */
  enter(path: Path, p: Pattern, steps: Step[], ctx: Ctx): Path {
    if (this.reads(p) < 2 || ctx.inline && path().chain) return path
    const name = this.src.next("$match"), v = path(), id = v.id ? name : undefined
    steps.push({ decl: { keyword: "const", name, value: v.x, temp: true, capture: id } })
    return () => ({ x: id ? { read: name, x: this.plain(v.x) } : name, ident: true, id: true, chain: true, subject: id && this.plain(v.x) })
  }

  /** $is(matcher, subject), or the test vibelangmapper writes for a built-in matcher such as String or Option.None. */
  matcher(expr: Span, path: Path): X {
    const b = this.builtin(expr), s = path()
    if (typeof b === "string") return ["typeof ", s.subject ?? this.plain(s.x), ` === ${json(b)}`]
    return b ? [{ module: b[0] }, `.${b[1]}(`, s.x, ")"] : call({ helper: "$is" }, { src: expr }, s.x)
  }

  inline(p: Pattern, path: Path, ctx: Ctx): X {
    const inner: Ctx = { ...ctx, inline: true }, mark = this.hoists.length, steps: Step[] = []
    const original = this.reads(p) >= 2 ? path() : undefined
    if (original && !original.chain) path = this.enter(() => original, p, steps, inner)
    this.compile(p, path, steps, inner)
    const tests = steps.flatMap(s => s.decl ? [this.hoist(s.decl)] : s.test !== undefined ? [s.test] : [])
    if (ctx.locals) for (const h of this.hoists.splice(mark)) (h.temp ? ctx.locals : this.hoists).push(h)
    return tests.length ? join(tests, "&&") : "true"
  }

  compile(p: Pattern, path: Path, steps: Step[], ctx: Ctx): void {
    const start = steps.length
    this.step(p, path, steps, ctx)
    if (ctx.coverage && ctx.uncovered && coverage(p).kind !== "or" && combinator(p) && !steps.slice(start).some(s => s.test !== undefined)) steps.push({ test: "0 === 0" })
  }

  private step(p: Pattern, path: Path, steps: Step[], ctx: Ctx): void {
    const test = (t: X): void => { steps.push({ test: t }) }
    if (p.code === 4705) return test(this.error(4705))
    const tokens = this.src.tokens, e = p.expr!
    switch (p.kind) {
      case "invalid": return test(this.error(p.code!, p.detail))
      case "literal": {
        const r = path(), t = tokens[e.first].text
        if (e.last === e.first + 1 && /^[-+]/.test(t) && zero(tokens[e.last].text)) return test(call("$global.Object.is", r.x, { src: e }))
        if (r.tagOf && e.first === e.last && /^['"]/.test(t)) return test(this.tag(r.tagOf, e))
        return test(bin(r.x, "===", { src: e }))
      }
      case "value": return test(e.first === e.last && tokens[e.first].text === "undefined" ? bin(path().x, "===", { src: e }) : this.matcher(e, path))
      case "binding": {
        if (!p.name) return
        if (ctx.inline) return test(this.binding(p, path, ctx))
        const value = path().x
        steps.push({ decl: { keyword: p.bind === "const" ? "const" : "let", name: { src: span(tokens, p.name) }, value: p.bind === "var" ? paren(bin(this.error(107), ",", value)) : value, temp: false } })
        return
      }
      case "guard": return test(paren({ src: e }))
      case "relation": {
        const op = p.operator!, operand: X = p.expr ? { src: e } : ""
        return test(admitted(op) ? paren(bin(call({ helper: "$relates" }, json(op), path().x), "&&", call({ helper: "$relation" }, json(op), path().x, operand))) : paren(bin(path().x, op, operand)))
      }
      case "array": {
        const c = (m: string, ...args: X[]): X => call([ctx.cache, ".", m], path().x, ...args)
        test(c("iterable"))
        p.items.forEach((item, i) => {
          const value: Path = () => ({ x: c("at", String(i)), chain: false })
          if (item.kind === "elision") test(c("has", String(i)))
          else if (!item.optional) { test(c("has", String(i))); this.compile(item, this.enter(value, item, steps, ctx), steps, ctx) }
          else test(paren(join([bin(c("has", String(i)), "===", "false"), paren(this.inline(item, value, ctx))], "||")))
        })
        if (p.rest) { const rest: Path = () => ({ x: c("rest", String(p.items.length)), chain: false }); this.compile(p.rest, this.enter(rest, p.rest, steps, ctx), steps, ctx) }
        else if (!p.hasRest) test(c("end", String(p.items.length)))
        return
      }
      case "object": case "variant": return this.object(p, path, steps, ctx)
      case "extractor": {
        const name = this.src.next("$extracted"), b = this.builtin(e), s = path().x
        const value: X = Array.isArray(b) ? ["(", { module: b[0] }, `.${b[1]}(`, s, ") ? [", ...b[2].flatMap((v, i) => [i ? ", " : "", s, `.${v}`]), "] : false)"]
          : [{ helper: "$extract" }, /^\/.*\/\w*g\w*$/s.test(this.src.text.slice(e.start, e.end)) ? "<\"g\">" : "", "(", { src: e }, ", ", s, ")"]
        const d: Decl = { keyword: "const", name, value, temp: true }
        if (ctx.inline) test(this.hoist(d)); else steps.push({ decl: d })
        test(`${name} !== false`)
        return this.list(p, name, steps, ctx)
      }
      case "and": {
        const outer = ctx.narrow, first = steps.length
        ctx.narrow = true
        for (const item of p.items) this.compile(item, path, steps, ctx)
        if (p.items.filter(i => !onlyBinds(i)).length > 1) uncover(steps, first, ctx)
        ctx.narrow = outer
        return
      }
      case "or": return test(paren(join(p.items.map(item => paren(this.inline(item, path, ctx))), "||")))
      case "not": {
        const first = steps.length
        test(["!", paren(this.not(p.items[0], path, steps, ctx))])
        return uncover(steps, first, ctx)
      }
    }
  }

  /** A `_tag === "A"` test kept as a type predicate (synth.go tagTest): stock TypeScript narrows singleton classes. */
  tag(base: Read, literal: Span): X {
    const v = this.src.tag(), s = base.subject ?? base.x, t = this.src.tokens[literal.first].text
    let value = t.slice(1, -1)
    try { value = new Function(`return ${t}`)() as string } catch { /* the literal as written */ }
    return [`((${v}: typeof `, s, `): ${v} is `, { helper: "$TagMatch" }, "<typeof ", s, `, ${json(value)}> => ${v}._tag === `, { src: literal }, ")(", s, ")"]
  }

  /** A binding inside or, not or an is: a let in the pattern's home and the test that assigns it. */
  binding(p: Pattern, path: Path, ctx: Ctx): X {
    const value = p.bind === "var" ? paren(bin(this.error(107), ",", path().x)) : path().x, id = `${p.name!.text}/${p.bind === "const" ? "const" : "let"}`
    const assign = this.hoist({ keyword: "let", name: p.name!.text, value, temp: false })
    if (ctx.bound.has(id)) this.hoists.pop()
    ctx.bound.add(id)
    return assign
  }

  /** inlineNotPattern: negation keeps its initializations in its test and its declarations in the arm. */
  not(p: Pattern, path: Path, outer: Step[], ctx: Ctx): X {
    if (ctx.inline) return this.inline(p, path, ctx)
    const steps: Step[] = [], tests: X[] = []
    this.compile(p, path, steps, ctx)
    for (const s of steps) {
      if (!s.decl) { tests.push(s.test!); continue }
      const mark = this.hoists.length
      tests.push(this.hoist(s.decl))
      for (const d of this.hoists.splice(mark)) outer.push({ decl: d })
    }
    return tests.length ? join(tests, "&&") : "true"
  }

  object(p: Pattern, path: Path, steps: Step[], ctx: Ctx): void {
    const test = (t: X): void => { steps.push({ test: t }) }
    const names: string[] = []
    if (p.kind === "variant") { test(this.matcher(p.expr!, path)); names.push("\"_tag\"") }
    else {
      test(paren(bin(bin(["typeof ", path().x], "===", "\"function\""), "||", bin(["typeof ", path().x], "===", "\"object\""))))
      test(bin(path().x, "!==", "null"))
    }
    for (let c of p.clauses) {
      c = this.key(c, steps, ctx)
      const has = (): X => bin(key(c), "in", path().x), part: Path = () => {
        const b = path()
        if (c.keyKind === "ident") return { x: [b.x, ".", c.key], chain: b.chain, id: b.id, tagOf: c.key === "_tag" && b.ident ? b : undefined }
        return { x: [b.x, "[", key(c), "]"], chain: false, id: b.id && c.keyKind !== "computed" }
      }
      if (!c.optional && (p.kind === "object" || !c.pattern)) test(has())
      names.push(key(c))
      if (c.optional) { if (c.pattern) test(paren(join([["!", paren(has())], paren(this.inline(c.pattern, part, ctx))], "||"))) }
      else if (c.pattern) this.compile(c.pattern, this.enter(part, c.pattern, steps, ctx), steps, ctx)
    }
    for (const item of p.items) this.compile(item, path, steps, ctx)
    if (p.rest) {
      const rest: Path = () => ({ x: call({ helper: "$rest" }, path().x, `[${names.join(", ")}]`), chain: false })
      this.compile(p.rest, this.enter(rest, p.rest, steps, ctx), steps, ctx)
    }
  }

  /** capturePatternKey: a computed key is evaluated and converted once, into $matchKeyN. */
  key(c: Clause, steps: Step[], ctx: Ctx): Clause {
    if (c.keyKind !== "computed") return c
    const name = this.src.next("$matchKey"), cloned = this.src.clone(c.span)
    const push = (d: Decl): void => { if (ctx.inline) steps.push({ test: this.hoist(d) }); else steps.push({ decl: d }) }
    let k: X = { src: c.span }, type = `typeof ${cloned}`
    if (!cloned) {
      const raw = this.src.temp(`${name}Source`)
      push({ keyword: "const", name: raw, value: ["(([", { src: c.span }, "] as const) satisfies unknown)"], temp: true })
      k = `${raw}[0]`
      type = `typeof ${raw}[0]`
    }
    // A hoisted key keeps its source's literal type in a readonly tuple, as the checking rendering writes it.
    if (ctx.hoist) { push({ keyword: "const", name, value: ["[", k, "] as const"], temp: true, wrapped: true }); return { ...c, key: `${name}[0]` } }
    push({ keyword: "const", name, value: ["((", call({ helper: "$propertyKey" }, k), ` as unknown) as ${type})`], temp: true, type })
    return { ...c, key: name }
  }

  /** compileList for an extractor's values: the length tests, each item, and the rest. */
  list(p: Pattern, name: string, steps: Step[], ctx: Ctx): void {
    let required = 0, optional = false
    p.items.forEach((item, i) => { if (item.optional) optional = true; else required = i + 1 })
    const n = p.items.length, length = `${name}.length`
    if (optional) steps.push({ test: `${length} >= ${required}` }, ...p.hasRest ? [] : [{ test: `${length} <= ${n}` }])
    else steps.push({ test: `${length} ${p.hasRest ? ">=" : "==="} ${n}` })
    p.items.forEach((item, i) => {
      const element: Path = () => ({ x: `${name}[${i}]`, chain: false })
      if (item.kind === "elision") return
      if (!item.optional) this.compile(item, element, steps, ctx)
      else steps.push({ test: paren(join([`${length} <= ${i}`, paren(this.inline(item, element, ctx))], "||")) })
    })
    if (p.rest) this.compile(p.rest, () => ({ x: `${name}.slice(${n})`, chain: false }), steps, ctx)
  }
}

const span = (tokens: readonly Token[], t: Token): Span => { const i = tokens.indexOf(t); return { first: i, last: i, start: t.start, end: t.end } }

/** A number literal of value zero (IsSignedNumberZero, after its sign); a bigint has no negative zero. */
function zero(text: string): boolean {
  const t = text.toLowerCase().replace(/_/g, "")
  return !t.endsWith("n") && (/^0[xob]/.test(t) ? /^0[xob]0*$/.test(t) : Number(t) === 0)
}

/** coveragePattern: a conjunction without its irrefutable captures. */
function coverage(p: Pattern): Pattern {
  if (p.kind !== "and") return p
  let tested: Pattern | undefined, binding: Pattern | undefined
  for (let item of p.items) {
    item = coverage(item)
    if (item.kind === "binding") binding = item
    else if (tested) return p
    else tested = item
  }
  return tested ?? binding ?? p
}
function combinator(p?: Pattern): boolean {
  if (!p) return false
  p = coverage(p)
  return p.kind === "and" || p.kind === "not" || p.items.some(combinator) || p.clauses.some(c => combinator(c.pattern)) || combinator(p.rest)
}
function onlyBinds(p: Pattern): boolean {
  p = coverage(p)
  return p.kind === "binding" || p.kind === "object" && p.clauses.every(c => c.keyKind !== "computed" && (!c.pattern || c.pattern.kind === "binding")) && (!p.rest || p.rest.kind === "binding")
}
/** markUncovered: in a match without a default arm, refutable and/not tests stand in their own parentheses. */
function uncover(steps: Step[], first: number, ctx: Ctx): void {
  if (ctx.uncovered) for (let i = first; i < steps.length; i++) if (steps[i].test !== undefined) steps[i].test = paren(steps[i].test!)
}

const some = (p: Pattern | undefined, f: (p: Pattern) => boolean): boolean => !!p && (f(p) || p.items.some(q => some(q, f)) || p.clauses.some(c => some(c.pattern, f)) || some(p.rest, f))
/** patternUsesCache: an array pattern, or an object pattern's property reads. */
export const usesCache = (p?: Pattern): boolean => some(p, q => q.kind === "array" || q.clauses.length > 0)
export const hasBindings = (p?: Pattern): boolean => some(p, q => q.kind === "binding")
