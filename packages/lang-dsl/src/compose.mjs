// compileComposition (lang-dsl-spec 3): the five static invariants, checked when a composition is built.
// 1 disjoint syntax slots (LK0701), 2 acyclic `target` DAG (LK0702), 3 explicit monad lattice (LK0703),
// 4 unique diagnostic prefixes and helper namespaces (LK0704), 5 additive ontology (LK0705). Bridge references
// (LK0706), file bindings (LK0707) and `compose` lists (LK0708) are checked too.
import { ORIGIN } from "./parse.mjs"

export const HOST = "typescript"
const KEYWORD_SLOTS = ["declaration", "statement", "expression", "member", "type", "color", "bind"]

export class CompositionError extends Error {
  constructor(diagnostics) {
    super(diagnostics.map((d) => `${d.code} ${d.text}`).join("\n"))
    this.name = "CompositionError"
    this.diagnostics = diagnostics
  }
}

const isDocument = (x) => x && Array.isArray(x.languages)

export function checkComposition(inputs, options = {}) {
  const languages = [], files = [], diagnostics = []
  for (const x of [].concat(inputs)) isDocument(x) ? (languages.push(...x.languages), files.push(...(x.files ?? []))) : languages.push(x)
  files.push(...(options.files ?? []))
  const where = (L, path = []) => {
    const o = L && ORIGIN.get(L), at = o ? o.locate(path) : { line: 1, column: 1 }
    return { ...(o?.file !== undefined && { file: o.file }), line: at.line, column: at.column }
  }
  const report = (code, text, L, path) => diagnostics.push({ ...where(L, path), category: "error", code, text, origin: "kit", ...(L && { language: L.name }) })
  const byName = new Map()
  for (const L of languages) byName.has(L.name) ? report("LK0708", `Language \`${L.name}\` is given twice.`, L) : byName.set(L.name, L)
  const all = [...byName.values()]
  const root = options.root ?? all[0]?.name
  if (root !== undefined && !byName.has(root)) report("LK0708", `The root language \`${root}\` is not in the composition.`)

  // compose lists: known languages, no cycles.
  for (const L of all) for (const [i, c] of (L.compose ?? []).entries()) if (!byName.has(c)) report("LK0708", `\`compose ${c}\`: no language \`${c}\` is in the composition. Pass its definition too.`, L, ["compose", i])
  const cycle = (edges) => {
    const state = new Map(), stack = []
    const visit = (n) => {
      if (state.get(n) === 2) return
      if (state.get(n) === 1) return [...stack.slice(stack.indexOf(n)), n]
      state.set(n, 1), stack.push(n)
      for (const m of edges(n)) { const c = visit(m); if (c) return c }
      stack.pop(), state.set(n, 2)
    }
    for (const n of byName.keys()) { const c = visit(n); if (c) return c }
  }
  const composeCycle = cycle((n) => (byName.get(n).compose ?? []).filter((c) => byName.has(c)))
  if (composeCycle) report("LK0708", `\`compose\` forms a cycle: ${composeCycle.join(" -> ")}.`, byName.get(composeCycle[0]), ["compose"])

  // 2. The target DAG, topologically sorted (a language before what it lowers into), the host last.
  const targetOf = (L) => L.target ?? HOST
  for (const L of all) {
    const t = targetOf(L)
    if (t !== HOST && !byName.has(t)) report("LK0702", `\`target ${t}\`: no language \`${t}\` is in the composition. Pass its definition, or target \`${HOST}\`.`, L, ["target"])
    if (t === L.name) report("LK0702", `Language \`${L.name}\` targets itself.`, L, ["target"])
  }
  const targetCycle = cycle((n) => [targetOf(byName.get(n))].filter((t) => byName.has(t) && t !== n))
  if (targetCycle) report("LK0702", `\`target\` forms a cycle: ${targetCycle.join(" -> ")}. Lowering must end in \`${HOST}\`.`, byName.get(targetCycle[0]), ["target"])
  const order = [], indeg = new Map(all.map((L) => [L.name, 0]))
  for (const L of all) if (byName.has(targetOf(L)) && targetOf(L) !== L.name) indeg.set(targetOf(L), indeg.get(targetOf(L)) + 1)
  const ready = all.filter((L) => indeg.get(L.name) === 0).map((L) => L.name)
  const rank = (n) => (n === root ? -1 : all.findIndex((L) => L.name === n))
  while (ready.length) {
    ready.sort((a, b) => rank(a) - rank(b))
    const n = ready.shift(), t = targetOf(byName.get(n))
    order.push(n)
    if (byName.has(t) && t !== n && indeg.set(t, indeg.get(t) - 1).get(t) === 0) ready.push(t)
  }
  for (const L of all) if (!order.includes(L.name)) order.push(L.name)
  order.push(HOST)

  // Bridges, merged from every language, each entry remembering who declared it.
  const bridge = { rename: [], scope: [], extends: [], lift: [], disallow: [] }
  for (const L of all) for (const k of Object.keys(bridge)) (L.bridge?.[k] ?? []).forEach((x, i) => bridge[k].push({ ...x, language: L.name, index: i }))
  const split = (ref) => { const i = ref.indexOf("."); return i < 0 ? [ref, ""] : [ref.slice(0, i), ref.slice(i + 1)] }

  // 1. Syntax slots.
  const slots = []
  for (const L of all) {
    const add = (slot, token, owner, path, context) => token && slots.push({ slot, token, language: L.name, owner, path, ...(context && { context }) })
    for (const [id, f] of Object.entries(L.forms ?? {})) for (const k of f.keywords ?? [id]) add("declaration", k, id, ["forms", id])
    for (const [id, f] of Object.entries(L.syntaxForms ?? {})) for (const k of f.keywords ?? [f.syntax.find((x) => x.lit !== undefined)?.lit ?? id]) add(f.slot ?? (/^\w/.test(k) ? "declaration" : "operator"), k, id, ["syntaxForms", id])
    ;(L.rewrite?.statements ?? []).forEach((s, i) => (s.forms ?? [null]).forEach((f) => add("statement", s.keyword, s.keyword, ["rewrite", "statements", i], f && `${L.name}.${f}`)))
    ;(L.rewrite?.literals ?? []).forEach((r, i) => r.kind === "unit" ? Object.keys(r.units).forEach((u) => add("unit", u, u, ["rewrite", "literals", i])) : add("literal", r.match, r.id, ["rewrite", "literals", i]))
    for (const [id, m] of Object.entries(L.monads ?? {})) add("color", id, id, ["monads", id]), add("bind", m.bind, id, ["monads", id, "bind"])
  }
  const refMatches = (s, ref) => { const [l, n] = split(ref); return s.language === l && (s.owner === n || s.token === n) }
  for (const r of bridge.rename) {
    const hits = slots.filter((s) => refMatches(s, r.from))
    if (!hits.length) report("LK0706", `\`rename ${r.from}\`: \`${r.from}\` names no keyword, form, statement, unit or monad.`, byName.get(r.language), ["bridge", "rename", r.index])
    hits.forEach((s) => Object.assign(s, { renamedFrom: s.token, token: r.to }))
  }
  for (const r of bridge.scope) {
    const hits = slots.filter((s) => refMatches(s, r.name)), [il, iname] = split(r.inside)
    if (!hits.length) report("LK0706", `\`scope ${r.name}\`: \`${r.name}\` names no keyword.`, byName.get(r.language), ["bridge", "scope", r.index])
    if (!slots.some((s) => s.language === il && (s.owner === iname || s.token === iname))) report("LK0706", `\`scope ... inside ${r.inside}\`: \`${r.inside}\` names no form of language \`${il}\`.`, byName.get(r.language), ["bridge", "scope", r.index])
    hits.forEach((s) => (s.context = r.inside))
  }

  // 3. The monad lattice.
  const monads = {}
  for (const L of all) for (const [id, m] of Object.entries(L.monads ?? {})) monads[`${L.name}.${id}`] = { language: L.name, name: id, bind: m.bind, parents: [] }
  const known = (ref, x, k) => ref in monads || (report("LK0703", `\`${ref}\` is not a monad of the composition (write \`<language>.<monad>\`; monads: ${Object.keys(monads).join(", ") || "none"}).`, byName.get(x.language), ["bridge", k, x.index]), false)
  const up = new Map(Object.keys(monads).map((m) => [m, new Set()]))
  for (const x of bridge.extends) if (known(x.monad, x, "extends") && known(x.base, x, "extends")) up.get(x.monad).add(x.base), monads[x.monad].parents.push(x.base)
  for (const x of bridge.lift) if (known(x.from, x, "lift") && known(x.to, x, "lift")) up.get(x.from).add(x.to)
  for (const x of bridge.disallow) known(x.a, x, "disallow"), known(x.b, x, "disallow")
  const reach = (a, b, seen = new Set()) => a === b || (!seen.has(a) && (seen.add(a), [...(up.get(a) ?? [])].some((m) => reach(m, b, seen))))
  for (const x of bridge.extends) if (x.monad in monads && x.base in monads && reach(x.base, x.monad)) report("LK0703", `\`${x.monad} extends ${x.base}\` makes the lattice cyclic.`, byName.get(x.language), ["bridge", "extends", x.index])
  const ids = Object.keys(monads), dis = (a, b) => bridge.disallow.find((x) => (x.a === a && x.b === b) || (x.a === b && x.b === a))
  for (let i = 0; i < ids.length; i++) for (const b of ids.slice(i + 1)) {
    const a = ids[i], related = reach(a, b) || reach(b, a), d = dis(a, b)
    if (related && d) report("LK0703", `\`disallow ${d.a} with ${d.b}\` contradicts the lattice, which relates them.`, byName.get(d.language), ["bridge", "disallow", d.index])
    if (!related && !d) report("LK0703", `Monads \`${a}\` and \`${b}\` meet in this composition, but no bridge relates them. Add \`${b} extends ${a}\`, \`lift ${b} -> ${a} via <fn>\` or \`disallow ${a} with ${b}\`.`, byName.get(monads[b].language), ["monads", monads[b].name])
  }

  // Slot collisions, after renames and scopes. A monad's bind may be shared by monads the lattice relates.
  const slotClass = (s) => KEYWORD_SLOTS.includes(s.slot) ? "keyword" : s.slot
  const groups = new Map()
  for (const s of slots) {
    const key = `${slotClass(s)}\u0000${s.token}\u0000${s.context ?? ""}`
    groups.set(key, [...(groups.get(key) ?? []), s])
  }
  for (const g of groups.values()) {
    const langs = [...new Set(g.map((s) => s.language))]
    if (langs.length < 2) continue
    if (g.every((s) => s.slot === "bind") && g.every((s) => g.every((o) => reach(`${s.language}.${s.owner}`, `${o.language}.${o.owner}`) || reach(`${o.language}.${o.owner}`, `${s.language}.${s.owner}`)))) continue
    const [a, b] = [g[0], g.find((s) => s.language !== g[0].language)]
    report("LK0701", `The ${slotClass(a)} \`${a.token}\` is claimed by \`${a.language}.${a.owner}\` and \`${b.language}.${b.owner}\`${a.context ? ` inside \`${a.context}\`` : ""}. Resolve it in a bridge: \`rename ${b.language}.${b.owner} -> <keyword>\` or \`scope ${b.language}.${b.owner} inside <language>.<form>\`.`, byName.get(b.language), b.path)
  }

  // 4. Diagnostic prefixes and helper namespaces.
  const diagnosticPrefixes = {}, namespaces = {}, codeOwner = new Map()
  for (const L of all) {
    if (L.codes !== undefined) {
      if (!/^[A-Z]{2,4}$/.test(L.codes) || ["LK", "TS"].includes(L.codes)) report("LK0704", `\`codes ${JSON.stringify(L.codes)}\`: a prefix is 2 to 4 capital letters and not LK or TS.`, L, ["codes"])
      else if (diagnosticPrefixes[L.codes]) report("LK0704", `The diagnostic prefix \`${L.codes}\` is used by both \`${diagnosticPrefixes[L.codes]}\` and \`${L.name}\`.`, L, ["codes"])
      else diagnosticPrefixes[L.codes] = L.name
    }
    const ns = L.prelude?.namespace ?? `__${L.name.replace(/[^\w$]/g, "")}`
    const clash = Object.entries(namespaces).find(([, v]) => v === ns)
    if (clash) report("LK0704", `The helper namespace \`${ns}\` of \`${L.name}\` is also \`${clash[0]}\`'s. Set \`prelude { namespace <unique> }\`.`, L, ["prelude"])
    namespaces[L.name] = ns
    const codes = [
      ...Object.entries(L.monads ?? {}).flatMap(([m, d]) => Object.entries(d.diagnostics ?? {}).map(([k, x]) => [x.code, ["monads", m, "diagnostics"], k])),
      ...Object.entries(L.ontology?.rules ?? {}).map(([k, r]) => [r.code, ["ontology", "rules", k], k]),
      ...Object.entries(L.ontology?.actions ?? {}).flatMap(([a, x]) => (x.allowedWhen ?? []).map((r, i) => [r.code, ["ontology", "actions", a, "allowedWhen", i], a])),
    ]
    for (const [code, path] of codes) {
      if (L.codes === undefined || !new RegExp(`^${L.codes}\\d{4}$`).test(code)) report("LK0704", `\`${code}\` is not under \`${L.name}\`'s prefix${L.codes ? ` (${L.codes} and 4 digits)` : "; declare `codes \"XX\"`"}.`, L, path)
      if (codeOwner.has(code)) report("LK0704", `The code \`${code}\` is used twice (also by \`${codeOwner.get(code)}\`).`, L, path)
      codeOwner.set(code, L.name)
    }
  }

  // 5. The additive ontology.
  const objects = {}, rules = {}, actions = {}
  const sig = (f) => `${f.type ?? "pattern"}${f.list ? "[]" : ""}`
  for (const L of all) {
    const declare = (type, fields, path) => {
      const o = objects[type]
      if (o && o.language !== L.name) return report("LK0705", `Object type \`${type}\` is declared by both \`${o.language}\` and \`${L.name}\`. One of them must \`extend object ${type}\`.`, L, path)
      const entry = (objects[type] ??= { language: L.name, extendedBy: [], fields: {} })
      for (const [n, f] of Object.entries(fields ?? {})) entry.fields[n] = { language: L.name, type: sig(f) }
    }
    for (const [id, f] of Object.entries(L.forms ?? {})) if (f.type) declare(f.type, f.fields, ["forms", id])
    for (const [t, o] of Object.entries(L.ontology?.objects ?? {})) declare(t, o.fields, ["ontology", "objects", t])
  }
  for (const L of all) {
    for (const [t, ext] of Object.entries(L.ontology?.extensions ?? {})) {
      const o = objects[t], path = ["ontology", "extensions", t]
      if (!o) { report("LK0705", `\`extend object ${t}\`: no language of the composition declares \`${t}\`.`, L, path); continue }
      o.extendedBy.push(L.name)
      for (const [n, f] of Object.entries(ext.fields ?? {})) {
        const old = o.fields[n]
        if (old && old.type !== sig(f)) report("LK0705", `\`${t}.${n}\` is \`${old.type}\` in \`${old.language}\` and \`${sig(f)}\` in \`${L.name}\`.`, L, [...path, "fields", n])
        else o.fields[n] ??= { language: L.name, type: sig(f) }
      }
    }
    for (const [id, r] of Object.entries(L.ontology?.rules ?? {})) {
      if (rules[id]) report("LK0705", `Rule \`${id}\` is declared by both \`${rules[id].language}\` and \`${L.name}\`.`, L, ["ontology", "rules", id])
      else rules[id] = { language: L.name, on: r.on, code: r.code, severity: r.severity ?? "error" }
      if (!objects[r.on]) report("LK0705", `Rule \`${id}\` is on \`${r.on}\`, which no language of the composition declares.`, L, ["ontology", "rules", id])
    }
    for (const [id, a] of Object.entries(L.ontology?.actions ?? {})) {
      if (actions[id]) report("LK0705", `Action \`${id}\` is declared by both \`${actions[id].language}\` and \`${L.name}\`.`, L, ["ontology", "actions", id])
      else actions[id] = { language: L.name, on: a.on }
      if (!objects[a.on]) report("LK0705", `Action \`${id}\` is on \`${a.on}\`, which no language of the composition declares.`, L, ["ontology", "actions", id])
    }
  }

  // File bindings: known languages, one canonical virtual file each.
  const seen = new Set()
  for (const b of files) {
    const key = `${b.glob}\u0000${b.directive ?? ""}`, at = `file ${JSON.stringify(b.glob)}${b.directive ? ` when directive ${JSON.stringify(b.directive)}` : ""}`
    if (seen.has(key)) report("LK0707", `\`${at}\` is bound twice.`)
    seen.add(key)
    const names = new Set()
    for (const v of b.virtuals) {
      if (names.has(v.name)) report("LK0707", `\`${at}\`: virtual \`${v.name}\` is declared twice.`)
      names.add(v.name)
      if (v.language && !byName.has(v.language)) report("LK0707", `\`${at}\`: virtual \`${v.name}\` runs \`${v.language}\`, which is not in the composition.`)
    }
    const main = b.virtuals.filter((v) => v.language && !v.supplemental)
    if (main.length !== 1) report("LK0707", `\`${at}\` needs exactly one canonical virtual file (\`virtual main.ts = <language>(self)\`, not supplemental); it has ${main.length}.`)
  }

  const ok = !diagnostics.length
  const strip = ({ index, ...x }) => x
  const composition = ok ? {
    kit: 1,
    root,
    order,
    languages: Object.fromEntries(order.filter((n) => n !== HOST).map((n) => [n, byName.get(n)])),
    bridge: Object.fromEntries(Object.entries(bridge).map(([k, v]) => [k, v.map(strip)])),
    files,
    monadLattice: { monads, extends: bridge.extends.map(({ monad, base }) => ({ monad, base })), lifts: bridge.lift.map(({ from, to, via }) => ({ from, to, via })), disallow: bridge.disallow.map(({ a, b }) => ({ a, b })) },
    diagnosticPrefixes,
    namespaces,
    slots: slots.map(({ path, ...s }) => s),
    ontology: { objects, rules, actions },
  } : undefined
  return { ...(composition && { composition }), diagnostics }
}

/** Throws CompositionError with every diagnostic. */
export function compileComposition(inputs, options) {
  const { composition, diagnostics } = checkComposition(inputs, options)
  if (!composition) throw new CompositionError(diagnostics)
  return composition
}
