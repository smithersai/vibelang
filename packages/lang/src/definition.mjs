// Definition validation (LK03xx) and compileDefinition (design 5, 10.1). Shapes: shape.json; texts: messages.json.
import SHAPE from "./shape.json" with { type: "json" }
import SCHEMA from "./definition-schema.json" with { type: "json" }
import { sha256 } from "./sha256.mjs"
import M from "./messages.json" with { type: "json" }
import { locateKeys } from "./locate.mjs"

const say = (key, v = {}) => M[key].replace(/%(\w+)/g, (_, k) => v[k] ?? "")

const isLit = (v) => ["string", "number", "boolean"].includes(typeof v) || (Array.isArray(v) && v.every(isLit))
const bare = (k) => k.replace(/\?$/, "")
const rel = (v) => typeof v === "string" && v !== "" && !v.startsWith("/") && !v.includes(":") && !v.split(/[\\/]/).includes("..")
const url = (v) => typeof v === "string" && v.startsWith("https://")
const PRIM = { literal: isLit, integer: Number.isInteger, path: rel, url, pathOrUrl: (v) => rel(v) || url(v) }
const desc = (s) => typeof s === "string" ? s : s.ref ?? (s.one ? s.one.map((v) => JSON.stringify(v)).join(" | ") : s.arr ? `${desc(s.arr)}[]` : s.rec ? `{ [name]: ${desc(s.rec)} }` : s.or ? s.or.map(desc).join(" | ") : `{ ${Object.keys(s.obj).map(bare).join(", ")} }`)
const list = (xs) => [...xs].join(", ")

export function check(v, s, path, out) {
  if (s.ref) return check(v, SHAPE.defs[s.ref], path, out)
  const fail = () => (out.push({ path, text: `expected ${desc(s)}.` }), false)
  if (typeof s === "string") return (PRIM[s] ? PRIM[s](v) : typeof v === s) || fail()
  if (s.one) return s.one.includes(v) || fail()
  if (s.or) return s.or.some((x) => check(v, x, path, [])) || fail()
  if (s.arr) return Array.isArray(v) ? v.map((x, i) => check(x, s.arr, `${path}[${i}]`, out)).every(Boolean) : fail()
  if (v === null || typeof v !== "object" || Array.isArray(v)) return fail()
  if (s.rec) return Object.entries(v).map(([k, x]) => check(x, s.rec, `${path}.${k}`, out)).every(Boolean)
  let ok = true
  for (const [k, sub] of Object.entries(s.obj)) {
    if (v[bare(k)] !== undefined) ok = check(v[bare(k)], sub, `${path}.${bare(k)}`, out) && ok
    else if (!k.endsWith("?")) ok = out.push({ path: `${path}.${k}`, text: `required; expected ${desc(sub)}.` }) && false
  }
  for (const k of Object.keys(v)) if (!(k in s.obj || `${k}?` in s.obj)) ok = out.push({ path: `${path}.${k}`, text: `unknown key; valid keys: ${list(Object.keys(s.obj).map(bare))}.` }) && false
  return ok
}

export const definitionJsonSchema = () => structuredClone(SCHEMA)

