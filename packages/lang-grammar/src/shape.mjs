// What the three grammar exporters and the differential's verdict need to know about each form (design 5, 6).
const PRIMITIVE = ["string", "int", "number", "boolean", "word"]
const IDENT = /^[A-Za-z_$][\w$]*$/
const ruleName = (s, taken) => {
  let base = s.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "").toLowerCase() || "x"
  if (/^\d/.test(base)) base = `f_${base}`
  let name = base
  for (let i = 2; taken.has(name); i++) name = `${base}_${i}`
  taken.add(name)
  return name
}

/** Words the grammars refuse as a declaration name or reference: form keywords, `export`, and header words. */
export function reservedWords(language) {
  const words = new Set(["export", ...language.forms.flatMap((f) => f.keywords)])
  for (const f of language.forms) {
    const h = f.definition.header ?? {}
    if (h.from) words.add("from")
    for (const p of h.parts ?? []) if (p.lead && IDENT.test(p.lead)) words.add(p.lead)
  }
  return [...words].sort()
}

export function shape(language) {
  const kind = (type) => PRIMITIVE.includes(type) ? type : type.startsWith("code:") ? "code" : language.enums[type] ? "enum" : "ref"
  const code = (type) => type.startsWith("code:") ? type.slice(5) : type
  const taken = new Set(["start", "decl", "export"]), forms = {}
  for (const form of language.forms) {
    const def = form.definition, h = def.header ?? {}, field = (name) => form.fields.find((f) => f.name === name)
    const inHeader = new Set([h.from, h.inline, ...(h.parts ?? []).map((p) => p.field)])
    const isBody = (f) => f.keys.length > 0 || f.name === def.positional || (f.kind === "pattern" && !f.keys.length)
    const opaque = form.fields.find((f) => f.kind === "code" && (f.type === "block" || f.type === "foreign") && !f.keys.length && !inHeader.has(f.name))
    const fieldRules = new Set(), rules = new Map()
    const positional = (f) => f.name === def.positional && ["string", "int", "number"].includes(f.kind)
    const body = opaque ? [] : form.fields.filter((f) => f.keys.length || positional(f) || (f.kind === "pattern" && !f.keys.length))
    for (const f of body) rules.set(f, ruleName(f.name, fieldRules))
    const codeParts = (f) => f.kind === "code" ? [f.name] : f.kind === "pattern" && JSON.stringify(f.definition.pattern).includes('"code:') ? [f.name] : []
    forms[form.id] = {
      rule: ruleName(form.id, taken), body, rules, positional: body.find(positional),
      once: body.filter((f) => !f.repeat && !positional(f) && f.name !== def.positional),
      from: h.from ? field(h.from) : undefined, inline: h.inline ? field(h.inline) : undefined, parts: h.parts ?? [],
      headerOnly: form.fields.filter((f) => !isBody(f) && f !== opaque),
      opaque: opaque?.name,
      islands: form.fields.filter((f) => f !== opaque && !(f.kind === "code" && f.type === "foreign")).flatMap(codeParts),
      foreign: form.fields.filter((f) => f.kind === "code" && f.type === "foreign").map((f) => f.name),
      hook: typeof def.emit === "object" && def.emit.hook ? def.emit.hook : undefined,
      bodyOptional: def.body === "optional",
      statements: (language.definition.rewrite?.statements ?? []).filter((r) => (r.forms ?? [form.id]).includes(form.id)),
    }
  }
  return { kind, code, forms }
}
