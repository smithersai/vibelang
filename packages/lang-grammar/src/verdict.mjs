// The kit's syntax-only verdict on one Lark profile (feature 11), for the differential: the parser's errors minus the
// manifest's notEnforced, plus the profile's limits (host text, reserved words, scope, `form:<id>`, code islands).
import { offsetAt, parse } from "vibelang-lang"
import { runs, skipNonCode } from "vibelang-lang/scan"
import LARK from "./lark.json" with { type: "json" }
import { reservedWords, shape } from "./shape.mjs"

const blank = (t, s, e) => t.slice(0, s) + t.slice(s, e).replace(/[^\n]/g, " ") + t.slice(e)
// Island tokens (lark.json) over one scanner run: adjacent tokens, but never two regexes as in the grammar.
const RE = Object.fromEntries([...Object.entries(LARK.island.terminals), ...Object.values(LARK.island.foreign).flat().map((r) => r.split(/: (.*)/s))])
const rx = (names, n = "+") => new RegExp(`^(?:${names.flatMap((n) => RE[n].split(" | ").map((t) => t.slice(1, -1))).join("|")})${n}$`)
const CS = rx(["_ICS"]), TOKEN = { string: CS, regex: rx(["_IRE", "_IRS"], ""), comment: rx(["_ICM"]), "c.string": CS, "python.string": rx(["_IPS"]) }

/** Whether code keeps to the islands (manifest `restricted`): their tokens, no word or dividing slash right after a
 * regex, no slash after `)`, `++`, `--` or a regex ending in `*`, and no statement of a block (its `{` offsets in
 * `blocks`, its keywords in `kw`) starting with a dividing slash. */
function inIslands(text, dialect, blocks = [], kw = []) {
  let m = ""
  for (const { kind: k, start, end } of runs(text, dialect)) {
    const s = text.slice(start, end), t = TOKEN[dialect === "vibe" ? k : `${dialect}.${k}`]
    if (t && !t.test(s)) return false
    // Comments \x01; a regex \x02~ then \0 (ends in `*`) or \x03; literals ~, template hole edges as parens.
    m += k === "code" ? s.replace(/[\0-\x03]/g, "~") : k === "comment" ? s.replace(/[^]/g, "\x01")
      : k === "regex" ? `\x02${"~".repeat(s.length - 2)}${/\*\/[a-z]*$/.test(s) ? "\0" : "\x03"}` : s.replace(/^}|\$\{$|[^]/g, (x) => x === "}" ? ")" : x[1] ? "~(" : "~")
  }
  if (dialect === "vibe" && /(\)|\+\+|--|\0)[ \t\r\n\uFEFF\x01]*[/\x02]|[\0\x03][\w$/]/.test(m)) return false
  // Stack as in the grammar: s (block statements), b (block brackets), e (keyword statement), g; `at`: may start.
  const st = []
  for (let i = 0, c, at; (c = m[i]); i++) {
    const top = st.at(-1), b = blocks.includes(i) || "sb".includes(top)
    if ("{([".includes(c)) (st.push(b ? (c === "{" ? "s" : "b") : "g"), at = st.at(-1) === "s")
    else if (")]}\n;".includes(c)) (top === "e" && st.pop(), ")]}".includes(c) && st.pop(), at = st.at(-1) === "s" && "\n;".includes(c))
    else if (!" \t\r\uFEFF".includes(c)) {
      if (at && c === "/") return false
      if (at && kw.some((w) => m.startsWith(w, i) && " \t".includes(m[i + w.length]))) st.push("e")
      at = false
    }
  }
  return true
}

export function kitVerdict(language, source, options = {}) {
  const profile = options.profile ?? "forms", scope = options.scope, limit = options.exactLimit ?? 6, S = shape(language), reserved = new Set(reservedWords(language))
  const program = parse(language, source), reasons = []
  const exact = (form) => S.forms[form.id].opaque === undefined && S.forms[form.id].once.length <= limit
  const formOf = (d) => language.forms.find((f) => f.id === d.form)
  const at = (d) => offsetAt(source, { line: d.line ?? 1, column: d.column ?? 1 })
  for (const d of program.diagnostics) {
    if (d.category !== "error") continue
    const decl = program.declarations.find((x) => at(d) >= x.start && at(d) <= x.end)
    if (d.code === "LK0105" || d.code === "LK0104" && decl && !exact(formOf(decl))) continue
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
    if (form.fields.some((f) => f.kind === "code")) {
      const fx = form.fields.find((f) => f.type === "foreign"), isl = fx && d.fields[fx.name]?.island
      const text = source.slice(d.start, d.end)
      const blocks = Object.values(d.fields).flatMap((f) => f.island?.code === "block" ? [f.island.start - d.start - 1] : [])
      if (!inIslands(isl ? blank(text, isl.start - d.start, isl.end - d.start) : text, "vibe", blocks, info.statements.map((r) => r.keyword)) || isl && !inIslands(isl.text, isl.dialect)) reasons.push(`${d.name}: code outside the grammar's islands`)
    }
    if (info.opaque !== undefined) continue
    for (const f of form.fields) {
      if (!f.required || d.fields[f.name]?.state !== "absent") continue
      if (exact(form) || !info.body.includes(f)) reasons.push(`LK0105 ${d.name}.${f.name}`)
    }
  }
  // Classified with every declaration blanked, so no foreign body reads as VibeLang.
  const classes = program.host.length ? runs(program.declarations.reduce((t, d) => blank(t, d.start, d.end), source)) : []
  for (const h of program.host) {
    for (const r of classes) {
      const start = Math.max(r.start, h.start), end = Math.min(r.end, h.end), text = source.slice(start, end)
      if (start >= end) continue
      // A comment must close inside the host slice (the scanner on the slice alone ends it there).
      if (r.kind === "code" ? /[^ \t\r\n]/.test(text) : r.kind !== "comment" || skipNonCode(`${text}\n`, 0) > text.length) {
        reasons.push(`host text at ${start}`)
        break
      }
    }
  }
  if (profile.startsWith("form:") && (program.declarations.length !== 1 || program.declarations[0].form !== profile.slice(5))) reasons.push(`${profile} holds exactly one declaration of that form`)
  return { accept: reasons.length === 0, reasons }
}