export const canonicalJson = (v) => Array.isArray(v) ? `[${v.map(canonicalJson).join(",")}]`
  : v && typeof v === "object" ? `{${Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k])}`).join(",")}}` : JSON.stringify(v)

export const defineLanguage = (definition) => definition

export class DefinitionError extends Error {
  constructor(diagnostics) {
    super(diagnostics.map((d) => `${d.code} ${d.text}`).join("\n"))
    this.name = "DefinitionError"
    this.diagnostics = diagnostics
  }
}

const IDENT = /^[A-Za-z_$][\w$]*$/
const PRIMS = ["string", "int", "number", "boolean", "word"]
const CODE = ["expression", "type", "block", "params", "foreign"].map((k) => `code:${k}`)

export function validateDefinition(d, options = {}) {
  const diagnostics = []
  // With the definition's source, each diagnostic is placed where its path is written (`$.a.b[0].c`).
  // `locate` (or the map a .lang definition carries, vibelang-lang-dsl) wins over `source` (an object literal or JSON).
  const keysOf = (path) => path.slice(2).split(/\.|\[(\d+)\]/).filter(Boolean).map((k) => /^\d+$/.test(k) ? Number(k) : k)
  const locate = options.locate ?? (d && typeof d === "object" ? d[Symbol.for("vibelang.lang.locate")] : undefined)
  const where = (path) => locate ? (({ line, column }) => ({ line, column }))(locate(keysOf(path))) : options.source === undefined ? { line: 1, column: 1 } : locateKeys(options.source, keysOf(path))
  const add = (key, path, v) => diagnostics.push({ file: options.file, ...where(path), category: "error", code: key.slice(0, 6), text: `${path}: ${v?.raw ?? say(key, v)}`, origin: "kit" })
  const shape = []
  check(d, SHAPE.root, "$", shape)
  shape.forEach((e) => add("LK0301", e.path, { raw: e.text }))
  if (shape.length) return { diagnostics }
  if (!/^[a-z][a-z0-9-]*$/.test(d.name)) add("LK0301.name", "$.name")
  if (!/^\.[A-Za-z0-9][\w.-]*$/.test(d.extension)) add("LK0301.extension", "$.extension")
  if (d.codes !== undefined && (!/^[A-Z]{2,4}$/.test(d.codes) || ["LK", "TS", "EK"].includes(d.codes))) add("LK0301.codes", "$.codes")
  const forms = d.forms ?? {}, enums = d.enums ?? {}, onto = d.ontology ?? {}, loaders = d.loaders ?? {}
  const formOf = new Map(Object.entries(forms).map(([id, f]) => [f.type, id]))
  const objects = [...new Set([...formOf.keys(), ...Object.keys(onto.objects ?? {})])]
  const types = [...PRIMS, ...Object.keys(enums), ...objects, ...CODE]
  const typeOk = (t, p) => Array.isArray(t) || types.includes(t) || add("LK0302", p, { type: t, valid: list(types) })
  const partsOk = (ps, p) => ps.forEach((x, i) => x.optional ? partsOk(x.optional, `${p}[${i}].optional`) : x.name !== undefined && typeOk(x.type, `${p}[${i}].type`))
  const hook = (name, p) => (typeof d.hooks === "string" || d.hooks?.module !== undefined) || add("LK0307.hook", p, { name })
  const owner = new Map(), seen = new Set()
  for (const [id, form] of Object.entries(forms)) {
    const base = `$.forms.${id}`, names = Object.keys(form.fields), keys = new Map(), kws = form.keywords ?? [id]
    if (seen.has(form.type)) add("LK0303.type", `${base}.type`, { type: form.type })
    seen.add(form.type)
    for (const kw of kws) {
      if (!IDENT.test(kw)) add("LK0301.ident", `${base}.keywords`, { name: kw })
      if (owner.has(kw)) add("LK0303.keyword", `${base}.keywords`, { name: kw, owner: owner.get(kw) })
      owner.set(kw, id)
    }
    let free = 0
    for (const [name, f] of Object.entries(form.fields)) {
      const p = `${base}.fields.${name}`, dv = f.default
      if ((f.type === undefined) === (f.pattern === undefined)) add("LK0301.oneOf", p)
      if (f.type !== undefined) typeOk(f.type, `${p}.type`)
      if (f.pattern) partsOk(f.pattern, `${p}.pattern`), (free += f.key === false && f.pattern[0]?.type === "word")
      if (f.key !== false) for (const k of [].concat(f.key ?? name)) keys.has(k) ? add("LK0303.key", `${p}.key`, { name: k, owner: keys.get(k) }) : keys.set(k, name)
      if (f.loader !== undefined && !loaders[f.loader]) add("LK0307.loader", `${p}.loader`, { name: f.loader, valid: list(Object.keys(loaders)) || "none" })
      if (dv === undefined) continue
      const one = (v) => ({ string: typeof v === "string", word: typeof v === "string", int: Number.isInteger(v), number: typeof v === "number", boolean: typeof v === "boolean" })[f.type] ?? (enums[f.type] ? enums[f.type].includes(v) : f.type !== undefined)
      for (const v of isLit(dv) ? [dv] : dv.keyword ? Object.values(dv.keyword) : dv.when ? [dv.then, dv.else] : []) if (!(f.list ? Array.isArray(v) && v.every(one) : f.type ? one(v) : Array.isArray(v))) add("LK0305", `${p}.default`, { value: JSON.stringify(v), type: `\`${f.type ?? "record"}\`${f.list ? " list" : ""}` })
      const missing = dv.keyword ? kws.filter((k) => !(k in dv.keyword)) : []
      if (missing.length) add("LK0305.keyword", `${p}.default`, { missing: list(missing) })
      for (const o of Object.keys(dv.when ?? {})) if (!(names.indexOf(o) >= 0 && names.indexOf(o) < names.indexOf(name))) add("LK0305.when", `${p}.default`, { name: o })
    }
    if (free > 1) add("LK0303.free", `${base}.fields`)
    const ref = (name, p) => name === undefined || form.fields[name] || add("LK0304", `${base}.${p}`, { name, form: id, fields: list(names) })
    ref(form.positional, "positional"), ref(form.header?.from, "header.from"), ref(form.header?.inline, "header.inline")
    ;(form.header?.parts ?? []).forEach((x, i) => ref(x.field, `header.parts[${i}].field`))
    const inline = form.fields[form.header?.inline ?? ""]
    if (inline && formOf.has(inline.type) && !forms[formOf.get(inline.type)].header?.inline) add("LK0304.inline", `${base}.header.inline`, { type: inline.type })
    if (form.emit?.hook) hook(form.emit.hook, `${base}.emit.hook`)
  }
  for (const [n, v] of Object.entries(enums)) if (!v.length) add("LK0301.enum", `$.enums.${n}`)
  const pre = d.prelude ?? {}, preNames = [...(pre.values ?? []), ...(pre.types ?? [])]
  const ns = pre.namespace ?? `__${d.name.replace(/[^\w$]/g, "")}`
  preNames.forEach((name, i) => (IDENT.test(name) && preNames.indexOf(name) === i) || add("LK0303.prelude", "$.prelude", { name }))
  if (!IDENT.test(ns) || owner.has(ns) || preNames.includes(ns) || Object.values(enums).some((v) => v.includes(ns))) add("LK0303.namespace", "$.prelude.namespace", { name: ns })
  ;(d.rewrite?.literals ?? []).forEach((r, i) => r.hook && hook(r.hook, `$.rewrite.literals[${i}].hook`))
  const nameField = d.nameField === undefined ? "name" : d.nameField
  const fieldsOf = (t) => {
    const fs = formOf.has(t) ? forms[formOf.get(t)].fields : onto.objects?.[t]?.fields
    return fs && new Map([...(nameField ? [[nameField, { type: "string" }]] : []), ...Object.entries(fs)])
  }
  const partFields = (ps) => new Map(ps.flatMap((x) => x.optional ? [...partFields(x.optional)] : x.name ? [[x.name, { type: Array.isArray(x.type) ? "string" : x.type }]] : []))
  const walk = (fields, path, at) => {
    let f, cur = fields
    for (const step of path.split(".")) {
      if (!(f = cur?.get(step))) return void add("LK0306", at, { path, step, valid: list((cur ?? new Map()).keys()) })
      cur = f.pattern ? partFields(f.pattern) : fieldsOf(f.type)
    }
    return { f, cur }
  }
  const pred = (q, fields, at) => {
    if (q.all || q.any || q.not) return [q.not ?? q.all ?? q.any].flat().forEach((x) => pred(x, fields, at))
    const r = walk(fields, q.path, at)
    if (!r) return
    if ((q.some || q.every || q.count || q.includes !== undefined) && !r.f.list && !r.f.repeat) add("LK0306.list", at, { path: q.path })
    if (["gt", "gte", "lt", "lte"].some((o) => o in q) && !["int", "number"].includes(r.f.type)) add("LK0306.number", at, { path: q.path })
    if (q.matches !== undefined) try { new RegExp(q.matches) } catch { add("LK0306.regexp", at) }
    for (const o of ["equals", "notEquals", "gt", "gte", "lt", "lte"]) if (q[o]?.path) walk(fields, q[o].path, at)
    if (q.some || q.every) pred(q.some ?? q.every, r.cur ?? new Map(), at)
  }
  const codes = new Map()
  const rule = (r, on, at) => {
    const fields = fieldsOf(on)
    if (!fields) return add("LK0302", `${at}.on`, { type: on, valid: list(objects) })
    if (!d.codes || !new RegExp(`^${d.codes}\\d{4}$`).test(r.code)) add("LK0308", `${at}.code`, { code: r.code, prefix: d.codes ?? "<codes>" })
    else if (codes.has(r.code)) add("LK0308.twice", `${at}.code`, { code: r.code, at: codes.get(r.code) })
    codes.set(r.code, at)
    if (r.when) pred(r.when, fields, `${at}.when`)
    pred(r.require, fields, `${at}.require`)
    if (r.at) walk(fields, r.at, `${at}.at`)
  }
  for (const [n, o] of Object.entries(onto.objects ?? {})) for (const [k, f] of Object.entries(o.fields ?? {})) f.type && typeOk(f.type, `$.ontology.objects.${n}.fields.${k}.type`)
  for (const [id, r] of Object.entries(onto.rules ?? {})) rule(r, r.on, `$.ontology.rules.${id}`)
  for (const [n, a] of Object.entries(onto.actions ?? {})) {
    const at = `$.ontology.actions.${n}`
    a.allowedWhen?.length ? a.allowedWhen.forEach((r, i) => rule(r, a.on, `${at}.allowedWhen[${i}]`)) : fieldsOf(a.on) || add("LK0302", `${at}.on`, { type: a.on, valid: list(objects) })
  }
  return diagnostics.length ? { diagnostics } : { language: build(d, ns, formOf, nameField), diagnostics }
}

