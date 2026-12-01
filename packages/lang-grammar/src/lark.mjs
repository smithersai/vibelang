// Lark export for constrained decoding (design D11, feature 11), in llguidance's dialect. Whitespace is explicit so
// the grammar splits tokens where the kit's parser does: two word-like tokens need a blank or a comment between
// them, anything else may touch. Returns the grammar and a manifest of what it does not enforce.
import LARK from "./lark.json" with { type: "json" }
import { reservedWords, shape } from "./shape.mjs"

const IDENT = /^[A-Za-z_$][\w$]*$/
const q = (s) => JSON.stringify(s)
const esc = (s) => s.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&")
const big = (s) => s.replace(/[^A-Za-z0-9]/g, "_").toUpperCase()
const longest = (xs) => [...xs].sort((a, b) => b.length - a.length || (a < b ? -1 : 1))
const or = (xs) => xs.join(" | ")
const cls = (s) => IDENT.test(s) ? "w" : "o"
const lit = (s) => ({ alts: [[q(s), cls(s)]], end: cls(s) })
const { terminals: TERMINALS, say: SAY } = LARK
const NAMEISH = TERMINALS.WORD
const note = (form, kind, fields, v = {}) => ({ ...(form && { form }), kind: kind === "int" ? "rule" : kind, detail: SAY[kind].replace(/%(\w+)/g, (_, k) => k === "fields" ? fields.join(", ") : v[k]) })

/** Separator between two tokens: required between word-like ones, optional otherwise. Headers allow blanks only. */
const sep = (prev, next, header) => !prev ? "" : prev === "w" && next !== "o" && next !== "q" ? (header ? "_WS" : "_r") : header ? "_WS?" : "_o"
function seq(items, header, prev) {
  return items.map((it) => {
    if (it.raw) return it.raw
    const alts = it.alts.map(([text, start]) => [sep(prev, start, header), text].filter(Boolean).join(" "))
    prev = it.end
    return alts.length > 1 ? `(${or(alts)})` : alts[0]
  }).join(" ")
}

