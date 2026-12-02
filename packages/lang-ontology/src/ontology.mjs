// Compile-time ontology (design 9.2-9.4): structure checks and three-valued rules; the interpreter also serves run time.
import { positionAt } from "vibelang-lang"
import { declaredOntology, diag, say } from "./declared.mjs"

export { declaredOntology, say }

export const UNKNOWN = Symbol.for("vibelang-lang-ontology.unknown")
export const ABSENT = Symbol.for("vibelang-lang-ontology.absent")
/** An element that resolves its own relative paths (a declaration, an inline record or a pattern record). */
export const RESOLVE = Symbol.for("vibelang-lang-ontology.resolve")

export const plainPath = (value, path) => {
  let v = value
  for (const step of path.split(".")) {
    if (v === UNKNOWN || v === ABSENT) return v
    if (v !== null && typeof v === "object" && RESOLVE in v) v = v[RESOLVE](step)
    else v = v !== null && typeof v === "object" && step in v ? v[step] : ABSENT
  }
  return v
}
export const nameFieldOf = (language) => language.definition.nameField === undefined ? "name" : language.definition.nameField
const CMP = ["equals", "notEquals", "gt", "gte", "lt", "lte"]
/** The path of a comparison's path operand (`amount lte order.total`), if it has one. */
export const operandPath = (p) => CMP.map((o) => p[o]?.path).find((x) => x !== undefined)
const scalar = (v) => v !== null && typeof v === "object" && RESOLVE in v ? v.name : v
const and3 = (xs) => xs.includes(false) ? false : xs.includes(UNKNOWN) ? UNKNOWN : true
const or3 = (xs) => xs.includes(true) ? true : xs.includes(UNKNOWN) ? UNKNOWN : false
const not3 = (x) => x === UNKNOWN ? UNKNOWN : !x

/** The shared interpreter. `resolve` turns a path into a value, UNKNOWN or ABSENT. `visit` sees every leaf. */
export function evaluatePredicate(p, resolve, visit) {
  if (p.all) return and3(p.all.map((q) => evaluatePredicate(q, resolve, visit)))
  if (p.any) return or3(p.any.map((q) => evaluatePredicate(q, resolve, visit)))
  if (p.not) return not3(evaluatePredicate(p.not, resolve, visit))
  const v = resolve(p.path)
  const result = leaf(p, v, resolve)
  visit?.(p, v, result)
  return result
}

// Numbers and BigInts compare with each other by value (eth-lang holds amounts as BigInt); records and lists by content.
const num = (x) => typeof x === "number" || typeof x === "bigint"
const same = (a, b) => num(a) && num(b) ? a == b : a === b || (a !== null && b !== null && typeof a === "object" && typeof b === "object" && Array.isArray(a) === Array.isArray(b)
  && Object.keys(a).length === Object.keys(b).length && Object.keys(a).every((k) => same(a[k], b[k])))

function leaf(p, v, resolve) {
  if ("exists" in p) return v === UNKNOWN ? UNKNOWN : (v !== ABSENT) === p.exists
  if (v === UNKNOWN) return UNKNOWN
  if (v === ABSENT) return "notEquals" in p
  const operand = (o) => o !== null && typeof o === "object" && !Array.isArray(o) ? resolve(o.path) : o
  for (const op of CMP) {
    if (!(op in p)) continue
    const o = operand(p[op])
    if (o === UNKNOWN) return UNKNOWN
    if (o === ABSENT) return op === "notEquals"
    const a = scalar(v), b = scalar(o)
    return op === "equals" ? same(a, b) : op === "notEquals" ? !same(a, b)
      : !num(a) || !num(b) ? false : op === "gt" ? a > b : op === "gte" ? a >= b : op === "lt" ? a < b : a <= b
  }
  if ("in" in p) return p.in.some((x) => same(x, scalar(v)))
  if ("matches" in p) return typeof v === "string" && new RegExp(p.matches).test(v)
  const list = Array.isArray(v) ? v : undefined
  if (!list) return false
  if ("includes" in p) return list.some((x) => x !== UNKNOWN && same(scalar(x), p.includes)) || (list.includes(UNKNOWN) ? UNKNOWN : false)
  if ("count" in p) {
    const n = list.length, c = p.count
    return (c.equals === undefined || n === c.equals) && (c.gte === undefined || n >= c.gte) && (c.lte === undefined || n <= c.lte)
  }
  const each = list.map((x) => x === UNKNOWN ? UNKNOWN : evaluatePredicate(p.some ?? p.every, (path) => plainPath(x, path)))
  return p.some ? or3(each) : and3(each)
}

