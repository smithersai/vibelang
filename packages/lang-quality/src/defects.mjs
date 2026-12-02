// Seeded defects (10.10). evaluate() mirrors evaluatePredicate, which may not be imported here (4.1).
import { parse } from "vibelang-lang"
import { runs } from "vibelang-lang/scan"
import { KINDS, mutateProgram, sampleProgram } from "./sample.mjs"

const U = Symbol("unknown"), AB = Symbol("absent"), CMP = ["equals", "notEquals", "gt", "gte", "lt", "lte"]
const and3 = (xs) => (xs.includes(false) ? false : xs.includes(U) ? U : true), or3 = (xs) => (xs.includes(true) ? true : xs.includes(U) ? U : false)
const num = (x) => typeof x === "number" || typeof x === "bigint"
const same = (a, b) => (num(a) && num(b) ? a == b : JSON.stringify(a) === JSON.stringify(b))
const sc = (x) => (x?.get ? x.name : x)
const walk = (v, path) => path.split(".").reduce((v, s) => (v === U || v === AB ? v : v?.get ? v.get(s) : v && typeof v === "object" && s in v ? v[s] : AB), v)
const texts = (v) => (typeof v === "string" ? [v] : Object.values(v ?? {}).flatMap(texts))
const fieldOf = (L, d, n) => L.forms.find((f) => f.id === d.form)?.fields.find((f) => f.name === n)

function nodes(L, program) {
  const nf = L.definition.nameField ?? "name", by = new Map()
  for (const d of program.declarations) if (!by.has(d.name)) by.set(d.name, d)
  const node = (d, fields = d.fields) => ({ name: d.name, get: (k, s = fields[k], f = fieldOf(L, d, k)) => k === nf ? d.name : !s ? AB : s.state === "literal" ? s.value
    : s.state === "absent" ? (f?.required ? U : AB) : s.state === "inline" ? node(d, s.fields) : s.state === "records" ? s.records.map((r) => ({ get: (x) => r[x]?.value ?? AB }))
    : s.state !== "ref" ? U : ((l) => (f?.list ? l : l[0]))(s.names.map((n) => (by.has(n) ? node(by.get(n)) : U))) })
  return (name) => by.has(name) && node(by.get(name))
}

export function evaluate(p, res) {
  if (p.all || p.any) return (p.all ? and3 : or3)((p.all ?? p.any).map((q) => evaluate(q, res)))
  if (p.not) return ((x) => (x === U ? U : !x))(evaluate(p.not, res))
  const v = res(p.path)
  if ("exists" in p) return v === U ? U : (v !== AB) === p.exists
  if (v === U || v === AB) return v === U ? U : "notEquals" in p
  for (const op of CMP.filter((o) => o in p)) {
    const o = p[op]?.path !== undefined ? res(p[op].path) : p[op], a = sc(v), b = sc(o)
    if (o === U || o === AB) return o === U ? U : op === "notEquals"
    return op === "equals" ? same(a, b) : op === "notEquals" ? !same(a, b) : !num(a) || !num(b) ? false : op === "gt" ? a > b : op === "gte" ? a >= b : op === "lt" ? a < b : a <= b
  }
  if ("in" in p) return p.in.some((x) => same(x, sc(v)))
  if ("matches" in p) return typeof v === "string" && new RegExp(p.matches).test(v)
  if (!Array.isArray(v)) return false
  if ("includes" in p) return v.some((x) => x !== U && same(sc(x), p.includes)) || (v.includes(U) ? U : false)
  if ("count" in p) return ((n, c) => (c.equals ?? n) === n && n >= (c.gte ?? n) && n <= (c.lte ?? n))(v.length, p.count)
  return (p.some ? or3 : and3)(v.map((x) => (x === U ? U : evaluate(p.some ?? p.every, (path) => walk(x, path)))))
}

export function verdicts(L, program) {
  const node = nodes(L, program), out = []
  for (const d of program.declarations) for (const rule of L.rules.filter((r) => r.on === d.type)) {
    const res = (path) => walk(node(d.name), path), when = rule.when ? evaluate(rule.when, res) : true, v = evaluate(rule.require, res)
    out.push({ rule, name: d.name, v: when === false ? "skip" : when === U && v !== true ? U : v })
  }
  return out
}
const falses = (L, program) => verdicts(L, program).filter((x) => x.v === false)