export function larkGrammar(language, options = {}) {
  const L = language, scope = options.scope, limit = options.exactLimit ?? 6, profile = options.profile ?? "forms"
  const S = shape(L), used = new Set(), rules = [], notEnforced = [], exact = []
  const only = profile.startsWith("form:") ? profile.slice(5) : undefined
  if (profile !== "forms" && !L.forms.some((f) => f.id === only)) throw new Error(`Unknown profile "${profile}": use forms or form:<id> with one of ${L.forms.map((f) => f.id).join(", ")}.`)
  const use = (t) => (used.add(t), t)
  const one = (text, start, end = start) => ({ alts: [[use(text), start]], end })
  const value = (kind, type) => {
    if (kind === "string") return one("STRING", "q")
    if (kind === "int" || kind === "number") { const k = kind === "int" ? "INT" : "NUM"; return { alts: [[use(`${k}_P`), "w"], [use(`${k}_N`), "o"]], end: "w" } }
    if (kind === "boolean" || kind === "word") return one(kind === "word" ? "WORD" : "BOOL", "w")
    if (kind === "enum") return one(`E_${big(type)}`, "w")
    if (kind === "ref") return !scope ? one("NAME", "w") : scope[type]?.length ? one(`R_${big(type)}`, "w") : undefined
    if (type === "params") return (use("_isl"), use("_ISL"), { alts: [['"(" _isl? ")"', "o"]], end: "o" })
    const isl = type === "type" ? "_islt" : "_isle"
    return (use("_isl"), use("_ISL"), use(`_${isl.slice(1).toUpperCase()}`), one(isl, "x", "w"))
  }
  const parts = (list) => list.reduce((alts, p) => {
    if (p.optional) { const inner = parts(p.optional); return alts.flatMap((a) => [a, ...inner.map((i) => [...a, ...i])]) }
    if (p.lit !== undefined) return alts.map((a) => [...a, lit(p.lit)])
    if (Array.isArray(p.type)) {
      const groups = [p.type.filter((x) => IDENT.test(x)), p.type.filter((x) => !IDENT.test(x))].filter((g) => g.length)
      return alts.flatMap((a) => groups.map((g) => [...a, { alts: [[`(${or(longest(g).map(q))})`, cls(g[0])]], end: cls(g[0]) }]))
    }
    const v = value(S.kind(p.type), S.code(p.type))
    return v ? alts.map((a) => [...a, v]) : []
  }, [[]])
  const values = (f) => {
    const v = f.kind === "code" ? value("code", f.type) : value(f.kind, f.type)
    return !v ? [] : [f.list ? [v, { raw: `(_o "," ${seq([v], false, "o")})*` }] : [v]]
  }

  for (const form of L.forms) {
    const info = S.forms[form.id], fid = info.rule
    if (only !== undefined && form.id !== only) continue
    if (info.hook) { notEnforced.push(note(form.id, "hook", [], { hook: info.hook })); continue }
    // One rule per body field: its key aliases (or none) followed by its value, list or pattern.
    const stmts = []
    for (const f of info.body) {
      const tails = f.kind === "pattern" ? parts(f.definition.pattern) : values(f)
      const heads = [...f.keys.map((k) => k.split(" ").map(lit)), ...(!f.keys.length || f === info.positional ? [[]] : [])]
      if (!f.keys.length && f.kind === "pattern" && f.definition.pattern[0].type === "word") for (const t of tails) t[0] = one(`W_${big(fid)}`, "w")
      const alts = heads.flatMap((h) => tails.map((t) => seq([...h, ...t], false)))
      if (alts.length) (stmts.push({ f, rule: `${fid}_${info.rules.get(f)}` }), rules.push(`${fid}_${info.rules.get(f)}: ${or(alts)}`))
    }
    const once = info.body.filter((f) => !f.repeat && f !== info.positional && f.name !== form.definition.positional)
    const isExact = info.opaque === undefined && once.length <= limit
    const tracked = isExact ? info.body.filter((f) => !f.repeat || f.required) : []
    const bit = (f) => 1 << tracked.indexOf(f)
    const required = tracked.filter((f) => f.required).reduce((m, f) => m | bit(f), 0)
    // Subset construction over the tracked fields: `<form>_b<mask>_<sat>` before a statement, `_a` after one. `mask`
    // is the fields written, `sat` the required fields an inline header gave (which may still be written once).
    const seen = new Set()
    const body = (mask, sat) => {
      const name = `${fid}_b${mask}_${sat}`
      if (seen.has(name)) return name
      seen.add(name)
      const done = (required & ~(mask | sat)) === 0, b = done ? ['_f "}"'] : [], a = done ? ['_t "}"'] : []
      a.push(`_t _sep ${name}`)
      for (const s of stmts) {
        const i = tracked.indexOf(s.f), next = i < 0 ? mask : mask | (1 << i)
        if (i >= 0 && once.includes(s.f) && mask & (1 << i)) continue
        b.push(`_f ${s.rule} ${fid}_a${next}_${sat}`)
        body(next, sat)
      }
      rules.push(`${name}: ${or(b)}`, `${fid}_a${mask}_${sat}: ${or(a)}`)
      return name
    }
    // Header alternatives: `from <ref>` or an inline string, then the ordered parts (optional unless required).
    const give = (h, f, items) => {
      const t = tracked.includes(f), inline = f === info.inline && f.keys.length > 0
      return { items: [...h.items, ...items], gave: [...h.gave, f.name], mask: t && !inline ? h.mask | bit(f) : h.mask, sat: t && inline ? h.sat | bit(f) : h.sat }
    }
    let heads = [{ items: [], gave: [], mask: 0, sat: 0 }]
    if (info.from || info.inline) {
      const from = info.from && (info.from.definition.loader ? { alts: [[use("STRING"), "q"], [use("NAME"), "w"]], end: "w" } : value(info.from.kind, info.from.type))
      heads = heads.flatMap((h) => [h, ...(from ? [give(h, info.from, [lit("from"), from])] : []), ...(info.inline ? [give(h, info.inline, [value("string")])] : [])])
    }
    for (const p of info.parts) {
      const f = form.fields.find((x) => x.name === p.field), v = f.kind === "code" ? value("code", f.type) : value(f.kind, f.type)
      heads = heads.flatMap((h) => [...(f.required ? [] : [h]), ...(v ? [give(h, f, [...(p.lead ? [lit(p.lead)] : []), v])] : [])])
    }
    heads = heads.filter((h) => info.headerOnly.every((f) => !f.required || h.gave.includes(f.name)))
    const alts = heads.map((h) => {
      const open = info.opaque !== undefined ? `_WS? "{" ${use("_isl")}? "}"` : `_WS? "{" ${body(h.mask, h.sat)}`
      if (info.opaque !== undefined) (use("_ISL"))
      const bare = info.bodyOptional && (required & ~(h.mask | h.sat)) === 0
      return `${seq(h.items, true, "w")} ${bare ? `(${open})?` : open}`.trim()
    })
    if (alts.length) rules.push(`${fid}: ("export" _WS)? (${or(longest(form.keywords).map(q))}) _WS ${use("NAME")} ${alts.length > 1 ? `(${or(alts)})` : alts[0]}`)
    if (isExact) exact.push(form.id)
    else if (info.opaque === undefined) {
      if (once.length) notEnforced.push(note(form.id, "at-most-once", once.map((f) => f.name), { n: once.length, limit }))
      const req = info.body.filter((f) => f.required)
      if (req.length) notEnforced.push(note(form.id, "required", req.map((f) => f.name)))
    }
    const host = [...info.islands, ...(info.opaque && !info.foreign.includes(info.opaque) ? [info.opaque] : [])]
    if (host.length) notEnforced.push(note(form.id, "host", host))
    if (info.foreign.length) notEnforced.push(note(form.id, "foreign", info.foreign))
    const refs = scope ? [] : form.fields.filter((f) => f.kind === "ref").map((f) => f.name)
    if (refs.length) notEnforced.push(note(form.id, "reference", refs))
    const ints = form.fields.filter((f) => f.kind === "int").map((f) => f.name)
    if (ints.length) notEnforced.push(note(form.id, "int", ints))
  }
  notEnforced.push({ kind: "reference", detail: SAY.names })
  if (only === undefined) notEnforced.push({ kind: "host", detail: SAY.profile })
  for (const r of L.rules) {
    const form = L.forms.find((f) => f.type === r.on)
    if (only === undefined || form?.id === only) notEnforced.push({ ...(form && { form: form.id }), kind: "rule", detail: `${r.code} ${r.id} on ${r.on}${r.message ? `: ${r.message}` : ""}` })
  }

  const decls = L.forms.filter((f) => (only === undefined || f.id === only) && rules.some((r) => r.startsWith(`${S.forms[f.id].rule}: `))).map((f) => S.forms[f.id].rule)
  const lines = ["%llguidance {}", ""]
  if (only !== undefined) lines.push(`start: (_t _NL)* _lead ${decls[0] ?? "_never"} _t (_NL _t)*`)
  else lines.push("start: _line (_NL _line)*", decls.length ? `_line: _lead decl _t | _t\ndecl: ${or(decls)}` : "_line: _t")
  lines.push(...SAY.rules, ...rules)
  if (only !== undefined && !decls.length) lines.push('_never: "{" _never')
  for (const [k, v] of Object.entries(TERMINALS)) if (used.has(k) || /^(_WS|_CR|_NL|_SEMI|_BOM|COMMENT)$/.test(k)) lines.push(`${k}: ${v}`)
  for (const [name, words] of Object.entries(L.enums)) if (used.has(`E_${big(name)}`)) lines.push(`E_${big(name)}: ${or(longest(words).map(q))}`)
  for (const [type, names] of Object.entries(scope ?? {})) if (used.has(`R_${big(type)}`)) lines.push(`R_${big(type)}: ${or(longest(names).map(q))}`)
  for (const form of L.forms) {
    const w = `W_${big(S.forms[form.id].rule)}`, keys = form.fields.flatMap((f) => f.keys).filter((k) => IDENT.test(k))
    if (used.has(w)) lines.push(keys.length ? `${w}: ${NAMEISH} & ~/(${longest(keys).map(esc).join("|")})/` : `${w}: ${NAMEISH}`)
  }
  if (used.has("NAME")) lines.push(`NAME: ${NAMEISH} & ~/(${longest(reservedWords(L)).map(esc).join("|")})/`)
  const text = lines.join("\n") + "\n"
  return { text, manifest: { language: L.name, hash: L.hash, profile, exact, notEnforced, bytes: new TextEncoder().encode(text).length } }
}