/** Structure checks and rules over the instance graph of all given programs. */
export function checkOntology(language, programs, options = {}) {
  const diagnostics = [], undecided = []
  const nameField = nameFieldOf(language)
  const byName = new Map()
  for (const program of programs) for (const d of program.declarations) if (!byName.has(d.name)) byName.set(d.name, { d, program })
  const report = (...a) => diagnostics.push(diag(...a))
  const formOf = (d) => language.forms.find((f) => f.id === d.form)

  // A declaration (or inline record) as a resolvable node; `where` records the declaration that supplied a value.
  const node = (d, program, fields, where) => ({
    name: d.name,
    [RESOLVE]: (step) => {
      if (step === nameField) return d.name
      const s = fields[step]
      if (!s) return ABSENT
      where?.(d, program, s)
      if (s.state === "literal") return s.value
      // A required field left out already has LK0105; a rule over it is undecided rather than a second error.
      if (s.state === "absent") return formOf(d)?.fields.find((f) => f.name === step)?.required ? UNKNOWN : ABSENT
      if (s.state === "inline") return node({ name: d.name }, program, s.fields, where)
      if (s.state === "records") return s.records.map((r) => ({ [RESOLVE]: (k) => r[k] ? r[k].value : ABSENT }))
      if (s.state === "ref") {
        const hits = s.names.map((n) => byName.get(n))
        const list = hits.map((h) => h ? node(h.d, h.program, h.d.fields, where) : UNKNOWN)
        return formOf(d)?.fields.find((f) => f.name === step)?.list ? list : list[0]
      }
      return UNKNOWN
    },
  })

  for (const program of programs) {
    const seen = new Map()
    for (const d of program.declarations) {
      if (seen.has(d.name)) report(program, d.nameSpan, "LK0211", say("sameFile", { name: d.name, line: seen.get(d.name) }))
      else seen.set(d.name, d.line)
      for (const f of formOf(d)?.fields ?? []) {
        const s = d.fields[f.name]
        if (s?.state !== "ref") continue
        s.names.forEach((n, i) => {
          const hit = byName.get(n)
          if (hit && f.type && hit.d.type !== f.type) report(program, s.spans[i], "LK0210", say("wrongType", { name: n, type: hit.d.type, key: f.keys[0] ?? f.name, want: f.type }))
        })
      }
    }
  }

  const check = (rule, program, d) => {
    // Who supplied the value of each path (its last step): declaration, field state, program.
    const origins = new Map(), leaves = []
    const resolver = (path) => {
      let origin
      const v = plainPath(node(d, program, d.fields, (decl, prog, state) => (origin = { decl, prog, state })), path)
      origins.set(path, origin)
      return v
    }
    const visit = (p, v, result) => leaves.push({ p, v, result })
    const when = rule.when ? evaluatePredicate(rule.when, resolver) : true
    if (when === false) return
    const verdict = evaluatePredicate(rule.require, resolver, visit)
    if (verdict === true) return
    const failing = leaves.filter((x) => x.result !== true)
    const first = (rule.at ?? failing[0]?.p.path ?? "").split(".")[0]
    const s = d.fields[first]
    const span = s?.spans?.[0] ?? s?.span ?? (s?.state === "records" ? Object.values(s.records[0] ?? {})[0] : undefined) ?? d.nameSpan
    const id = rule.kind === "action" ? `${rule.action}/${rule.code}` : rule.id
    if (verdict === UNKNOWN || when === UNKNOWN) {
      const reason = say("undecidable", { path: failing.find((x) => x.result === UNKNOWN)?.p.path ?? rule.at })
      const pos = positionAt(program.source, span.start)
      undecided.push({ rule: id, file: program.file, declaration: d.name, reason, line: pos.line, column: pos.column })
      if (options.strictRules) report(program, span, "LK0202", say("strict", { id, name: d.name, reason }), { rule: id })
      return
    }
    // A value another declaration supplied: written there (`related`), or its default (named in the text, design 5.4).
    const elsewhere = (path) => { const o = origins.get(path); return o && o.decl.name !== d.name && o.decl.nameSpan ? o : undefined }
    const show = (path, v) => {
      const o = elsewhere(path), at = o && !o.state.spans?.[0] && o.state.source === "default" && positionAt(o.prog.source, o.decl.nameSpan.start)
      return say("is", { path, value: v === ABSENT ? "absent" : JSON.stringify(scalar(v)) }) + (at ? say("byDefault", { form: o.decl.form, name: o.decl.name, ...at }) : "")
    }
    const decided = failing.filter((x) => x.result === false)
    const shown = decided.map((x) => x.p.some || x.p.every ? say(x.p.some ? "noneMatch" : "oneFails", { path: x.p.path })
      // A path operand shows both sides (design 9.4): `amount` is 55; `order.total` is 40.
      : `${show(x.p.path, x.v)}${operandPath(x.p) ? `; ${show(operandPath(x.p), resolver(operandPath(x.p)))}` : ""}`)
    const related = [...new Set(decided.flatMap((x) => [x.p.path, operandPath(x.p)]))].flatMap((path) => {
      const o = path !== undefined && elsewhere(path), span = o && o.state.spans?.[0]
      if (!span) return []
      const p = positionAt(o.prog.source, span.start)
      return [{ file: o.prog.file, line: p.line, column: p.column, text: say("setHere", { path }) }]
    })
    report(program, span, rule.code, `${rule.message}${shown.length ? ` (${[...new Set(shown)].join("; ")})` : ""}`, { rule: id, ...(related.length ? { related } : {}) })
  }
  for (const program of programs) for (const d of program.declarations) for (const rule of language.rules) if (rule.on === d.type) check(rule, program, d)
  // Types declared in source (9.7): a name declared both ways or twice (LK0211). A reserved member name (LK0102) is
  // reported by the lowering that every declared type needs (vibelang-lang-code), so `check` reports it once.
  diagnostics.push(...declaredOntology(language, programs).diagnostics.filter((x) => x.code !== "LK0102" && !diagnostics.some((y) => y.code === x.code && y.file === x.file && y.line === x.line && y.column === x.column)))
  return { diagnostics, undecided }
}

