// What the PortSlice gate keeps of the ontology the Gate accepted: the port may add forms, objects, fields and
// rules, but every object type, field, link, enum value, action and rule code of the accepted draft stays.

/** The parts of a validated language the gate keeps across the port: object types, links, enums, actions, rules. */
export function ontologyOf(language) {
  return {
    objects: language.objects.map((o) => ({ type: o.type, key: o.key, fields: o.fields.map(({ name, kind, type, list, required }) => ({ name, kind, ...(type ? { type } : {}), list, required })) })),
    links: language.links.map(({ from, field, to, many, required }) => ({ from, field, to, many, required })),
    enums: language.enums,
    actions: language.actions.map((a) => ({ name: a.name, on: a.on, tier: a.tier, capabilities: a.capabilities ?? [], codes: (a.rules ?? []).map((r) => r.code) })),
    rules: [...new Set(language.rules.map((r) => r.code))],
  }
}

const shape = (f) => `${f.kind}${f.type ? `<${f.type}>` : ""}${f.list ? "[]" : ""}${f.required ? "!" : ""}`

/**
 * What the port dropped or changed of the accepted ontology (both from ontologyOf). Additions are free. An object's
 * key field may be gone when its identity became the declaration's name (a form type).
 */
export function ontologyLost(accepted, ported) {
  const lost = []
  const objects = new Map(ported.objects.map((o) => [o.type, o]))
  for (const o of accepted.objects) {
    const q = objects.get(o.type)
    if (!q) {
      lost.push(`object ${o.type} is gone`)
      continue
    }
    const fields = new Map(q.fields.map((f) => [f.name, f]))
    for (const f of o.fields) {
      const g = fields.get(f.name)
      if (!g && f.name === o.key) continue
      if (!g) lost.push(`field ${o.type}.${f.name} is gone`)
      else if (shape(g) !== shape(f)) lost.push(`field ${o.type}.${f.name} changed from ${shape(f)} to ${shape(g)}`)
    }
  }
  const links = new Set(ported.links.map((l) => JSON.stringify(l)))
  for (const l of accepted.links) if (!links.has(JSON.stringify(l))) lost.push(`link ${l.from}.${l.field} -> ${l.to}${l.many ? " (many)" : ""}${l.required ? " (required)" : ""} is gone or changed`)
  for (const [name, values] of Object.entries(accepted.enums)) {
    const kept = ported.enums[name]
    if (!kept) lost.push(`enum ${name} is gone`)
    else for (const v of values) if (!kept.includes(v)) lost.push(`enum value ${name}.${v} is gone`)
  }
  const actions = new Map(ported.actions.map((a) => [a.name, a]))
  for (const a of accepted.actions) {
    const b = actions.get(a.name)
    if (!b) lost.push(`action ${a.name} is gone`)
    else if (b.on !== a.on || b.tier !== a.tier || a.capabilities.some((c) => !b.capabilities.includes(c))) lost.push(`action ${a.name} changed: on ${a.on} -> ${b.on}, tier ${a.tier} -> ${b.tier}, capabilities ${a.capabilities.join(" ")} -> ${b.capabilities.join(" ")}`)
  }
  const rules = new Set(ported.rules)
  for (const code of accepted.rules) if (!rules.has(code)) lost.push(`rule ${code} is gone`)
  return lost
}
