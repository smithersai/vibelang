// Extern conformance (design 9.6): generated/conformance.vibe and generated/ontology.vibe. No `service` is emitted (9.5).
import { nameFieldOf, say } from "./ontology.mjs"

const q = (s) => JSON.stringify(s)
const union = (words) => words.map(q).join(" | ") || "never"
const partsOf = (ps, optional = false) => ps.flatMap((p) => p.optional ? partsOf(p.optional, true) : p.name !== undefined ? [{ ...p, optional }] : [])

const PRIM = { string: ["string", "String"], word: ["string", "String"], int: ["number", "Number"], number: ["number", "Number"], boolean: ["boolean", "Boolean"] }
// A field's type text; `ro` picks ReadonlyArray (what the runtime may hold) or Array (what lowering writes).
const typeText = (language, type, ref) => Array.isArray(type) ? union(type) : PRIM[type]?.[0] ?? (language.enums[type] ? union(language.enums[type]) : String(type).startsWith("code:") ? undefined : ref(type))
function fieldText(language, f, ref, ro) {
  const list = (t) => ro ? `ReadonlyArray<${t}>` : `Array<${t}>`
  if (f.kind === "pattern") {
    const parts = partsOf(f.definition.pattern).map((p) => [p, typeText(language, p.type, ref)])
    if (parts.some(([, t]) => t === undefined)) return undefined
    const record = `{ ${parts.map(([p, t]) => `${p.name}${p.optional ? "?" : ""}: ${t}`).join("; ")} }`
    return f.repeat ? list(record) : record
  }
  const t = typeText(language, f.definition.type, ref)
  return t === undefined ? undefined : f.list ? list(t) : t
}
const present = (f) => f.required || f.definition.default !== undefined

export function conformanceChecks(language, options) {
  const forms = language.forms.filter((f) => f.extern && f.emit === "record")
  if (!forms.length) return undefined
  const externTypes = new Set(forms.map((f) => f.type))
  const ref = (t) => externTypes.has(t) ? `__rt.${t}` : "unknown"
  const lines = [
    `import type * as __rt from ${q(options.runtime)}`,
    "type __Two<Written, Held, Runtime> = [Written] extends [Runtime] ? ([Runtime] extends [Held] ? true : false) : false",
    "type __Keys<Runtime, Keys> = [Exclude<keyof Runtime, Keys>] extends [never] ? true : false",
  ]
  const checks = []
  const check = (text, what) => (lines.push(text), checks.push({ line: lines.length, ...what }))
  let n = 0
  const nameField = nameFieldOf(language)
  for (const form of forms) {
    const fields = [...(nameField ? [{ name: nameField, kind: "string", list: false, repeat: false, required: true, definition: { type: "string" } }] : []), ...form.fields]
    check(`export const __c${n++}: __Keys<__rt.${form.type}, ${union(fields.map((f) => f.name))}> = true`, { form: form.id, type: form.type, text: say("keys", { type: form.type, fields: fields.map((f) => f.name).join(", ") }) })
    for (const f of fields) {
      const written = fieldText(language, f, ref, false), held = fieldText(language, f, ref, true)
      const opt = present(f) ? "" : "?"
      if (written === undefined) check(`export const __c${n++}: ${q(f.name)} extends keyof __rt.${form.type} ? true : false = true`, { form: form.id, type: form.type, field: f.name, text: say("noField", { type: form.type, field: f.name }) })
      else check(`export const __c${n++}: __Two<{ ${f.name}${opt}: ${written} }, { readonly ${f.name}${opt}: ${held} }, Pick<__rt.${form.type}, ${q(f.name)}>> = true`, { form: form.id, type: form.type, field: f.name, text: say("field", { field: f.name, opt, held, type: form.type }) })
    }
  }
  for (const [name, words] of Object.entries(language.enums)) {
    if (options.exports && !options.exports.includes(name)) continue
    check(`export const __c${n++}: __Two<${union(words)}, ${union(words)}, __rt.${name}> = true`, { enum: name, text: say("enum", { name, words: union(words) }) })
  }
  return { text: lines.join("\n") + "\n", checks }
}

export function conformanceModule(language, options) {
  return conformanceChecks(language, options)?.text
}

