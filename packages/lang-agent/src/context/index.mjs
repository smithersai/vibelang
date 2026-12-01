// Token-budgeted context slices around one type, action, rule or declared instance (design 10.8, feature 9).
import { readFileSync } from "node:fs"
import { relative, resolve } from "node:path"
import { parse } from "vibelang-lang"
import { sourceFiles } from "vibelang-lang-cli"
import { countTokens } from "vibelang-lang-cli/tokens"
import { declaredOntology } from "vibelang-lang-ontology"
import OPS from "./ops.json" with { type: "json" }
import { signatureSource } from "./signatures.mjs"

export { runtimeSignatures, signatureSource } from "./signatures.mjs"

const j5 = (v) => Array.isArray(v) ? `[${v.map(j5).join(", ")}]` : v && typeof v === "object"
  ? `{ ${Object.entries(v).map(([k, x]) => `${/^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k)}: ${j5(x)}`).join(", ")} }` : JSON.stringify(v)
const paths = (p) => p ? [p.path, ...[p.all, p.any].flat().flatMap(paths), ...paths(p.not)].filter(Boolean) : []
const heads = (r) => [...paths(r.require), ...paths(r.when)].map((p) => p.split(".")[0])
const bare = (s) => s.replace(/^\((.*)\)$/, "$1")
/** A predicate (9.1) as one expression: `format == "long" or max <= 280`. */
const pred = (p) => p.all || p.any ? `(${(p.all ?? p.any).map(pred).join(p.all ? " and " : " or ")})` : p.not ? `not ${pred(p.not)}`
  : "exists" in p ? `${p.path} ${p.exists ? "exists" : "is absent"}` : p.some || p.every ? `${p.path} ${p.some ? "some" : "every"} ${pred(p.some ?? p.every)}`
  : p.count ? `count(${p.path}) ${Object.entries(p.count).map(([k, v]) => `${OPS[k]} ${v}`).join(" and ")}`
  : Object.keys(OPS).filter((k) => k in p).map((k) => `${p.path} ${OPS[k]} ${p[k]?.path ?? j5(p[k])}`)[0]
const ruleBody = (r) => `${r.when ? `when ${bare(pred(r.when))}, ` : ""}${bare(pred(r.require))}. ${r.message}`

