// Call, block, record-with-islands and hook emission (design 5.6), flat templates, and the plug-in object.
import { countNewlines, findTopLevel, quote, splitTopLevel } from "vibelang-lang/scan"
import { builder, diagnostic, literals, rewrite } from "./rewrite.mjs"
import { emitAction, emitObject } from "./lazy.mjs"

const HOLE = /\$([A-Za-z_]\w*)(?:\.(str|raw|names|specs))?(\?)?/g
const nl = countNewlines

/** Renders a flat template. `value(name, suffix)` gives a string, a builder, or undefined for "not written". */
export function render(template, value) {
  const o = builder()
  let last = 0
  for (const m of template.matchAll(HOLE)) {
    o.text += template.slice(last, m.index)
    last = m.index + m[0].length
    const v = value(m[1], m[2])
    if (v === undefined && m[3]) {
      const cut = Math.max(0, o.text.lastIndexOf(","))
      o.text = o.text.slice(0, cut)
      o.segments = o.segments.filter((s) => s[1] <= cut)
    } else if (typeof v === "object") o.take(v)
    else o.text += v ?? "undefined"
  }
  o.text += template.slice(last)
  return o
}

// eth-lang's splitParameters / parseParameters: top-level commas, `<...>` after a word counts as a bracket.
export function parameters(text) {
  const out = []
  let angle = 0, current
  for (const piece of splitTopLevel(text, ",")) {
    current = current === undefined ? piece : `${current},${piece}`
    for (let i = 0; i < piece.length; i++) angle += piece[i] === "<" && /[\w$]/.test(piece[i - 1] ?? "") ? 1 : piece[i] === ">" && angle > 0 && piece[i - 1] !== "=" ? -1 : 0
    if (angle) continue
    const t = current.trim(), name = /^[A-Za-z_$][\w$]*/.exec(t)?.[0]
    current = undefined
    if (!name) continue
    const after = t.slice(name.length).trimStart(), eq = findTopLevel(after, 0, (s, i) => s[i] === "=" && s[i + 1] !== ">" && s[i + 1] !== "=")
    const colon = after.indexOf(":")
    out.push({ name, type: colon < 0 ? "unknown" : after.slice(colon + 1, eq < 0 ? after.length : eq).trim(), optional: after.startsWith("?") || eq >= 0 })
  }
  return out
}

/** A loader's JSON value in a template: an object spreads as `key: <json>` members (arrays and objects `as const`). */
export function json(value) {
  const one = (v) => `${JSON.stringify(v)}${v && typeof v === "object" ? " as const" : ""}`
  return value && typeof value === "object" && !Array.isArray(value) ? Object.entries(value).map(([k, v]) => `${k}: ${one(v)}`).join(", ") : one(value)
}

/** Everything an emitter needs about one declaration. */
export function context(input) {
  const { language: L, program, declaration: d, namespace: ns } = input, form = L.forms.find((f) => f.id === d.form)
  const field = (name) => form.fields.find((f) => f.name === name)
  const code = (island) => literals(L, program, island.start, island.end, input.hooks)
  const token = (tk, kind, suffix) => {
    if (tk.kind === "code") return suffix === "str" ? quote(tk.text) : suffix === "names" ? parameters(tk.text).map((p) => quote(p.name)).join(", ")
      : suffix === "specs" ? parameters(tk.text).map((p) => `{ name: ${quote(p.name)}, type: ${quote(p.type)}, optional: ${p.optional} }`).join(", ") : code(tk)
    const text = suffix === "raw" ? tk.text : suffix === "str" || tk.kind === "string" || kind === "string" ? quote(String(tk.value)) : tk.text
    return builder().add(text, tk.start, tk.end)
  }
  const loaded = (name) => input.loaded?.[`${d.name}.${name}`]
  const value = (name, suffix, scope) => {
    if (scope && name in scope) return scope[name] && token(scope[name], undefined, suffix)
    if (name === "name") return builder().add(suffix ? quote(d.name) : d.name, d.nameSpan.start, d.nameSpan.end)
    if (name === "ns") return ns
    const f = field(name), out = loaded(name)
    let s = d.fields[name]
    if (f?.kind === "pattern" && s?.state === "literal" && !s.value?.length) s = { state: "records", records: [] }
    if (out && !out.failed) return json(out.value)
    if (f?.type === "params" && s?.state !== "code") return "" // an absent parameter list is an empty one
    if (!f || !s || s.state === "absent" || s.state === "error") return undefined
    if (s.state === "code") return token(s.island, "code", suffix)
    if (s.state === "const") return `${ns}.${s.name}`
    if (s.state === "ref") return s.names.length === 1 && !f.list ? token(s.spans[0], "ref", suffix) : `[${s.names.join(", ")}]`
    if (s.state === "records") {
      // Without `as`, a record is emitted as the core emits one: `{ part: value }`, words and enum values as strings.
      const items = s.records.map((r) => render(f.definition.as ?? `{ ${Object.keys(r).map((k) => `${k}: $${k}${r[k].kind === "word" ? ".str" : ""}`).join(", ")} }`, (n, x) => value(n, x, r)))
      const o = builder(), obj = f.definition.collect === "object"
      if (!items.length) return obj ? "{}" : "[]"
      o.text = obj ? "{ " : "["
      items.forEach((x, i) => (i && (o.text += ", "), o.take(x)))
      return (o.text += obj ? " }" : "]"), o
    }
    if (s.state !== "literal") return undefined
    if (f.definition.as && !s.spans.length) return render(f.definition.as, (n, x) => (n === "value" ? JSON.stringify(s.value) : value(n, x)))
    if (s.spans.length === 1 && !f.list) return f.definition.as ? render(f.definition.as, (n, x) => (n === "value" ? token(s.spans[0], f.kind, x) : value(n, x))) : token(s.spans[0], f.kind, suffix)
    return suffix === "str" ? quote(String(s.value)) : JSON.stringify(s.value)
  }
  const exp = d.exported || input.exportAll !== false ? "export " : ""
  return { ...input, L, d, ns, form, field, code, value, loaded, exp, source: program.source, report: (code, s, e, text) => diagnostic(program, code, s, e, text) }
}