const schemaExpr = (language, type, ref) => Array.isArray(type) ? `Schema.Literals([${type.map(q).join(", ")}])` : PRIM[type] ? `Schema.${PRIM[type][1]}` : language.enums[type] ? type : ref(type) ?? "Schema.Unknown"

// One `export schema` per object in dependency order. An object on a cycle of links, and any object linking to one, is
// written with the Schema API (interface + Schema.Struct), back links as `Schema.suspend` thunks: `schema` cannot.
export function ontologyModule(language) {
  const forms = new Map(language.forms.map((f) => [f.type, f]))
  const own = language.objects.filter((o) => !o.declared && (!forms.has(o.type) || (!forms.get(o.type).extern && forms.get(o.type).emit === "record")))
  if (!own.length) return undefined
  const byType = new Map(own.map((o) => [o.type, o])), externs = new Set()
  const nameField = nameFieldOf(language)
  const fieldsOf = (o) => [...(o.form && nameField ? [{ name: nameField, kind: "string", list: false, repeat: false, required: true, definition: { type: "string" } }] : []), ...o.fields]
  const targets = (o) => o.fields.flatMap((f) => [f.definition.type, ...partsOf(f.definition.pattern ?? []).map((p) => p.type)]).filter((t) => byType.has(t))
  const order = [], state = new Map(), thunk = new Set()
  const visit = (o) => {
    state.set(o.type, "open")
    for (const t of targets(o)) {
      if (state.get(t) === "open") thunk.add(`${o.type}.${t}`)
      else if (!state.has(t)) visit(byType.get(t))
    }
    state.set(o.type, "done")
    order.push(o)
  }
  own.forEach((o) => state.has(o.type) || visit(o))
  const api = new Set([...thunk].flatMap((e) => e.split(".")))
  for (const o of order) if (targets(o).some((t) => api.has(t))) api.add(o.type)
  const used = new Set(own.flatMap((o) => o.fields.flatMap((f) => [f.definition.type, ...partsOf(f.definition.pattern ?? []).map((p) => p.type)])).filter((t) => language.enums[t]))
  const optional = (o, f) => !(present(f) || (!o.form && f.required))
  const body = []
  for (const e of [...used].sort()) body.push(`export schema ${e} = ${union(language.enums[e])}`, "")
  for (const o of order) {
    const typeRef = (t) => byType.has(t) ? t : forms.has(t) ? (externs.add(t), t) : "unknown"
    if (!api.has(o.type)) {
      body.push(`export schema ${o.type} {`)
      for (const f of fieldsOf(o)) body.push(`  ${f.name}${optional(o, f) ? "?" : ""}: ${fieldText(language, f, typeRef, true) ?? "unknown"}`)
      body.push("}", "")
      continue
    }
    const ref = (t) => !byType.has(t) && !forms.has(t) ? undefined : thunk.has(`${o.type}.${t}`) || (api.has(t) && order.indexOf(byType.get(t)) >= order.indexOf(o)) ? `Schema.suspend((): Schema.Codec<${t}> => ${t})` : typeRef(t)
    const expr = (f) => {
      if (f.kind === "pattern") {
        const record = `Schema.Struct({ ${partsOf(f.definition.pattern).map((p) => `${p.name}: ${p.optional ? `Schema.optionalKey(${schemaExpr(language, p.type, ref)})` : schemaExpr(language, p.type, ref)}`).join(", ")} })`
        return f.repeat ? `Schema.Array(${record})` : record
      }
      const one = String(f.definition.type).startsWith("code:") ? "Schema.Unknown" : schemaExpr(language, f.definition.type, ref)
      return f.list ? `Schema.Array(${one})` : one
    }
    body.push(`export interface ${o.type} {`)
    for (const f of fieldsOf(o)) body.push(`  readonly ${f.name}${optional(o, f) ? "?" : ""}: ${fieldText(language, f, typeRef, true) ?? "unknown"}`)
    body.push("}", `export const ${o.type}: Schema.Codec<${o.type}> = Schema.Struct({`)
    for (const f of fieldsOf(o)) body.push(`  ${f.name}: ${optional(o, f) ? `Schema.optionalKey(${expr(f)})` : expr(f)},`)
    body.push("})", "")
  }
  const head = externs.size ? [`import { ${[...externs].sort().join(", ")} } from ${q(language.definition.runtime.module)}`, ""] : []
  return [...head, ...body].join("\n")
}