function editor(L, source) {
  const st = { program: parse(L, source) }, src = () => st.program.source
  const quoted = texts(L.definition).flatMap((t) => runs(t).filter((x) => /^(string|template)$/.test(x.kind)).map((x) => t.slice(x.start + 1, x.end - 1)))
  const set = (text) => ((st.program = parse(L, text)), !st.program.diagnostics.length)
  const decl = (name) => st.program.declarations.find((d) => d.name === name)
  const lineOf = (at) => [src().lastIndexOf("\n", at - 1) + 1, src().indexOf("\n", at) + 1 || src().length]
  const splice = (a, b, text) => set(src().slice(0, a) + text + src().slice(b))
  const render = (f, v) => (Array.isArray(v) ? v.map((x) => render(f, x)).join(", ") : f.kind === "string" ? JSON.stringify(v) : String(v))
  const stmts = (name, f) => decl(name).statements.filter((s) => s.field === f.name)
  const addLine = (name, text) => ((at) => splice(at, at, `  ${text}\n`))(lineOf(decl(name).body.end - 1)[0])
  const setField = (name, f, v) => {
    const s = stmts(name, f)[0], spans = s?.values.length ? s.values : decl(name).fields[f.name]?.spans ?? []
    return spans.length ? splice(spans[0].start, spans.at(-1).end, render(f, v)) : !!decl(name).body && f.keys.length > 0 && addLine(name, `${f.keys[0]} ${render(f, v)}`)
  }
  const drop = (name, f) => !f.required && stmts(name, f).reverse().every((s) => splice(...lineOf(s.start), "")) && !stmts(name, f).length
  const words = (f) => f.words ?? L.enums[f.type] ?? (f.kind === "boolean" ? [true, false] : null)
  const valueFor = (f, p, want) => {
    const w = words(f), lit = CMP.map((o) => p[o]).find((x) => x !== undefined && typeof x !== "object") ?? p.includes ?? p.in?.[0], n = Number(lit), d = f.kind === "int" ? 1 : 0.5
    if ("matches" in p) return ((re) => (want ? quoted.find((x) => re.test(x)) : ["x", "", "0"].find((x) => !re.test(x))))(new RegExp(p.matches))
    if ("includes" in p) return [want ? p.includes : (w ?? ["x"]).find((x) => x !== p.includes)]
    if (!("equals" in p || "notEquals" in p || "in" in p)) {
      const up = "gt" in p || "gte" in p, strict = "lt" in p || "gt" in p
      return want ? n + (strict ? (up ? d : -d) : 0) : strict ? n : n + (up ? -d : d)
    }
    return want === !("notEquals" in p) ? lit : w?.find((x) => !same(x, lit)) ?? (f.kind === "string" ? `${lit}x` : num(lit) ? n + 1 : "x")
  }
  // A ref names an earlier declaration (TS2448 otherwise); `lift` moves a later one up when that is safe.
  const earlier = (x, to) => decl(x)?.end <= decl(to).start
  const movable = (x, to) => st.program.declarations.every((y) => y.start < decl(to).start || y === x || !new RegExp(`\\b${y.name}\\b`).test(src().slice(x.start, x.end)))
  const lift = (x, to, t = src(), a = lineOf(x.start)[0], b = lineOf(x.end - 1)[1], at = lineOf(decl(to).start)[0]) => earlier(x.name, to) || set(t.slice(0, at) + t.slice(a, b) + "\n" + t.slice(at, a) + t.slice(b + (t[b] === "\n")))
  const reach = (name, path) => {
    const steps = path.split(".")
    for (const step of steps.slice(0, -1)) {
      const f = fieldOf(L, decl(name), step), s = decl(name).fields[step], xs = st.program.declarations.filter((x) => x.type === f?.type && x.name !== name)
      if (!f || f.list) return
      let next = s?.state === "ref" && earlier(s.names[0], name) && s.names[0], x = xs.find((x) => earlier(x.name, name)) ?? xs.find((x) => movable(x, name))
      if (!next && !(x && lift(x, name) && setField(name, f, (next = x.name)))) return
      name = next
    }
    return { name, f: fieldOf(L, decl(name), steps.at(-1)) }
  }
  const verdict = (name, p) => evaluate(p, (path) => walk(nodes(L, st.program)(name), path))
  const force = (name, p, want) => {
    if (verdict(name, p) === want) return true
    if (p.not) return force(name, p.not, !want)
    if (p.all || p.any) return !!p.all === want ? (p.all ?? p.any).every((q) => force(name, q, want)) : (p.all ?? p.any).some((q) => force(name, q, want))
    const { name: at, f } = reach(name, p.path) ?? {}
    if (!f) return false
    if ("exists" in p) return p.exists !== want ? drop(at, f) : f.kind !== "pattern" && setField(at, f, f.list ? [words(f)?.[0] ?? "x"] : words(f)?.[0] ?? (f.kind === "string" ? "x" : 1))
    if (!p.some && !p.every) return setField(at, f, valueFor(f, p, want))
    if (want === !!p.every) return drop(at, f) && verdict(name, p) === want
    const flat = (q) => (q.path ? [q] : (q.all ?? q.any ?? []).flatMap(flat)), leaves = flat(p.some ?? p.every)
    const part = (x) => {
      if (x.lit !== undefined) return x.lit
      const leaf = leaves.find((q) => q.path === x.name), w = Array.isArray(x.type) ? x.type : L.enums[x.type], pf = { kind: w ? "enum" : x.type === "string" ? "string" : "number", words: w }
      return render(pf, leaf ? valueFor(pf, leaf, want) : w?.[0] ?? (x.type === "word" || x.type === "string" ? "x" : 1))
    }
    return f.kind === "pattern" && addLine(at, [f.keys[0], ...f.definition.pattern.filter((x) => !x.optional).map(part)].filter(Boolean).join(" ")) && verdict(name, p) === want
  }
  const hold = (r, name, want = true) => (!r.when || force(name, r.when, true)) && force(name, r.require, want)
  return { st, hold }
}

