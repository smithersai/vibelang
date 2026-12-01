// Compile-time ontology (design 9.2-9.4): structure checks (LK0210, LK0211) and three-valued rules over the
// instance graph of the given programs. The same predicate interpreter serves run time (no Unknown there).
import { positionAt } from "vibelang-lang"

export const UNKNOWN = Symbol.for("vibelang-lang-ontology.unknown")
export const ABSENT = Symbol.for("vibelang-lang-ontology.absent")
/** An element that resolves its own relative paths (a declaration, an inline record or a pattern record). */
const RESOLVE = Symbol.for("vibelang-lang-ontology.resolve")

const plainPath = (value, path) => {
  let v = value
  for (const step of path.split(".")) {
    if (v === UNKNOWN || v === ABSENT) return v
    if (v !== null && typeof v === "object" && RESOLVE in v) v = v[RESOLVE](step)
    else v = v !== null && typeof v === "object" && step in v ? v[step] : ABSENT
  }
  return v
}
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

function leaf(p, v, resolve) {
  if ("exists" in p) return v === UNKNOWN ? UNKNOWN : (v !== ABSENT) === p.exists
  if (v === UNKNOWN) return UNKNOWN
  if (v === ABSENT) return "notEquals" in p
  const operand = (o) => o !== null && typeof o === "object" && !Array.isArray(o) ? resolve(o.path) : o
  for (const op of ["equals", "notEquals", "gt", "gte", "lt", "lte"]) {
    if (!(op in p)) continue
    const o = operand(p[op])
    if (o === UNKNOWN) return UNKNOWN
    if (o === ABSENT) return op === "notEquals"
    const a = scalar(v), b = scalar(o)
    return op === "equals" ? JSON.stringify(a) === JSON.stringify(b) : op === "notEquals" ? JSON.stringify(a) !== JSON.stringify(b)
      : typeof a !== "number" || typeof b !== "number" ? false : op === "gt" ? a > b : op === "gte" ? a >= b : op === "lt" ? a < b : a <= b
  }
  if ("in" in p) return p.in.some((x) => JSON.stringify(x) === JSON.stringify(scalar(v)))
  if ("matches" in p) return typeof v === "string" && new RegExp(p.matches).test(v)
  const list = Array.isArray(v) ? v : undefined
  if (!list) return false
  if ("includes" in p) return list.some((x) => x === UNKNOWN ? false : JSON.stringify(scalar(x)) === JSON.stringify(p.includes)) || (list.includes(UNKNOWN) ? UNKNOWN : false)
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
  const nameField = language.definition.nameField === undefined ? "name" : language.definition.nameField
  const byName = new Map()
  for (const program of programs) for (const d of program.declarations) if (!byName.has(d.name)) byName.set(d.name, { d, program })
  const report = (program, span, code, text, extra = {}) => {
    const a = positionAt(program.source, span.start), b = positionAt(program.source, span.end)
    diagnostics.push({ file: program.file, line: a.line, column: a.column, endLine: b.line, endColumn: b.column, category: "error", code, text, origin: "kit", ...extra })
  }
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
      if (seen.has(d.name)) report(program, d.nameSpan, "LK0211", `\`${d.name}\` is already declared in this file (line ${seen.get(d.name)}).`)
      else seen.set(d.name, d.line)
      for (const f of formOf(d)?.fields ?? []) {
        const s = d.fields[f.name]
        if (s?.state !== "ref") continue
        s.names.forEach((n, i) => {
          const hit = byName.get(n)
          if (hit && f.type && hit.d.type !== f.type) report(program, s.spans[i], "LK0210", `\`${n}\` is a ${hit.d.type}; \`${f.keys[0] ?? f.name}\` takes a ${f.type}.`)
        })
      }
    }
  }

  const check = (rule, program, d) => {
    let origin
    const leaves = []
    const resolver = (path) => {
      origin = undefined
      return plainPath(node(d, program, d.fields, (decl, prog, state) => (origin = { decl, prog, state })), path)
    }
    const visit = (p, v, result) => leaves.push({ p, v, result, origin })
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
      const reason = `\`${failing.find((x) => x.result === UNKNOWN)?.p.path ?? rule.at ?? ""}\` cannot be decided at compile time`
      const pos = positionAt(program.source, span.start)
      undecided.push({ rule: id, file: program.file, declaration: d.name, reason, line: pos.line, column: pos.column })
      if (options.strictRules) report(program, span, "LK0202", `${id} on \`${d.name}\`: ${reason}; it runs as a guard.`, { rule: id })
      return
    }
    const shown = failing.filter((x) => x.result === false).map((x) => `\`${x.p.path}\` ${x.p.some ? "has no element that matches" : x.p.every ? "has an element that does not match" : `is ${x.v === ABSENT ? "absent" : JSON.stringify(scalar(x.v))}`}`)
    const related = failing.filter((x) => x.origin && x.origin.decl.name !== d.name && x.origin.state.spans?.[0]).map((x) => {
      const p = positionAt(x.origin.prog.source, x.origin.state.spans[0].start)
      return { file: x.origin.prog.file, line: p.line, column: p.column, text: `\`${x.p.path}\` set here` }
    })
    report(program, span, rule.code, `${rule.message}${shown.length ? ` (${[...new Set(shown)].join("; ")})` : ""}`, { rule: id, ...(related.length ? { related } : {}) })
  }
  for (const program of programs) for (const d of program.declarations) for (const rule of language.rules) if (rule.on === d.type) check(rule, program, d)
  return { diagnostics, undecided }
}

/** The definition's graph; ontology-runtime adds the object and action types declared in source (9.7). */
export function declaredOntology(language, programs) {
  return { objects: language.objects, links: language.links, actions: language.actions, diagnostics: [] }
}
