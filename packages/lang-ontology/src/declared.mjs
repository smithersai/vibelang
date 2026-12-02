// The declared graph of the lazy strategy (design 9.7), read from role-tagged fields of the parse tree.
import { positionAt } from "vibelang-lang"
import { parameters, skipNonCode } from "vibelang-lang/scan"
import M from "./messages.json" with { type: "json" }

/** A message of messages.json with its `%name` holes filled. */
export const say = (key, v = {}) => M[key].replace(/%(\w+)/g, (_, k) => v[k] ?? "")

const roleOf = (form, role) => form.fields.find((f) => f.definition.role === role)
const text = (v) => v === undefined ? undefined : v.kind === "code" ? v.text.trim() : String(v.value ?? v.text)

/** `text` with what the scanner calls non-code blanked (newlines kept), and its string literals. */
export function codeOf(text) {
  let code = ""
  const strings = []
  for (let i = 0; i < text.length;) {
    const end = skipNonCode(text, i)
    if (end < 0) {
      code += text[i++]
      continue
    }
    if (text[i] === "\"" || text[i] === "'") strings.push({ start: i, end, value: text.slice(i + 1, end - 1) })
    code += text.slice(i, end).replace(/[^\n]/g, " ")
    i = end
  }
  return { code, strings }
}

/** Parameter names of a `code:params` island: the scanner's one parameter reader, shared with the lowering. */
export const paramNames = (source) => parameters(source).map((p) => p.name)

/** A kit error at `span` of `program`. */
export function diag(program, span, code, text, extra) {
  const a = positionAt(program.source, span.start), b = positionAt(program.source, span.end)
  return { file: program.file, line: a.line, column: a.column, endLine: b.line, endColumn: b.column, category: "error", code, text, origin: "kit", ...extra }
}

/** One field per `prop` (kind "code", the type text) and per `link` (kind "ref"). */
const member = (name, kind, type, many, definition) => ({ name, keys: [], kind, type, list: many, repeat: false, required: kind === "code", definition })

export function declaredOntology(language, programs) {
  const objects = [...language.objects], links = [...language.links], actions = [...language.actions], diagnostics = []
  const reserved = new Set(language.definition.ontology?.reserved ?? [])
  const owner = new Map([...language.objects.map((o) => [o.type, "definition"]), ...language.actions.map((a) => [a.name, "definition"])])
  const report = (...a) => diagnostics.push(diag(...a))
  // LK0211 is a name declared both ways, or twice in one file (8.4). Another module may declare its own type of the
  // same name; the merged graph keeps the first one.
  const claim = (program, d, what) => {
    const prior = owner.get(d.name)
    if (prior === undefined) return owner.set(d.name, { file: program.file, at: `${program.file ?? "this file"}:${d.line}` }), true
    if (prior === "definition" || prior.file === program.file) report(program, d.nameSpan, "LK0211", say(prior === "definition" ? "bothWays" : "twice", { name: d.name, what, prior: prior.at }))
    return false
  }
  for (const program of programs) {
    for (const d of program.declarations) {
      const form = language.forms.find((f) => f.id === d.form)
      if (form?.emit === "object") {
        const field = (role) => { const f = roleOf(form, role); return f && d.fields[f.name] }
        const key = field("key"), title = field("title"), backing = field("backing")
        const fields = [], own = [], edges = []
        const recordsOf = (role) => { const s = field(role); return s?.state === "records" ? s.records : [] }
        for (const r of recordsOf("prop")) {
          fields.push(member(text(r.name), "code", text(r.type), false, { type: "code:expression", role: "prop" }))
          own.push(r.name)
        }
        for (const r of recordsOf("link")) {
          // The optional `[]` after the target is no token of the parse; it is read between the two tokens, as the
          // lowering reads it (vibelang-lang-code), so the graph and the lowered link agree (reconcile-1).
          const many = /^\s*\[\]/.test(program.source.slice(r.to.end, r.body?.start ?? r.to.end))
          const to = text(r.to)
          fields.push(member(text(r.name), "ref", to, many, { type: to, list: many, role: "link" }))
          edges.push({ from: d.name, field: text(r.name), to, many, required: false })
          own.push(r.name)
        }
        for (const tk of own) if (reserved.has(text(tk))) report(program, tk, "LK0102", say("reserved", { name: text(tk), kind: fields.find((f) => f.name === text(tk))?.kind === "ref" ? "link" : "prop" }))
        // A second declaration of a type (LK0211) adds nothing to the graph, its links included (reconcile-1).
        if (!claim(program, d, "object")) continue
        links.push(...edges)
        objects.push({
          type: d.name, form: form.id, key: key?.state === "literal" ? String(key.value) : (language.definition.nameField ?? "name"),
          ...(title?.state === "literal" ? { title: String(title.value) } : {}),
          ...(backing?.state === "ref" ? { backing: backing.names[0] } : {}),
          fields, declared: true,
        })
      } else if (form?.emit === "action") {
        const on = roleOf(form, "on"), params = roleOf(form, "params"), body = roleOf(form, "body")
        const target = on && d.fields[on.name], island = params && d.fields[params.name]
        const runtimeRules = d.statements.filter((s) => s.rule !== undefined && (body === undefined || s.field === undefined || s.field === body.name)).map((s) => ({
          kind: "runtime", keyword: s.rule,
          condition: s.parts?.cond ? text(s.parts.cond) : text(s.values[0]),
          message: s.parts?.message ? text(s.parts.message) : "",
          line: positionAt(program.source, s.start).line,
        }))
        if (!claim(program, d, "action")) continue
        actions.push({
          name: d.name, on: target?.state === "ref" ? target.names[0] : target?.state === "literal" ? String(target.value) : "",
          declared: true, params: island?.state === "code" ? paramNames(island.island.text) : [], runtimeRules, rules: [],
        })
      }
    }
  }
  return { objects, links, actions, diagnostics }
}