function clean(L, seed, target, declarations = 4) {
  const e = editor(L, sampleProgram(L, { seed, declarations }).source), subject = target && e.st.program.declarations.find((d) => d.type === target.on)?.name
  if (target && !(subject && e.hold(target, subject))) return
  for (let round = 0; round < 8; round++) for (const x of falses(L, e.st.program)) if (!e.hold(x.rule, x.name)) return
  return !falses(L, e.st.program).length && !e.st.program.diagnostics.length && { e, subject }
}

export function cleanProgram(L, seed, declarations) {
  for (let s = seed; s < seed + 50; s++) { const c = clean(L, s, undefined, declarations); if (c) return c.e.st.program.source }
}

function ruleDefect(L, rule, seed) {
  for (let s = seed; s < seed + 60; s++) {
    const c = clean(L, s, rule)
    if (!c) continue
    const { e, subject } = c, base = e.st.program.source, bad = e.hold(rule, subject, false) && falses(L, e.st.program)
    if (bad?.length === 1 && bad[0].rule.code === rule.code) return { kind: rule.code, expect: rule.code, base, mutant: e.st.program.source }
  }
}

function syntacticDefect(L, kind, seed) {
  for (let s = seed; s < seed + 60; s++) {
    const base = cleanProgram(L, s, 4), m = base && mutateProgram(L, { source: base, names: {}, skipped: [] }, { seed: s, kinds: [kind] })
    if (!m || m.kind !== kind || m.source === base) continue
    const p = parse(L, m.source), codes = [...new Set(p.diagnostics.map((d) => d.code))]
    const expect = kind === "dangling-ref" ? !codes.length && "TS2304" : m.expect ?? codes[0]
    if (expect && codes.length < 2 && (!codes.length || codes[0] === expect) && !falses(L, p).length) return { kind, expect, base, mutant: m.source }
  }
}

function literalDefects(L, hooks, seed) {
  const out = [], base = cleanProgram(L, seed, 3), probe = (t) => `${base}\nexport const literalProbe = ${t}\n`
  const put = (kind, good, bad) => base && good && bad && out.push({ kind, expect: "LK0110", base: probe(good), mutant: probe(bad) })
  for (const rule of L.definition.rewrite?.literals ?? []) {
    if (rule.kind === "unit") {
      const [unit, u] = Object.entries(rule.units).find(([, x]) => x.times) ?? Object.entries(rule.units)[0]
      put("literal:unit", `1 ${unit}`, `1.${"5".repeat((u.decimals ?? 0) + 1)} ${unit}`)
    } else if (hooks?.literals?.[rule.hook]) {
      const hook = hooks.literals[rule.hook], fits = (t) => new RegExp(`^(?:${rule.match})$`).test(t), token = (JSON.stringify(L.definition).match(new RegExp(rule.match, "g")) ?? []).map((t) => t.toLowerCase()).find((t) => fits(t) && !hook(t).error)
      const edits = [...(token ?? "")].flatMap((_, i) => [..."AaFf0Z"].map((c) => token.slice(0, i) + c + token.slice(i + 1)))
      put(`literal:${rule.id}`, token, edits.find((t) => fits(t) && hook(t).error))
    }
  }
  return out
}

export function seededDefects(loaded, options = {}) {
  const L = loaded.language, seed = options.seed ?? 1, codes = options.codes, want = (d) => d && (!codes || codes.includes(d.kind) || codes.includes(d.expect))
  const rules = [...new Set(L.rules.map((r) => r.code))].filter((c) => !codes || codes.includes(c)).map((c) => ruleDefect(L, L.rules.find((r) => r.code === c), seed))
  const rest = !codes || codes.some((c) => !L.rules.some((r) => r.code === c)) ? [...KINDS.map((k) => syntacticDefect(L, k, seed)), ...literalDefects(L, loaded.hooks, seed)] : []
  return [...rules, ...rest].filter(want)
}
