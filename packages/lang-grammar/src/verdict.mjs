// The kit's syntax-only verdict on a program, restricted to the language a Lark profile describes (feature 11): the
// differential compares it with lark and llguidance. It is the kit parser's own diagnostics, minus the constraints
// the manifest lists as not enforced, plus the profile's limits: host text may hold only blanks and closed comments,
// declaration names and references are not reserved words, references name a declaration of `scope` when one is given
// (closed world), and `form:<id>` holds exactly one declaration of that form.
import { offsetAt, parse } from "vibelang-lang"
import { runs, skipNonCode } from "vibelang-lang/scan"
import { reservedWords, shape } from "./shape.mjs"

export function kitVerdict(language, source, options = {}) {
  const profile = options.profile ?? "forms", scope = options.scope, limit = options.exactLimit ?? 6, S = shape(language), reserved = new Set(reservedWords(language))
  const program = parse(language, source), reasons = []
  const exact = (form) => {
    const info = S.forms[form.id]
    return info.opaque === undefined && info.body.filter((f) => !f.repeat && f !== info.positional && f.name !== form.definition.positional).length <= limit
  }
  const formOf = (d) => language.forms.find((f) => f.id === d.form)
  const at = (d) => offsetAt(source, { line: d.line ?? 1, column: d.column ?? 1 })
  for (const d of program.diagnostics) {
    if (d.category !== "error") continue
    const decl = program.declarations.find((x) => at(d) >= x.start && at(d) <= x.end)
    if (d.code === "LK0105") continue
    if (d.code === "LK0104" && decl && !exact(formOf(decl))) continue
    reasons.push(`${d.code} ${d.line}:${d.column}`)
  }
  for (const d of program.declarations) {
    const form = formOf(d), info = S.forms[form.id]
    if (info.hook) reasons.push(`${d.name}: the form ${form.id} is emitted by a hook and is not in the grammar`)
    if (reserved.has(d.name)) reasons.push(`${d.name}: a reserved word is not a declaration name in the grammar`)
    const refs = d.statements.flatMap((s) => {
      const f = form.fields.find((x) => x.name === s.field)
      if (f?.kind === "ref") return s.values.map((v) => [v, f.type])
      return f?.kind === "pattern" ? f.definition.pattern.filter((p) => typeof p.type === "string" && S.kind(p.type) === "ref").map((p) => [s.parts?.[p.name], p.type]) : []
    })
    const from = form.fields.find((f) => f.name === form.definition.header?.from)
    for (const [v, type] of [[d.header.from, from?.type], ...refs]) {
      if (v?.kind !== "word") continue
      if (reserved.has(v.text)) reasons.push(`${d.name}: the reference ${v.text} is a reserved word`)
      if (scope && !(scope[type] ?? []).includes(v.text)) reasons.push(`${d.name}: ${v.text} is not a ${type} in the closed-world scope`)
    }
    if (info.opaque !== undefined) continue
    for (const f of form.fields) {
      if (!f.required || d.fields[f.name]?.state !== "absent") continue
      if (exact(form) || !info.body.includes(f)) reasons.push(`LK0105 ${d.name}.${f.name}`)
    }
  }
  // Classified over the whole source (a slice that starts with a line break can stall the scanner's look-behind).
  const classes = program.host.length ? runs(source) : []
  for (const h of program.host) {
    for (const r of classes) {
      const start = Math.max(r.start, h.start), end = Math.min(r.end, h.end), text = source.slice(start, end)
      if (start >= end) continue
      // A comment is allowed only when it closes inside the host slice: the scanner, run on the slice alone, ends it there.
      if (r.kind === "code" ? /[^ \t\r\n]/.test(text) : r.kind !== "comment" || skipNonCode(`${text}\n`, 0) > text.length) {
        reasons.push(`host text at ${start}`)
        break
      }
    }
  }
  if (profile.startsWith("form:") && (program.declarations.length !== 1 || program.declarations[0].form !== profile.slice(5))) reasons.push(`${profile} holds exactly one declaration of that form`)
  return { accept: reasons.length === 0, reasons }
}
