// The `.lang` formatter: LangDocument -> canonical text. parseLang(formatLang(doc)).document deep-equals doc.
// A language with an `extension` and no file binding that gives it gets `file "*.ext" { virtual main.ts = name(self) }`.
const WORD = /^[A-Za-z_$][\w$]*(?:-[A-Za-z_$][\w$]*)*$/
const KEYWORDS = new Set(["true", "false", "none", "and", "or", "not", "in", "all", "any"])
export const q = (s) => /\\/.test(s) && !/['\n\r]/.test(s) ? `'${s}'` : JSON.stringify(s)
const w = (s) => WORD.test(s) && !KEYWORDS.has(s) ? s : q(s)
const lit = (v) => Array.isArray(v) ? `[${v.map(lit).join(", ")}]` : typeof v === "string" ? q(v) : String(v)
const type = (t) => Array.isArray(t) ? lit(t) : t
const operand = (v) => v && typeof v === "object" && !Array.isArray(v) ? v.path : lit(v)
const CMP = { equals: "==", notEquals: "!=", gt: ">", gte: ">=", lt: "<", lte: "<=" }

const group = (x) => x.oneOf ? `(${x.oneOf.map(pattern).join(" | ")})` : undefined
export const pattern = (parts) => parts.map((x) => x.oneOf ? group(x) : x.optional ? `${x.optional.length === 1 && x.optional[0].oneOf ? group(x.optional[0]) : `(${pattern(x.optional)})`}?` : x.lit !== undefined ? q(x.lit) : x.type === undefined ? x.name : `${x.name}: ${type(x.type)}`).join(" ")

export function pred(p, inside) {
  const many = (k, glue) => {
    const xs = p[k]
    if (xs.length < 2) return `${k}(${xs.map((x) => pred(x)).join(", ")})`
    const text = xs.map((x) => pred(x, glue === " and " || x.any ? "and" : "or")).join(glue)
    return inside && (inside === "and" || glue === " or ") ? `(${text})` : text
  }
  if (p.all) return many("all", " and ")
  if (p.any) return many("any", " or ")
  if (p.not) return `not ${pred(p.not, "and")}`
  for (const [k, op] of Object.entries(CMP)) if (k in p) return `${p.path} ${op} ${operand(p[k])}`
  if ("in" in p) return `${p.path} in ${lit(p.in)}`
  if ("exists" in p) return `${p.path} ${p.exists ? "exists" : "absent"}`
  if ("includes" in p) return `${p.path} includes ${lit(p.includes)}`
  if ("matches" in p) return `${p.path} matches ${q(p.matches)}`
  if (p.some || p.every) return `${p.path} ${p.some ? "some" : "every"} (${pred(p.some ?? p.every)})`
  return `${p.path} count ${Object.entries(p.count).map(([k, n]) => `${{ equals: "==", gte: ">=", lte: "<=" }[k]} ${n}`).join(" ")}`
}

function fieldDefault(d) {
  if (d && typeof d === "object" && !Array.isArray(d)) {
    if (d.const !== undefined) return `const ${d.const}`
    if (d.keyword) return `keyword { ${Object.entries(d.keyword).map(([k, v]) => `${k}: ${lit(v)}`).join(", ")} }`
    return `when ${Object.entries(d.when).map(([k, v]) => `${k} == ${lit(v)}`).join(" and ")} then ${lit(d.then)} else ${lit(d.else)}`
  }
  return lit(d)
}

function field(name, f, pad) {
  let head = `field ${name}`
  if (f.pattern) head += `: (${pattern(f.pattern)})`
  else if (f.type !== undefined) head += `: ${type(f.type)}`
  for (const k of ["list", "repeat", "required", "inBody"]) if (f[k]) head += ` ${k}`
  if (f.key !== undefined) head += ` key ${f.key === false ? "none" : Array.isArray(f.key) ? (f.key.length === 1 ? `[${q(f.key[0])}]` : f.key.map(w).join(", ")) : w(f.key)}`
  if (f.default !== undefined) head += ` = ${fieldDefault(f.default)}`
  for (const k of ["role", "loader", "collect"]) if (f[k] !== undefined) head += ` ${k} ${f[k]}`
  if (f.dialect !== undefined) head += ` dialect ${typeof f.dialect === "string" ? f.dialect : `by ${f.dialect.by} { ${Object.entries(f.dialect.of).map(([k, v]) => `${k}: ${v}`).join(", ")} }`}`
  const extra = ["doc", "error", "as"].filter((k) => f[k] !== undefined)
  if (!extra.length) return `${pad}${head}`
  return `${pad}${head} {\n${extra.map((k) => `${pad}  ${k} ${q(f[k])}`).join("\n")}\n${pad}}`
}
const fields = (fs, pad) => Object.entries(fs ?? {}).map(([n, f]) => field(n, f, pad))

function rule(r, pad) {
  const lines = [`code ${r.code}`]
  if (r.severity) lines.push(`severity ${r.severity}`)
  if (r.when) lines.push(`when ${pred(r.when)}`)
  lines.push(`require ${pred(r.require)}`)
  if (r.at !== undefined) lines.push(`at ${r.at}`)
  lines.push(`message ${q(r.message)}`)
  if (r.because !== undefined) lines.push(`because ${q(r.because)}`)
  if (r.fix) lines.push(`fix replace ${r.fix.replace} with ${q(r.fix.with)}${r.fix.description !== undefined ? ` description ${q(r.fix.description)}` : ""}`)
  return `{\n${lines.map((l) => `${pad}  ${l}`).join("\n")}\n${pad}}`
}

function form(id, f, pad) {
  const out = []
  if (f.keywords) out.push(`keywords ${f.keywords.map(w).join(", ")}`)
  if (f.slot) out.push(`slot ${f.slot}`)
  if (f.type) out.push(`type ${f.type}`)
  if (f.doc !== undefined) out.push(`doc ${q(f.doc)}`)
  if (f.extern !== undefined) out.push(`extern ${f.extern}`)
  if (f.header) out.push(`header ${[...(f.header.from !== undefined ? [`from ${f.header.from}`] : []), ...(f.header.inline !== undefined ? [`inline ${f.header.inline}`] : []), ...(f.header.parts ?? []).map((x) => x.lead !== undefined ? `${q(x.lead)} ${x.field}` : x.field)].join(", ")}`)
  if (f.positional) out.push(`positional ${f.positional}`)
  if (f.body) out.push(`body ${f.body}`)
  const e = f.emit
  if (e === "record") out.push("emit record")
  else if (e?.hook) out.push(`emit hook ${e.hook}`)
  else if (e?.call !== undefined) out.push(`emit call ${q(e.call)}${e.meta !== undefined ? ` meta ${q(e.meta)}` : ""}${e.body !== undefined ? ` body ${e.body}` : ""}${e.prefix !== undefined ? ` prefix ${q(e.prefix)}` : ""}`)
  else if (e?.ontology) out.push(`emit ontology ${e.ontology}${e.backing !== undefined ? ` backing ${q(e.backing)}` : ""}${e.lead !== undefined ? ` lead ${q(e.lead)}` : ""}`)
  if (f.syntax) out.push(`syntax ${pattern(f.syntax)}`)
  if (f.lower !== undefined) out.push(`lower via ${q(f.lower)}`)
  const lines = [...out.map((l) => `${pad}  ${l}`), ...fields(f.fields, `${pad}  `)]
  return `${pad}form ${id} {\n${lines.join("\n")}\n${pad}}`
}

function monad(id, m, pad) {
  const out = [`bind ${m.bind}`]
  if (m.doc !== undefined) out.push(`doc ${q(m.doc)}`)
  if (m.combinators) out.push(`combinators ${Object.entries(m.combinators).map(([k, v]) => `${k} -> ${v}`).join(", ")}`)
  if (m.throw !== undefined) out.push(`throw -> ${m.throw}`)
  if (m.type !== undefined) out.push(`type ${m.type}`)
  if (m.return !== undefined) out.push(`return ${m.return}`)
  if (m.lower) out.push(`lower ${Object.entries(m.lower).map(([k, v]) => `${k} ${v}`).join(", ")}`)
  if (m.explicitColor !== undefined) out.push(`explicitColor ${m.explicitColor}`)
  if (m.disallow) out.push(`disallow ${m.disallow.join(", ")}`)
  const lines = out.map((l) => `${pad}  ${l}`)
  if (m.diagnostics) lines.push(`${pad}  diagnostics {`, ...Object.entries(m.diagnostics).map(([k, d]) => `${pad}    ${k} ${d.code} ${q(d.message)}`), `${pad}  }`)
  return `${pad}monad ${id} {\n${lines.join("\n")}\n${pad}}`
}

function object(kw, n, o, pad) {
  const inner = [...["key", "title"].filter((k) => o[k] !== undefined).map((k) => `${pad}  ${k} ${o[k]}`), ...(o.doc !== undefined ? [`${pad}  doc ${q(o.doc)}`] : []), ...fields(o.fields, `${pad}  `)]
  return inner.length || kw !== "object" ? `${pad}${kw} ${n} {\n${inner.join("\n")}\n${pad}}` : `${pad}${kw} ${n}`
}

function ontology(O, pad) {
  const out = []
  for (const [n, o] of Object.entries(O.objects ?? {})) out.push(object("object", n, o, pad))
  for (const [n, o] of Object.entries(O.extensions ?? {})) out.push(object("extend object", n, o, pad))
  if (O.reserved) out.push(`${pad}reserved ${O.reserved.join(", ")}`)
  if (O.constructors) out.push(`${pad}constructors { ${Object.entries(O.constructors).map(([k, v]) => `${k} ${v}`).join(", ")} }`)
  for (const [n, r] of Object.entries(O.rules ?? {})) out.push(`${pad}rule ${n} on ${r.on} ${rule(r, pad)}`)
  for (const [n, a] of Object.entries(O.actions ?? {})) {
    const inner = []
    if (a.doc !== undefined) inner.push(`doc ${q(a.doc)}`)
    if (a.tier) inner.push(`tier ${a.tier}`)
    if (a.capabilities) inner.push(`capabilities ${lit(a.capabilities)}`)
    if (a.effects) inner.push(`effects { ${Object.entries(a.effects).map(([k, v]) => `${k} ${lit(v)}`).join(", ")} }`)
    const lines = [...inner.map((l) => `${pad}  ${l}`), ...(a.allowedWhen ?? []).map((r) => `${pad}  allowedWhen ${rule(r, `${pad}  `)}`)]
    out.push(lines.length ? `${pad}action ${n} on ${a.on} {\n${lines.join("\n")}\n${pad}}` : `${pad}action ${n} on ${a.on}`)
  }
  return out
}

const blockOf = (kw, lines, pad) => `${pad}${kw} {\n${lines.map((l) => `${pad}  ${l}`).join("\n")}\n${pad}}`

function language(L) {
  const pad = "  ", out = []
  const line = (s) => out.push(`${pad}${s}`)
  if (L.target !== undefined) line(`target ${L.target}`)
  if (L.codes !== undefined) line(`codes ${q(L.codes)}`)
  if (L.doc !== undefined) line(`doc ${q(L.doc)}`)
  if (L.runtime) line(`runtime ${q(L.runtime.module)}${L.runtime.dev !== undefined ? ` dev ${q(L.runtime.dev)}` : ""}`)
  if (L.compiler !== undefined) line(`compiler ${q(L.compiler)}`)
  if (L.exportAll !== undefined) line(`exportAll ${L.exportAll}`)
  if (L.nameField !== undefined) line(`nameField ${L.nameField === false ? "false" : w(L.nameField)}`)
  if (typeof L.hooks === "string") line(`hooks ${q(L.hooks)}`)
  else if (L.hooks) out.push(blockOf("hooks", Object.entries(L.hooks).map(([k, v]) => `${k} via ${q(v)}`), pad))
  if (L.compose) line(`compose ${L.compose.join(", ")}`)
  const pre = L.prelude
  if (pre) out.push(blockOf("prelude", [...(pre.namespace !== undefined ? [`namespace ${pre.namespace}`] : []), ...(pre.values ? [`values ${pre.values.join(", ")}`] : []), ...(pre.types ? [`types ${pre.types.join(", ")}`] : [])], pad))
  for (const [n, vs] of Object.entries(L.enums ?? {})) line(`enum ${n} { ${vs.join(", ")} }`)
  for (const [n, l] of Object.entries(L.loaders ?? {})) line(`loader ${n}${l.module !== undefined ? ` ${q(l.module)}` : ""}${l.hook !== n ? ` hook ${l.hook}` : ""} version ${q(l.version)}${l.options ? ` options { ${Object.entries(l.options).map(([k, v]) => `${k}: ${lit(v)}`).join(", ")} }` : ""}`)
  for (const r of L.rewrite?.literals ?? []) {
    if (r.kind === "match") line(`rewrite match ${r.id} ${q(r.match)} as ${q(r.as)}${r.hook !== undefined ? ` hook ${r.hook}` : ""}`)
    else out.push(blockOf(`rewrite unit ${r.type}`, Object.entries(r.units).map(([k, u]) => `${k} = ${"decimals" in u ? `1e${u.decimals}` : u.times}`), pad))
  }
  for (const s of L.rewrite?.statements ?? []) line(`rewrite stmt ${s.keyword} ${pattern(s.pattern)}${s.forms ? ` in ${s.forms.join(", ")}` : ""} -> ${q(s.as)}`)
  for (const [id, f] of Object.entries(L.forms ?? {})) out.push(form(id, f, pad))
  for (const [id, f] of Object.entries(L.syntaxForms ?? {})) out.push(form(id, f, pad))
  for (const [id, m] of Object.entries(L.monads ?? {})) out.push(monad(id, m, pad))
  if (L.ontology) out.push(`${pad}ontology {\n${ontology(L.ontology, `${pad}  `).join("\n")}\n${pad}}`)
  const b = L.bridge
  if (b) out.push(blockOf("bridge", [
    ...(b.rename ?? []).map((x) => `rename ${x.from} -> ${x.to}`),
    ...(b.scope ?? []).map((x) => `scope ${x.name} inside ${x.inside}`),
    ...(b.extends ?? []).map((x) => `${x.monad} extends ${x.base}`),
    ...(b.lift ?? []).map((x) => `lift ${x.from} -> ${x.to} via ${x.via}`),
    ...(b.disallow ?? []).map((x) => `disallow ${x.a} with ${x.b}`),
  ], pad))
  const r = L.run
  if (r) out.push(blockOf("run", [
    ...(r.call !== undefined ? [`call ${r.call}`] : []),
    ...(r.provide !== undefined ? [`provide ${r.provide}`] : []),
    ...(r.options ? [`options { ${Object.entries(r.options).map(([k, v]) => `${k}: ${v}`).join(", ")} }`] : []),
    ...(r.provideOptions ? [`provideOptions { ${Object.entries(r.provideOptions).map(([k, v]) => `${k}: ${v.flag} ${v.type}${v.negate ? " negate" : ""}`).join(", ")} }`] : []),
    ...(r.effects ? [`effects ${r.effects.map((e) => typeof e === "string" ? e : `${e.service} schema ${e.schema}`).join(", ")}`] : []),
  ], pad))
  const s = L.skill
  if (s) out.push(blockOf("skill", [...(s.budget !== undefined ? [`budget ${s.budget}`] : []), ...(s.donts ?? []).map((d) => `dont ${q(d)}`), ...Object.entries(s.examples ?? {}).map(([k, v]) => `example ${k} ${q(v)}`)], pad))
  const c = L.cli
  if (c) out.push(blockOf("cli", [...(c.bin !== undefined ? [`bin ${q(c.bin)}`] : []), ...Object.entries(c.commands ?? {}).map(([k, v]) => {
    const inner = [...(v.usage !== undefined ? [`usage ${q(v.usage)}`] : []), ...(v.subcommands ? [`subcommands ${v.subcommands.map(w).join(", ")}`] : []), ...(v.flags ? [`flags ${v.flags.map(w).join(", ")}`] : [])]
    return `command ${w(k)} ${q(v.summary)}${inner.length ? ` { ${inner.join("; ")} }` : ""}`
  })], pad))
  return `language ${L.name} {\n${out.join("\n")}\n}\n`
}

const source = (s) => s.self ? "self" : s.blocks !== undefined ? `blocks(${q(s.blocks)})` : `extract(${source(s.from)}, ${w(s.extract)})`
const file = (b) => `file ${q(b.glob)}${b.directive !== undefined ? ` when directive ${q(b.directive)}` : ""} {\n${b.virtuals.map((v) => `  virtual ${v.name} = ${v.language ? `${v.language}(${source(v.source)})` : source(v.source)}${v.supplemental ? " supplemental" : ""}`).join("\n")}\n}\n`

export function formatLang(document) {
  const files = [...(document.files ?? [])]
  const gives = (L) => files.some((f) => !f.directive && f.glob === `*${L.extension}` && f.virtuals.some((v) => v.language === L.name && v.source.self && !v.supplemental))
  for (const L of document.languages ?? []) if (L.extension && !gives(L)) files.push({ glob: `*${L.extension}`, virtuals: [{ name: "main.ts", language: L.name, source: { self: true } }] })
  return [...(document.languages ?? []).map(language), ...files.map(file)].join("\n")
}
