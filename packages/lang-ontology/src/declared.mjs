// The declared graph of the lazy strategy (design 9.7), read from role-tagged fields of the parse tree.
import { positionAt } from "vibelang-lang"
import { matchClose, skipNonCode } from "vibelang-lang/scan"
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

/**
 * Parameter names of a `code:params` island (a destructured one is its pattern). `<` opens type arguments in a type, and
 * in a default only when a type list and `>(` follow (`make<A>(1)`), as in TypeScript; else it compares.
 */
export function paramNames(source) {
  const t = source.trim(), { code } = codeOf(t.startsWith("(") && t.endsWith(")") ? t.slice(1, -1) : t), names = []
  let from = 0, depth = 0, angle = 0, init = false
  for (let i = 0; i <= code.length; i++) {
    const c = code[i] ?? ","
    if (c === "," && !depth && !angle) {
      const at = from + code.slice(from, i).search(/\S/), lead = code[at]
      const name = lead === "{" || lead === "[" ? code.slice(at, matchClose(code, at) + 1).replace(/\s+/g, " ") : /^(?:\.\.\.\s*)?([A-Za-z_$][\w$]*)/.exec(code.slice(at, i))?.[1]
      if (at >= from && name) names.push(name)
      from = i + 1, angle = 0, init = false
    } else if ("([{".includes(c)) depth++
    else if (")]}".includes(c)) depth--
    else if (depth) continue
    else if (c === "=" && !"=!<>".includes(code[i - 1]) && !"=>".includes(code[i + 1] || " ")) init = true
    else if (c === "<" && (!init || /^<[\w$\s,.<>[\]|&]*?>\s*\(/.test(code.slice(i)))) angle++
    else if (c === ">" && angle && code[i - 1] !== "=") angle--
  }
  return names
}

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
  const claim = (program, d, what) => {
    const prior = owner.get(d.name)
    if (prior === undefined) return owner.set(d.name, `${program.file ?? "this file"}:${d.line}`), true
    report(program, d.nameSpan, "LK0211", say(prior === "definition" ? "bothWays" : "twice", { name: d.name, what, prior }))
    return false
  }
  for (const program of programs) {
    for (const d of program.declarations) {
      const form = language.forms.find((f) => f.id === d.form)
      if (form?.emit === "object") {
        const field = (role) => { const f = roleOf(form, role); return f && d.fields[f.name] }
        const key = field("key"), title = field("title"), backing = field("backing")
        const fields = [], own = []
        const recordsOf = (role) => { const s = field(role); return s?.state === "records" ? s.records : [] }
        for (const r of recordsOf("prop")) {
          fields.push(member(text(r.name), "code", text(r.type), false, { type: "code:expression", role: "prop" }))
          own.push(r.name)
        }
        const linkField = roleOf(form, "link")
        for (const r of recordsOf("link")) {
          const st = d.statements.find((s) => s.field === linkField.name && s.parts?.name?.start === r.name.start)
          const many = !!st?.values.some((v) => v.kind === "op" && v.text === "[]")
          const to = text(r.to)
          fields.push(member(text(r.name), "ref", to, many, { type: to, list: many, role: "link" }))
          links.push({ from: d.name, field: text(r.name), to, many, required: false })
          own.push(r.name)
        }
        for (const tk of own) if (reserved.has(text(tk))) report(program, tk, "LK0102", say("reserved", { name: text(tk), kind: fields.find((f) => f.name === text(tk))?.kind === "ref" ? "link" : "prop" }))
        if (!claim(program, d, "object")) continue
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