/** A `code:block` body: statement rules and `inBody` keyed statements replaced on their lines, literal rules elsewhere. */
export function block(c, island) {
  const o = builder(), inBody = (s) => s.ok && c.field(s.field)?.definition.inBody && c.field(s.field).definition.as
  let at = island.start
  for (const st of c.d.statements.filter((s) => (s.rule || inBody(s)) && s.start >= island.start && s.end <= island.end).sort((a, b) => a.start - b.start)) {
    const scope = st.parts ?? { value: st.values[0] }, as = st.rule ? c.L.definition.rewrite.statements.find((r) => r.keyword === st.rule).as : c.field(st.field).definition.as
    o.take(c.code({ start: at, end: st.start }))
    // A statement that failed its rule (LK0103) keeps only its indentation and line breaks: no compiler error follows.
    if (!st.ok) o.text += "\n".repeat(nl(c.source.slice(st.start, st.end)))
    else o.take(render(as, (n, x) => (n in scope ? c.value(n, x, scope) : c.value(n, x))))
    at = st.end
  }
  return o.take(c.code({ start: at, end: island.end }))
}

const blank = (c) => ({ text: "\n".repeat(nl(c.source.slice(c.d.start, c.d.end))), segments: [], diagnostics: [] })

/** Pads `o` with line breaks up to the source line of `at` (the body's brace; default the declaration's end). */
export function pad(c, o, at = c.d.end) {
  o.text += "\n".repeat(Math.max(0, nl(c.source.slice(c.d.start, at)) - nl(o.text)))
  return o
}

function emitCall(c) {
  const e = c.form.definition.emit === "record" || !c.form.definition.emit ? {} : c.form.definition.emit, o = builder()
  const fields = c.form.fields.filter((f) => f.name !== e.body && !f.definition.inBody).map((f) => `, ${f.name}: $${f.name}?`).join("")
  const nameField = c.L.definition.nameField ?? "name", meta = e.meta ?? `{ ${nameField === false ? "" : `${nameField}: $name.str`}${fields} }`.replace("{ , ", "{ ")
  o.text = `${c.d.indent}${c.exp}const `
  o.add(c.d.name, c.d.nameSpan.start, c.d.nameSpan.end)
  o.text += e.call ? ` = ${c.ns}.${e.call}(` : `${c.form.extern ? `: ${c.ns}.${c.form.type}` : ""} = `
  o.take(render(meta, c.value))
  if (e.body) {
    const island = c.d.fields[e.body]?.island
    if (!island) return blank(c)
    o.text += ", "
    o.take(render(e.prefix ?? "", c.value)).text += " {"
    pad(c, o, c.d.body.start).take(block(c, island)).text += "}"
  }
  if (e.call) o.text += ")"
  return pad(c, o)
}

function emitHook(c) {
  const hook = c.hooks?.forms?.[c.form.definition.emit.hook]
  if (!hook) return { ...blank(c), diagnostics: [c.report("LK0109", c.d.nameSpan.start, c.d.nameSpan.end, `The form hook \`${c.form.definition.emit.hook}\` is not provided.`)] }
  return hook({ language: c.L, source: c.source, declaration: c.d, namespace: c.ns, file: c.program.file })
}

/** The plug-in passed in LowerOptions.plugins: rewriters and call, block, hook, object and action emission. */
export const plugin = {
  id: "vibelang-lang-code",
  rewrite,
  emit(input) {
    const c = context(input), mode = c.form.emit, problems = []
    for (const f of c.form.fields.filter((x) => x.definition.loader && c.d.fields[x.name]?.state !== "absent")) {
      const out = c.loaded(f.name)
      if (!out) problems.push(c.report("LK0109", c.d.nameSpan.start, c.d.nameSpan.end, `The loader \`${f.definition.loader}\` did not run for \`${f.name}\`; lower with lowerAsync.`))
      if (!out || out.failed) return { ...blank(c), diagnostics: problems }
    }
    if ((mode === "block" || mode === "object" || mode === "action") && !c.d.body) return blank(c)
    return mode === "hook" ? emitHook(c) : mode === "object" ? emitObject(c) : mode === "action" ? emitAction(c) : emitCall(c)
  },
}