function build(d, ns, formOf, nameField) {
  const enums = d.enums ?? {}, onto = d.ontology ?? {}, pre = d.prelude ?? {}
  const field = ([name, f]) => {
    const t = f.type, kind = f.pattern ? "pattern" : PRIMS.includes(t) ? t : CODE.includes(t) ? "code" : enums[t] ? "enum" : "ref"
    return { name, keys: f.key === false ? [] : [].concat(f.key ?? name), kind, ...(kind === "code" ? { type: t.slice(5) } : t && !PRIMS.includes(t) ? { type: t } : {}), list: !!f.list, repeat: !!f.repeat, required: !!f.required, definition: f }
  }
  const emit = (e) => !e || e === "record" ? "record" : e.ontology ?? (e.hook ? "hook" : e.body ? "block" : "call")
  const forms = Object.entries(d.forms ?? {}).map(([id, f]) => ({ id, keywords: f.keywords ?? [id], type: f.type, extern: f.extern !== false, emit: emit(f.emit), fields: Object.entries(f.fields).map(field), definition: f }))
  const objects = [...forms.map((f) => [f.type, f.fields, onto.objects?.[f.type] ?? {}, f.id]), ...Object.entries(onto.objects ?? {}).filter(([t]) => !formOf.has(t)).map(([t, o]) => [t, Object.entries(o.fields ?? {}).map(field), o])]
    .map(([type, fields, o, form]) => ({ type, ...(form ? { form } : {}), key: o.key ?? (nameField || "name"), ...(o.title ? { title: o.title } : {}), ...(o.doc ? { doc: o.doc } : {}), fields }))
  const names = new Set(objects.map((o) => o.type)), ops = new Set([","])
  const actions = Object.entries(onto.actions ?? {}).map(([name, a]) => ({ ...a, name, rules: (a.allowedWhen ?? []).map((r) => ({ ...r, id: `${name}/${r.code}`, kind: "action", action: name, on: a.on })) }))
  const collect = (ps) => ps.forEach((x) => x.optional ? collect(x.optional) : (x.lit !== undefined ? [x.lit] : Array.isArray(x.type) ? x.type : []).filter((o) => !/^[A-Za-z_$]/.test(o)).forEach((o) => ops.add(o)))
  forms.forEach((f) => f.fields.forEach((x) => x.definition.pattern && collect(x.definition.pattern)))
  return {
    kit: 1, name: d.name, extension: d.extension, codes: d.codes ?? "", hash: sha256(canonicalJson(d)), definition: d, forms,
    keywords: Object.fromEntries(forms.flatMap((f) => f.keywords.map((k) => [k, f.id]))), enums, objects,
    links: objects.flatMap((o) => o.fields.filter((f) => f.kind === "ref" && names.has(f.type)).map((f) => ({ from: o.type, field: f.name, to: f.type, many: f.list, required: f.required }))),
    rules: [...Object.entries(onto.rules ?? {}).map(([id, r]) => ({ ...r, id, kind: "invariant" })), ...actions.flatMap((a) => a.rules)], actions,
    operators: [...ops].sort((a, b) => b.length - a.length),
    prelude: { namespace: ns, values: pre.values ?? [], types: pre.types ?? [], always: d.prelude !== undefined },
    needsCode: forms.some((f) => f.emit !== "record" || f.fields.some((x) => x.kind === "code")) || !!d.rewrite || !!d.loaders,
  }
}

export function compileDefinition(definition) {
  const r = validateDefinition(definition)
  if (!r.language) throw new DefinitionError(r.diagnostics)
  return r.language
}