export async function contextSlice(loaded, options) {
  const { language: L, root } = loaded, budget = options.budget ?? 1500, focus = options.focus
  const programs = (options.files ?? sourceFiles(loaded)).map((f) => resolve(root, f))
    .map((f) => parse(L, readFileSync(f, "utf8"), { file: relative(root, f).split("\\").join("/"), hooks: loaded.hooks }))
  const { objects, links, actions } = declaredOntology(L, programs)
  const rules = [...L.rules.filter((r) => r.kind !== "action"), ...actions.filter((a) => a.declared).flatMap((a) => a.rules ?? [])]
  const formOf = (t) => L.forms.find((f) => f.type === t)
  // Declared instances: declarations that check clean, except those of forms that declare types (9.7).
  const decls = programs.flatMap((p) => p.declarations.filter((d) => d.ok && !["object", "action"].includes(L.forms.find((f) => f.id === d.form)?.emit)).map((d) => ({ d, p })))
  const where = ({ d, p }) => `${p.file}:${d.line}`
  const src = ({ d, p }) => p.source.slice(d.start, d.end)
  const inst = (x) => {
    const id = `instance:${x.d.name}${decls.filter((y) => y.d.name === x.d.name).length > 1 ? `@${where(x)}` : ""}`
    const lines = src(x).split("\n").map((l) => l.trim()).filter(Boolean)
    return [id, `instance ${x.d.name} (${where(x)}): ${lines.length < 3 ? lines.join(" ") : `${lines[0]} ${lines.slice(1, -1).join("; ")} ${lines.at(-1)}`}`]
  }
  // An optional group of a pattern (eth's `link a: T [] = ...`) prints in brackets.
  const patt = (ps) => ps.map((p) => p.optional ? `[${patt(p.optional)}]` : p.lit ?? (p.type.join?.("|") ?? `<${p.name}: ${p.type}>`)).join(" ")
  const fieldType = (f, list = f.list || f.repeat) => f.definition?.pattern ? `(${patt(f.definition.pattern)})[]`
    : f.kind === "enum" ? `${list ? "(" : ""}${L.enums[f.type].map((w) => JSON.stringify(w)).join(" | ")}${list ? ")[]" : ""}` : `${f.type ?? f.kind}${list ? "[]" : ""}`
  const shape = (t) => `${t} { ${(objects.find((x) => x.type === t)?.fields ?? []).map((f) => `${f.name}${f.required || f.definition?.default !== undefined ? "" : "?"}: ${fieldType(f)}`).join(", ")} }`
  const synopsis = (f) => {
    const h = f.definition.header ?? {}
    const head = [h.from && `[from <${f.fields.find((x) => x.name === h.from).type}>]`, h.inline && `["<${h.inline}>"]`, ...(h.parts ?? []).map((p) => `[${p.lead ? `${p.lead} ` : ""}<${p.field}>]`)]
    const body = f.fields.filter((x) => x.keys.length || x.definition.pattern).map((x) => `${[x.keys.join("|"), fieldType(x, false)].filter(Boolean).join(" ")}${x.list ? ", ..." : ""}${x.required ? " (required)" : ""}${x.repeat ? " (repeatable)" : ""}`)
    return `syntax: ${[f.keywords.join("|"), "<Name>", ...head.filter(Boolean), `{ ${body.join("; ")} }`].join(" ")}`
  }
  const via = (a, t) => a.on === t ? "" : links.find((k) => k.to === t && k.from === a.on && (a.rules ?? []).some((r) => heads(r).includes(k.field)))?.field
  // An action reached through a link shows only the rules that read that link; the others are named.
  const actionText = (a, v = "") => {
    const meta = [v && `via ${a.on}.${v}`, a.tier && `tier ${a.tier}`, a.capabilities?.length && `capabilities ${a.capabilities.join(", ")}`, a.effects && `effects ${j5(a.effects)}`].filter(Boolean)
    const rest = (a.rules ?? []).filter((r) => v && !heads(r).includes(v))
    return [`action ${a.name}${a.params ? `(${a.params.join(", ")})` : ""} on ${a.on}${meta.length ? ` (${meta.join("; ")})` : ""}${a.doc ? `: ${a.doc}` : ""}`,
      ...(a.rules ?? []).filter((r) => !rest.includes(r)).map((r) => `  allowed when ${r.code}: ${ruleBody(r)}`), ...(rest.length ? [`  also ${rest.map((r) => r.code).join(", ")} on other fields`] : []),
      ...(a.runtimeRules ?? []).map((r) => `  require ${r.condition} else ${JSON.stringify(r.message)}`)].join("\n")
  }
  const ruleText = (r) => `rule ${r.id}${r.code && r.id !== r.code ? ` (${r.code})` : ""} on ${r.on}: ${ruleBody(r)}${r.because ? ` Because: ${r.because}` : ""}`

  // What the focus names, and the type every other item is ranked around.
  const fo = objects.find((o) => o.type === focus), fa = actions.find((a) => a.name === focus)
  const fr = [...rules, ...actions.flatMap((a) => a.rules ?? [])].find((r) => r.id === focus || r.code === focus)
  const fi = decls.find((x) => x.d.name === focus)
  const type = fo?.type ?? fa?.on ?? fr?.on ?? fi?.d.type, kind = fo ? "type" : fa ? "action" : fr ? "rule" : "instance"
  if (!type) throw Object.assign(new Error(`No type, action, rule or declaration named \`${focus}\`. Types: ${objects.map((o) => o.type).join(", ")}; actions: ${actions.map((a) => a.name).join(", ") || "none"}.`), { code: "unknown-focus" })

  const items = []
  const add = (id, weight, text) => text && !items.some((i) => i.id === id) && items.push({ id, kind: id.split(":")[0], weight, text, n: items.length })
  const o = objects.find((x) => x.type === type), form = formOf(type)
  if (fo) {
    add(`focus:${type}`, 0, `type ${type}${form ? ` (form ${form.id}: ${form.keywords.join(", ")}; key ${o.key ?? "name"})` : o.declared ? ` (declared in source; key ${o.key}${o.backing ? `; backing ${o.backing}` : ""})` : ""}${o.doc ?? form?.definition.doc ? `: ${o.doc ?? form.definition.doc}` : ""}`)
    // A member declared in source shows its role and its own type (`prop supply: bigint`), not the form's field.
    for (const f of o.fields) add(`field:${type}.${f.name}`, 0, `  ${o.declared ? `${f.definition.role} ` : ""}${f.name}: ${o.declared ? fieldType(f) : f.definition ? j5(f.definition) : fieldType(f)}${f.kind === "enum" ? `  // ${f.type}: ${L.enums[f.type].join(" | ")}` : ""}`)
  } else if (fa) {
    add(`focus:${focus}`, 0, actionText({ ...fa, rules: [], runtimeRules: [] }))
    for (const r of fa.rules ?? []) add(`rule:${r.id}`, 0, ruleText(r))
    for (const r of fa.runtimeRules ?? []) add(`rule:${focus}@${r.line}`, 0, `rule ${focus}@${r.line}: require ${r.condition} else ${JSON.stringify(r.message)}`)
  } else add(`focus:${focus}`, 0, fr ? ruleText(fr) : `instance ${focus} (${where(fi)}):\n${src(fi)}`)
  for (const r of rules) if (r.on === type && r !== fr) add(`rule:${r.id}`, 0, ruleText(r))
  if (!fo) add(`link:${type}`, 1, `type ${shape(type)}`)
  for (const k of fo ? links.filter((x) => x.from === type) : []) add(`link:${type}.${k.field}`, 1, `link ${type}.${k.field} -> ${k.to}${k.many ? "[]" : ""}${k.required ? " (required)" : ""}: ${shape(k.to)}`)
  if (fr?.action) add(`action:${fr.action}`, 1, actionText(actions.find((a) => a.name === fr.action)))
  for (const n of fi ? Object.values(fi.d.fields).flatMap((s) => s.state === "ref" ? s.names : []) : []) {
    const x = decls.find((y) => y.d.name === n && y.p === fi.p) ?? decls.find((y) => y.d.name === n)
    if (x) add(...inst(x).flatMap((t, i) => i ? [1, t] : [t]))
  }
  for (const a of actions) if (a !== fa && via(a, type) !== undefined) add(`action:${a.name}`, 1, actionText(a, via(a, type)))
  if (form) add(`synopsis:${form.id}`, 1, synopsis(form))
  for (const k of fo ? links.filter((x) => x.to === type) : []) add(`inverse-link:${k.from}.${k.field}`, 2, `inverse ${k.from}.${k.field} -> ${type}${k.many ? "[]" : ""}: ${shape(k.from)}`)
  const refers = (x) => Object.values(x.d.fields).some((s) => s.state === "ref" && s.names.includes(focus))
  for (const x of decls) if (x !== fi && (fi ? refers(x) : x.d.type === type)) add(...inst(x).flatMap((t, i) => i ? [2, t] : [t]))
  const sig = await signatureSource(loaded), word = (w) => new RegExp(`(^|[^\\w$])${w.replaceAll("$", "\\$")}(?![\\w$])`)
  // A type or action declared in source (9.7) runs its bodies against the language's effect services (run.effects).
  const services = o?.declared || fa?.declared ? (L.definition.run?.effects ?? []).flatMap((e) => [e.service, e.schema]) : []
  for (const s of sig.signatures) if (word(type).test(s.text) || (fa && word(focus).test(s.text)) || services.includes(s.name)) add(`signature:${s.name}`, 3, `signature ${s.name} (${s.file}): ${s.text}`)

  // Rank by weight, then definition order (the order of `add` above). Keep the longest prefix that fits; the focus always stays.
  const ranked = items.sort((a, b) => a.weight - b.weight || a.n - b.n), dropped = (n) => ranked.slice(n).sort((a, b) => b.weight - a.weight || a.n - b.n)
  const render = (n) => [`context ${focus} (${kind}) in ${L.name} ${L.hash.slice(0, 12)}, budget ${budget} tokens`, "", ...ranked.slice(0, n).map((i) => i.text), "",
    `omitted: ${ranked.length - n} items${n < ranked.length ? ` (${dropped(n).map((i) => i.id).join(", ")})` : ""}`, ...(sig.reason ? [`signatures: unavailable (${sig.reason})`] : []), ""].join("\n")
  let n = 1
  while (n < ranked.length && countTokens(render(n + 1)) <= budget) n++
  const text = render(n), item = (i) => ({ id: i.id, kind: i.kind, weight: i.weight, tokens: countTokens(i.text) })
  return { text, tokens: countTokens(text), included: ranked.slice(0, n).map(item), omitted: dropped(n).map(item) }
}
