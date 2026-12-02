// Token-budgeted context slices (design 10.8, feature 9); see index.d.mts.
import { readFileSync } from "node:fs"
import { relative, resolve } from "node:path"
import { parse } from "vibelang-lang"
import { sourceFiles } from "vibelang-lang-cli"
import { countTokens } from "vibelang-lang-cli/tokens"
import { declaredOntology } from "vibelang-lang-ontology"
import OPS from "./ops.json" with { type: "json" }
import { signatureSource } from "./signatures.mjs"
import T from "./text.json" with { type: "json" }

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
const fail = (code, v) => { throw Object.assign(new Error(T[code].replace(/%(\w+)/g, (_, k) => v[k])), { code }) }

export async function contextSlice(loaded, options) {
  const { language: L, root } = loaded, budget = options.budget ?? 1500, focus = options.focus, rel = (f) => relative(root, f).split("\\").join("/")
  // Test inputs (design 4) are not the project's declarations.
  const programs = (options.files ?? sourceFiles(loaded).filter((f) => !rel(f).split("/").some((d) => T.testDirs.includes(d)))).map((f) => resolve(root, f))
    .map((f) => parse(L, readFileSync(f, "utf8"), { file: rel(f), hooks: loaded.hooks }))
  const { objects, links, actions } = declaredOntology(L, programs), items = [], word = (w) => new RegExp(`(^|[^\\w$])${w.replaceAll("$", "\\$")}(?![\\w$])`)
  const add = (id, weight, text) => text && !items.some((i) => i.id === id) && items.push({ id, kind: id.split(":")[0], weight, text, n: items.length })
  // Instances: clean declarations of forms that declare no type (9.7), by form in definition order, then by name. A
  // reference names a declaration of its own module.
  const decls = programs.flatMap((p) => p.declarations.map((d) => ({ d, p, f: L.forms.findIndex((f) => f.id === d.form) })))
    .filter((x) => x.d.ok && !["object", "action"].includes(L.forms[x.f]?.emit)).sort((a, b) => a.f - b.f || (a.d.name > b.d.name) - (a.d.name < b.d.name))
  const where = ({ d, p }) => `${p.file}:${d.line}`, src = ({ d, p }) => p.source.slice(d.start, d.end)
  const refs = (x) => Object.values(x?.d.fields ?? {}).flatMap((s) => s.names ?? [])
  const named = (n, p) => decls.find((y) => y.d.name === n && y.p === p)
  const iid = (x) => `${x.d.name}${decls.filter((y) => y.d.name === x.d.name)[1] ? `@${where(x)}` : ""}`
  const inst = (x, w, l = src(x).split("\n").map((t) => t.trim()).filter(Boolean)) => add(`instance:${iid(x)}`, w, `instance ${x.d.name} (${where(x)}): ${l[2] ? `${l[0]} ${l.slice(1, -1).join("; ")} ${l.at(-1)}` : l.join(" ")}`)
  // An optional group of a pattern (eth's `link a: T [] = ...`) prints in brackets.
  const patt = (ps) => ps.map((p) => p.optional ? `[${patt(p.optional)}]` : p.lit ?? (p.type.join?.("|") ?? `<${p.name}: ${p.type}>`)).join(" ")
  const fieldType = (f, list = f.list || f.repeat) => f.definition?.pattern ? `(${patt(f.definition.pattern)})[]`
    : f.kind === "enum" ? `${list ? "(" : ""}${L.enums[f.type].map((w) => JSON.stringify(w)).join(" | ")}${list ? ")[]" : ""}` : `${f.type ?? f.kind}${list ? "[]" : ""}`
  const shape = (t) => `${t} { ${(objects.find((x) => x.type === t)?.fields ?? []).map((f) => `${f.name}${f.required || f.definition?.default !== undefined ? "" : "?"}: ${fieldType(f)}`).join(", ")} }`
  const synopsis = (f, h = f.definition.header ?? {}) => `syntax: ${[f.keywords.join("|"), "<Name>", h.from && `[from <${f.fields.find((x) => x.name === h.from).type}>]`,
    h.inline && `["<${h.inline}>"]`, ...(h.parts ?? []).map((p) => `[${p.lead ? `${p.lead} ` : ""}<${p.field}>]`), `{ ${f.fields.filter((x) => x.keys.length || x.definition.pattern)
      .map((x) => `${[x.keys.join("|"), fieldType(x, false)].filter(Boolean).join(" ")}${x.list ? ", ..." : ""}${x.required ? " (required)" : ""}${x.repeat ? " (repeatable)" : ""}`).join("; ")} }`].filter(Boolean).join(" ")}`
  const via = (a, t) => a.on === t ? "" : links.find((k) => k.to === t && k.from === a.on && (a.rules ?? []).some((r) => heads(r).includes(k.field)))?.field
  const req = (r) => `require ${r.condition} else ${JSON.stringify(r.message)}`
  // An action reached through a link shows only the rules that read that link; the others are named.
  const actionText = (a, v = "") => {
    const meta = [v && `via ${a.on}.${v}`, a.tier && `tier ${a.tier}`, a.capabilities?.length && `capabilities ${a.capabilities.join(", ")}`, a.effects && `effects ${j5(a.effects)}`].filter(Boolean)
    const rest = (a.rules ?? []).filter((r) => v && !heads(r).includes(v))
    return [`action ${a.name}${a.params ? `(${a.params.join(", ")})` : ""} on ${a.on}${meta.length ? ` (${meta.join("; ")})` : ""}${a.doc ? `: ${a.doc}` : ""}`,
      ...(a.rules ?? []).filter((r) => !rest.includes(r)).map((r) => `  allowed when ${r.code}: ${ruleBody(r)}`), ...(rest.length ? [`  also ${rest.map((r) => r.code).join(", ")} on other fields`] : []),
      ...(a.runtimeRules ?? []).map((r) => `  ${req(r)}`)].join("\n")
  }
  const ruleText = (r) => r.condition ? `rule ${r.id}: ${req(r)}` : `rule ${r.id}${r.code && r.id !== r.code ? ` (${r.code})` : ""} on ${r.on}: ${ruleBody(r)}${r.because ? ` Because: ${r.because}` : ""}`

  // A type, action or rule, else an instance: `Will`, `instance:Will`, `Will@examples/a.tweet:8`.
  const [, pre, name, at] = /^(instance:)?([^@]*)@?(.*)$/.exec(focus), only = !pre && !at
  const fo = only && objects.find((o) => o.type === name), fa = only && actions.find((a) => a.name === name), fr = only && L.rules.find((r) => r.id === name || r.code === name)
  const fis = fo || fa || fr ? [] : decls.filter((x) => x.d.name === name && (!at || where(x) === at)), fi = fis[0]
  if (fis[1]) fail("ambiguous-focus", { focus, n: fis.length, ids: fis.map(iid).join(", ") })
  const type = fo?.type ?? fa?.on ?? fr?.on ?? fi?.d.type
  if (!type) fail("unknown-focus", { focus, types: objects.map((o) => o.type).join(", "), actions: actions.map((a) => a.name).join(", ") || "none" })

  const o = objects.find((x) => x.type === type), form = L.forms.find((f) => f.type === type)
  if (fo) {
    add(`focus:${type}`, 0, `type ${type}${form ? ` (form ${form.id}: ${form.keywords.join(", ")}; key ${o.key ?? "name"})` : o.declared ? ` (declared in source; key ${o.key}${o.backing ? `; backing ${o.backing}` : ""})` : ""}${o.doc ?? form?.definition.doc ? `: ${o.doc ?? form.definition.doc}` : ""}`)
    for (const f of o.fields) add(`field:${type}.${f.name}`, 0, `  ${o.declared ? `${f.definition.role} ${f.name}: ${fieldType(f)}` : `${f.name}: ${f.definition ? j5(f.definition) : fieldType(f)}`}${f.kind === "enum" ? `  // ${f.type}: ${L.enums[f.type].join(" | ")}` : ""}`)
  } else if (fa) {
    add(`focus:${focus}`, 0, actionText({ ...fa, rules: [], runtimeRules: [] }))
    for (const r of [...fa.rules ?? [], ...(fa.runtimeRules ?? []).map((r) => ({ ...r, id: `${name}@${r.line}` }))]) add(`rule:${r.id}`, 0, ruleText(r))
  } else add(`focus:${focus}`, 0, fr ? ruleText(fr) : `instance ${name} (${where(fi)}):\n${src(fi)}`)
  for (const r of L.rules) if (r.on === type && r !== fr && r.kind !== "action") add(`rule:${r.id}`, 0, ruleText(r))
  if (!fo) add(`link:${type}`, 1, `type ${shape(type)}`)
  for (const k of fo ? links : []) if (k.from === type) add(`link:${type}.${k.field}`, 1, `link ${type}.${k.field} -> ${k.to}${k.many ? "[]" : ""}${k.required ? " (required)" : ""}: ${shape(k.to)}`)
  if (fr?.action) add(`action:${fr.action}`, 1, actionText(actions.find((a) => a.name === fr.action)))
  for (const n of refs(fi)) named(n, fi.p) && inst(named(n, fi.p), 1)
  for (const a of actions) if (a !== fa && via(a, type) !== undefined) add(`action:${a.name}`, 1, actionText(a, via(a, type)))
  if (form) add(`synopsis:${form.id}`, 1, synopsis(form))
  for (const k of fo ? links : []) if (k.to === type) add(`inverse-link:${k.from}.${k.field}`, 2, `inverse ${k.from}.${k.field} -> ${type}${k.many ? "[]" : ""}: ${shape(k.from)}`)
  for (const x of decls) if (x !== fi && (fi ? refs(x).some((n) => named(n, x.p) === fi) : x.d.type === type)) inst(x, 2)
  const sig = await signatureSource(loaded)
  // A type or action declared in source (9.7) runs against the run.effects services.
  const services = o?.declared || fa?.declared ? (L.definition.run?.effects ?? []).flatMap((e) => [e.service, e.schema]) : []
  for (const s of sig.signatures) if (word(type).test(s.text) || (fa && word(name).test(s.text)) || services.includes(s.name)) add(`signature:${s.name}`, 3, `signature ${s.name} (${s.file}): ${s.text}`)

  // Rank by weight, then `add` order; keep the longest prefix that fits (the focus always stays).
  const ranked = items.sort((a, b) => a.weight - b.weight || a.n - b.n), dropped = (n) => ranked.slice(n).sort((a, b) => b.weight - a.weight || a.n - b.n)
  const render = (n, k = ranked.length - n) => [`context ${focus} (${fo ? "type" : fa ? "action" : fr ? "rule" : "instance"}) in ${L.name} ${L.hash.slice(0, 12)}, budget ${budget} tokens`, "", ...ranked.slice(0, n).map((i) => i.text), "",
    `omitted: ${k} item${k === 1 ? "" : "s"}${k ? ` (${dropped(n).map((i) => i.id).join(", ")})` : ""}`, ...(sig.reason ? [`signatures: unavailable (${sig.reason})`] : []), ""].join("\n")
  let n = 1
  while (n < ranked.length && countTokens(render(n + 1)) <= budget) n++
  const text = render(n), item = (i) => ({ id: i.id, kind: i.kind, weight: i.weight, tokens: countTokens(i.text) })
  return { text, tokens: countTokens(text), included: ranked.slice(0, n).map(item), omitted: dropped(n).map(item) }
}
