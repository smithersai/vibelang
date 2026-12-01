// vibelang-lang-dev/format (design 10.5, 14 feature 1): the canonical printer of language forms. Browser-safe. It
// reads only the pinned parts of the parse tree (Declaration.comments and Statement spans, design 10.1) and the
// scanner; host text, islands, block host statements, statement-rule lines and foreign bodies are copied as written.
import { parse } from "vibelang-lang"
import { runs } from "vibelang-lang/scan"

const count = (text) => text.split("\n").length - 1
const inside = (c, s) => c.start >= s.start && c.end <= s.end
// Tokens and islands compare by their text; bare spans (positions) are left out.
const view = (v) => JSON.stringify(v, (k, x) => x && typeof x === "object" && typeof x.start === "number" && typeof x.end === "number" ? x.text : x)

/** One space where the source had whitespace between tokens and none where it had none; no space before a comma and
 * one after it. Strings, templates and regular expressions are kept exactly as written (the scanner decides). */
function spaced(text) {
  let out = "", gap = false
  for (const r of runs(text)) {
    const t = text.slice(r.start, r.end)
    if (r.kind !== "code") {
      out += (gap && out ? " " : "") + t
      gap = false
      continue
    }
    for (const c of t) {
      if (" \t\r\n".includes(c)) gap = true
      else if (c === ",") (out += ","), (gap = true)
      else (out += (gap && out ? " " : "") + c), (gap = false)
    }
  }
  return out
}

/** The parse as the formatter must keep it: forms, names, field states, statement values and comment texts. */
function shape(p, host = true) {
  return view({
    errors: p.diagnostics.filter((d) => d.category === "error").length,
    host: host ? p.host.map((h) => p.source.slice(h.start, h.end)) : [],
    declarations: p.declarations.map((d) => ({
      form: d.form, keyword: d.keyword, name: d.name, exported: d.exported, indent: d.indent, header: d.header, body: !!d.body, fields: d.fields,
      statements: d.statements.map((s) => ({ field: s.field, rule: s.rule, host: s.host, ok: s.ok, values: s.values, parts: s.parts })),
      comments: d.comments.map((c) => p.source.slice(c.start, c.end)),
    })),
  })
}

/** True when `after` parses to the same forms as `before` (and, unless `host` is false, the same host text). */
export function sameForms(language, before, after, options = {}) {
  return shape(parse(language, before), options.host !== false) === shape(parse(language, after), options.host !== false)
}

export function formatProgram(language, source, options = {}) {
  const program = parse(language, source)
  if (program.diagnostics.some((d) => d.category === "error")) return source
  const indent = options.indent ?? "  "
  const formOf = (d) => language.forms.find((f) => f.id === d.form)
  const commentIn = (d, s) => d.comments.some((c) => inside(c, s) && c.start > s.start)

  // A statement is reprinted only when it is a keyed or positional statement of tokens with no comment inside it.
  const plain = (d, s) => s.field !== undefined && !s.host && !s.rule && !commentIn(d, s)
    && formOf(d).fields.find((f) => f.name === s.field)?.kind !== "code"
    && ![...s.values, ...Object.values(s.parts ?? {})].some((v) => v?.kind === "code")
  const statement = (d, s) => {
    if (!plain(d, s)) return source.slice(s.start, s.end)
    const field = formOf(d).fields.find((f) => f.name === s.field), key = s.key.length ? field.keys[0] : ""
    const rest = spaced(source.slice(s.key.length ? s.key[s.key.length - 1].end : s.start, s.end))
    return key && rest ? `${key} ${rest}` : key || rest
  }

  // Code-bearing forms (5.6): only keyed statements of record-like fields are reprinted, in place.
  function inPlace(d) {
    let out = "", at = d.start
    for (const s of d.statements) if (plain(d, s)) (out += source.slice(at, s.start) + statement(d, s)), (at = s.end)
    return out + source.slice(at, d.end)
  }

  function record(d) {
    const words = d.header.from ? ["from", d.header.from.text] : d.header.inline ? [d.header.inline.text] : []
    const region = source.slice(d.nameSpan.end, d.body ? d.body.start : d.end)
    let at = 0
    for (const w of words) {
      at = region.length - region.slice(at).trimStart().length
      if (!region.startsWith(w, at)) return undefined
      at += w.length
    }
    if (region.slice(at).trim()) return undefined
    const head = [`${d.indent}${d.exported ? "export " : ""}${d.keyword} ${d.name}`, ...words].join(" ")
    if (!d.body) return head
    const b = d.body, inner = source.slice(b.start + 1, b.end - 1), eol = source.slice(b.start, b.end).includes("\r\n") ? "\r\n" : "\n"
    const items = [...d.statements, ...d.comments.filter((c) => !d.statements.some((s) => inside(c, s)))].sort((x, y) => x.start - y.start)
    const isComment = (it) => !d.statements.includes(it)
    if (!inner.includes("\n") && items.length <= 1 && !items.some(isComment)) return `${head} {${items.length ? ` ${statement(d, items[0])} ` : ""}}`
    const pad = d.indent + indent, lines = [], trail = []
    let prev = b.start + 1, line
    for (const it of items) {
      const breaks = count(source.slice(prev, it.start)), text = isComment(it) ? source.slice(it.start, it.end) : statement(d, it)
      prev = it.end
      if (!breaks && (isComment(it) || (line && !line.statement))) {
        if (line) (line.text += ` ${text}`), (line.statement ||= !isComment(it))
        else trail.push(text)
        continue
      }
      if (breaks > 1 && lines.length) lines.push({ text: "" })
      lines.push((line = { text: pad + text, statement: !isComment(it) }))
    }
    return `${head} {${trail.map((t) => ` ${t}`).join("")}${eol}${lines.map((l) => l.text + eol).join("")}${d.indent}}`
  }

  const original = program.declarations.map((d) => source.slice(d.start, d.end))
  const printed = program.declarations.map((d, i) => {
    const f = formOf(d)
    return (f.emit === "record" && !f.fields.some((x) => x.kind === "code") ? record(d) : inPlace(d)) ?? original[i]
  })
  const splice = (use) => {
    let out = "", at = 0
    program.declarations.forEach((d, i) => ((out += source.slice(at, d.start) + (use[i] ? printed[i] : original[i])), (at = d.end)))
    return out + source.slice(at)
  }
  const changed = printed.map((p, i) => p !== original[i]), all = splice(changed)
  if (!changed.some(Boolean) || sameForms(language, source, all)) return all
  // A printing that would change what a declaration means (a key spelling that reads as a longer key, an operator
  // the definition joins with a comma) is not applied: that declaration keeps its source text.
  const keep = changed.map(() => false)
  changed.forEach((c, i) => c && ((keep[i] = true), sameForms(language, source, splice(keep)) || (keep[i] = false)))
  return splice(keep)
}
