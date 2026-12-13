// The form parser (design 6, 5.6). Never throws; recovers per statement and declaration (D4).
import { findTopLevel, matchClose, runs, skipNonCode, unclosedComment } from "./scan.mjs"
import { kitDiagnostic, say } from "./diagnostics.mjs"
import { positionAt } from "./map.mjs"

const HEAD = /([ \t﻿]*)(export[ \t]+)?([A-Za-z_$][\w$]*)[ \t]+([A-Za-z_$][\w$]*)[ \t]*/y
const HOST = /[ \t﻿]*(?:export[ \t]+)?(?:(?:declare|default|async|effect|abstract)[ \t]+)*(?:const|let|var|function\*?|class|interface|type|enum|schema|service|error|namespace)[ \t]+([A-Za-z_$][\w$]*)/y
const IMPORT = /[ \t﻿]*import[ \t]+(?:type[ \t]+)?([\w$*{}\s,]*?)\s*from\s*/y
const sticky = (re, s, at) => ((re.lastIndex = at), re.exec(s))
const decode = (raw) => raw.slice(1, -1).replace(/\\(.)/gs, (_, c) => ({ n: "\n", t: "\t", r: "\r" })[c] ?? c)
const tick = (s) => `\`${s}\``
const valueOf = (tk) => tk.kind === "word" && (tk.text === "true" || tk.text === "false") ? tk.text === "true" : tk.value
const spans = new WeakMap()
export const hostNameSpans = (program) => spans.get(program) ?? []

export function parse(L, source, options = {}) {
  const file = options.file, n = source.length, diagnostics = [], declarations = [], host = [], imports = [], names = []
  const nameField = L.definition.nameField ?? "name"
  const report = (code, s, e, text) => diagnostics.push(kitDiagnostic(file, source, code, s, Math.max(s, e), text))
  const kindOf = (t) => ["string", "int", "number", "boolean", "word"].includes(t) ? t : L.enums[t] ? "enum" : "ref"
  const what = (f) => say(`kind.${f.kind}`, { words: L.enums[f.type]?.join(", "), type: f.type })
  const fits = (tk, kind, type) => ({ string: tk.kind === "string", int: tk.kind === "number" && Number.isInteger(tk.value), number: tk.kind === "number", boolean: tk.text === "true" || tk.text === "false" })[kind]
    ?? (tk.kind === "word" && (!L.enums[type] || L.enums[type].includes(tk.text)))
  const spaces = (at) => { while (" \t".includes(source[at])) at++; return at }
  const lineEnd = (at) => (source.indexOf("\n", at) + 1 || n + 1) - 1
  const takes = (p) => `takes ${Array.isArray(p.type) ? `one of ${p.type.join(", ")}` : what({ kind: kindOf(p.type), type: p.type })}`
  const fitsPart = (p, tk) => tk && (p.lit !== undefined ? tk.text === p.lit : Array.isArray(p.type) ? p.type.includes(tk.text) : fits(tk, kindOf(p.type), p.type))
  const isl = (s, e, code, dialect = "vibe") => ({ kind: "code", code, text: source.slice(s, e), dialect, start: s, end: e })
  const isCode = (p) => p.optional ? p.optional.some(isCode) : `${p.type}`.startsWith("code:")
  const litAt = (i, l, w = /^[\w$]/.test(l)) => source.startsWith(l, i) && !(w ? /[\w$]/ : /[=<>!]/).test(source[i - 1]) && !(w ? /[\w$]/ : /[=>]/).test(source[i + l.length])

  function token(at) {
    const c = source[at], end = skipNonCode(source, at)
    const err = (key, e, v) => ({ error: key.slice(0, 6), start: at, end: e, text: say(key, v) })
    const tk = (kind, text, value = text) => ({ kind, text, value, start: at, end: at + text.length })
    let m
    if (end >= 0) {
      const text = source.slice(at, end), r = runs(text)
      let k = end - 2
      while (source[k] === "\\") k--
      if (r[0].kind === "comment") return { comment: true, start: at, end }
      if (r[0].kind === "regex") return err("LK0001.regex", end)
      if (end - at < 2 || source[end - 1] !== c || (end - 2 - k) % 2) return err(c === "`" ? "LK0008" : "LK0002", end)
      return r.some((x) => x.kind === "code") ? err("LK0001.template", end) : tk("string", text, decode(text))
    }
    if ((m = sticky(/-?[0-9][0-9_]*(\.[0-9]+)?([\w.$]*)/y, source, at))) return m[2] ? err("LK0004", at + m[0].length, { text: m[0] }) : tk("number", m[0], Number(m[0].replace(/_/g, "")))
    if ((m = sticky(/[A-Za-z_$][\w$]*/y, source, at))) return tk("word", m[0])
    const op = L.operators.find((o) => source.startsWith(o, at))
    if (op) return tk("op", op)
    if ("<>".includes(c)) return err("LK0005", at + 1, { c, hint: L.operators.includes(`${c}=`) ? say("LK0005.hint") : "" })
    return err("LK0001", at + 1, { c: JSON.stringify(c) })
  }

  function declaration(start, m, form) {
    const before = diagnostics.length, def = form.definition, hd = def.header ?? {}
    const plugin = form.emit !== "record" || form.fields.some((f) => f.kind === "code")
    const keys = new Map(form.fields.flatMap((f) => f.keys.map((k) => [k, f])))
    const [, indent, exp, keyword, name] = m, decl = `${keyword} ${name}`, ks = start + indent.length + (exp?.length ?? 0), ns = source.indexOf(name, ks + keyword.length)
    const keywordSpan = { start: ks, end: ks + keyword.length }, nameSpan = { start: ns, end: ns + name.length }
    const header = { parts: {} }, comments = [], statements = [], written = new Map()
    const fieldOf = (id) => form.fields.find((f) => f.name === id)
    const keyOf = (ts) => {
      for (let k = Math.min(3, ts.length), f; k > 0; k--) if ((f = ts.slice(0, k).every((x) => x.kind === "word") && keys.get(ts.slice(0, k).map((x) => x.text).join(" ")))) return [f, k]
      return []
    }
    let q = nameSpan.end, end = q, noBody = false, body
    const next = () => { const t = token(spaces(q)); return t.comment || t.error ? undefined : t }
    let t = next()
    if (hd.from && t?.text === "from") {
      const f = fieldOf(hd.from), v = ((q = t.end), next())
      if (v && (v.kind === "word" || (v.kind === "string" && f.definition.loader))) (header.from = v), (q = end = v.end), written.set(f.name, { values: [v] })
      else report("LK0102", t.start, t.end, say("LK0102.from", { type: f.type }))
    } else if (t?.kind === "string") {
      if (hd.inline) (header.inline = t), written.set(hd.inline, { values: [t], inline: true })
      else report("LK0106", t.start, t.end, say("LK0106", { keyword }))
      q = end = t.end
    }
    // Header parts (5.6).
    for (const p of hd.parts ?? []) {
      const f = fieldOf(p.field), at = spaces(q), w = token(at)
      let v = w, e
      if (p.lead) {
        if (w.text !== p.lead) continue
        v = token(spaces(w.end))
        if (!fits(v, f.kind, f.type)) { report("LK0102", w.start, w.end, say("LK0102.needs", { label: tick(p.lead), what: what(f) })), (q = end = w.end); continue }
      } else if (f.type === "params") {
        if (source[at] !== "(" || (e = matchClose(source, at)) < 0) continue
        v = isl(at + 1, e, "params")
      } else if (!fits(w, f.kind, f.type)) continue
      header.parts[f.name] = v, written.set(f.name, { values: [v] }), (q = end = v.end + (e > 0))
    }
    const open = spaces(q), fx = form.fields.find((f) => f.type === "foreign"), dl = fx?.definition.dialect
    const dialect = (dl?.of ? dl.of[written.get(dl.by)?.values[0].text] : dl) ?? "vibe"
    // Recovery (6 rule 10): a bad header or unclosed body takes the lines below it.
    function skip() {
      let e = lineEnd(open), stop = e
      for (let c; e < n && " \t\r\n}".includes((c = source[e + 1])); ) (e = lineEnd(e + 1)), c === "}" || (stop = e)
      return (end = e), stop
    }
    if (source[open] === "{") {
      const close = matchClose(source, open, dialect)
      if (close >= 0) (body = { start: open, end: close + 1 }), (end = close + 1), fx ? written.set(fx.name, { values: [isl(open + 1, close, "foreign", dialect)] }) : (plugin ? codeStatements : statementsOf)(open + 1, close)
      else {
        // A block comment that never closes hides the `}`: it is the defect (LK0003) when the body closes without its line.
        const s = unclosedComment(source, open, dialect)
        s > 0 && matchClose(source.slice(0, s) + source.slice(lineEnd(s)), open, dialect) > 0 ? report("LK0003", s, s + 2, say("LK0003")) : report("LK0006", open, open + 1, say("LK0006", { decl }))
        ;(noBody = true), plugin ? skip() : statementsOf(open + 1, skip())
      }
    } else if (open < n && !"\r\n".includes(source[open]) && !(t = token(open)).comment) report("LK0001", open, t.end, say("LK0001.after", { text: source.slice(open, t.end), decl })), skip(), (noBody = true)
    else if (def.body !== "optional") report("LK0007", keywordSpan.start, nameSpan.end, say("LK0007", { decl })), (noBody = true)

    // A code body (5.6): a statement ends at a newline or `;` at depth 0.
    // nested: a block in a host statement, where only statement rules apply.
    function codeStatements(from, to, nested) {
      const block = form.fields.find((f) => f.type === "block")
      if (block && !nested) written.set(block.name, { values: [isl(from, to, "block")] })
      for (let j = from, e, k; j < to; j = e) {
        if (" \t\r\n;".includes(source[j])) { e = j + 1; continue }
        e = Math.min(to, findTopLevel(source, j, (s, i) => "\n;".includes(s[i])) >>> 0)
        const cs = [], ts = [], mark = diagnostics.length
        k = j
        for (const r of runs(source.slice(j, e))) r.kind === "comment" ? cs.push({ start: j + r.start, end: j + r.end }) : (r.end = source.slice(j + r.start, j + r.end).trimEnd().length) && (k = j + r.start + r.end)
        for (let a = j, t; ts.length < 3 && (t = token(spaces(a))).kind === "word" && t.end <= k; a = t.end) ts.push(t)
        const [f, used = 0] = keyOf(nested ? [] : ts), rule = !f && block && " \t".includes(source[ts[0]?.end]) && L.definition.rewrite?.statements?.find((r) => r.keyword === ts[0]?.text && (r.forms ?? [form.id]).includes(form.id))
        const ps = f?.kind === "code" ? [{ name: f.name, type: f.definition.type }] : f?.definition.pattern ?? rule?.pattern
        const host = (d = 0) => {
          diagnostics.length = mark, nested || statements.push({ start: j, end: k, key: [], values: [], host: true, ok: true })
          for (const r of runs(source.slice(j, k))) for (let i = j + r.start; r.kind === "code" && i < j + r.end; i++) source[i] === "{" ? d++ || codeStatements(i + 1, matchClose(source, i), 1) : d -= source[i] === "}"
        }
        if (!ps?.some(isCode) && (f || !block || !nested && /["'`0-9-]/.test(source[j]))) { statementsOf(j, k), comments.push(...cs.filter((c) => c.start >= k)); continue }
        nested || comments.push(...cs)
        if (!ps) { k > j && host(); continue }
        const parts = {}, values = [], key = ts.slice(0, used), label = tick(ts.slice(0, used || 1).map((x) => x.text).join(" "))
        let at = ts[used ? used - 1 : 0].end, ok = true
        const bad = (s, m, v) => (report("LK0103", s, s + 1, f?.definition.error ?? say(m, { label, ...v })), (ok = false))
        const walk = (ps) => ps.forEach((p, i) => {
          if (!ok || !(at = spaces(at))) return
          if (p.optional) return fitsPart(p.optional[0], token(at)) && walk(p.optional)
          if (p.lit !== undefined) return litAt(at, p.lit) ? (at += p.lit.length) : bad(at, "LK0103.lit", { lit: p.lit })
          const stop = ps.slice(i + 1).map((x) => x.lit ?? x.optional?.[0].lit), tk = !isCode(p) && token(at)
          if (tk && (at >= k || !fitsPart(p, tk))) return bad(at, "LK0103.part", { part: p.name, what: takes(p) })
          const x = tk ? tk.end : Math.min(k, findTopLevel(source, at, (s, x) => x >= k || stop.some((l) => l && litAt(x, l))) >>> 0), y = at + source.slice(at, x).trimEnd().length
          y > at ? values.push((parts[p.name] = tk || isl(at, y, p.type.slice(5)))) && (at = x) : bad(at, "LK0103.short")
        })
        walk(ps)
        if (ok && (at = spaces(at)) < k) bad(at, "LK0103.stray", { text: source.slice(at, k) })
        statements.push({ start: j, end: k, ...(f ? { field: f.name } : { rule: rule.keyword }), key, values, parts, ok })
        if (!f) continue
        const prev = written.get(f.name)
        if (prev && !f.repeat) report("LK0104", key[0].start, key[used - 1].end, say("LK0104", { label }))
        written.set(f.name, ok ? { values: f.kind === "code" ? values : [...(f.repeat && prev?.values || []), parts] } : f.repeat && prev?.values ? prev : { error: true })
      }
    }

    function statementsOf(from, to) {
      let tokens = [], failed = false
      const flush = () => {
        if (tokens.length && !failed) statement(tokens)
        else if (failed && keyOf(tokens)[0]) written.set(keyOf(tokens)[0].name, { error: true })
        ;(tokens = []), (failed = false)
      }
      for (let j = from; j < to;) {
        const c = source[j]
        if (" \t\r".includes(c)) j++
        else if (c === "\n" || c === ";") flush(), j++
        else {
          const tk = token(j)
          if (tk.comment) comments.push({ start: tk.start, end: tk.end })
          else if (tk.error) failed || report(tk.error, tk.start, tk.end, tk.text), (failed = true)
          else tokens.push(tk)
          j = Math.min(tk.end, to)
        }
      }
      flush()
    }

    function statement(tokens) {
      const first = tokens[0], st = { start: first.start, end: tokens[tokens.length - 1].end, key: [], values: tokens, ok: true }
      let [field, used = 0] = keyOf(tokens)
      const opens = (p) => p.lit !== undefined ? first.text === p.lit : Array.isArray(p.type) ? p.type.includes(first.text) : L.enums[p.type] ? L.enums[p.type].includes(first.text) : p.type !== "word" || first.kind === "word"
      field ??= def.positional && first.kind !== "word" ? fieldOf(def.positional) : form.fields.find((f) => f.kind === "pattern" && !f.keys.length && opens(f.definition.pattern[0]))
      if (!field) {
        const valid = form.fields.filter((f) => f.keys.length).map((f) => tick(f.keys[0])).join(", "), error = form.fields.find((f) => !f.keys.length && f.definition.error)?.definition.error
        report("LK0101", first.start, first.end, say("LK0101", { keyword, word: first.text, more: valid ? say("LK0101.keys", { valid }) : error ? ` ${error}` : "" }))
        return statements.push({ ...st, ok: false })
      }
      const key = tokens.slice(0, used), rest = tokens.slice(used), label = tick(key.map((k) => k.text).join(" ") || field.name), last = key[used - 1] ?? first
      Object.assign(st, { field: field.name, key, values: field.list ? rest.filter((x) => x.text !== ",") : rest })
      const fail = (tk, k, v) => (report(k.slice(0, 6), tk.start, tk.end, field.definition.error ?? say(k, { label, ...v })), (st.ok = false))
      if (field.kind === "pattern") {
        let i = 0
        st.parts = {}
        const match = (ps) => ps.every((p) => {
          const tk = rest[i]
          if (p.optional) return !fitsPart(p.optional[0], tk) || match(p.optional)
          const why = !tk ? ["LK0103.short"] : p.lit !== undefined ? tk.text !== p.lit && ["LK0103.lit", { lit: p.lit }]
            : !fitsPart(p, tk) && ["LK0103.part", { part: p.name, what: takes(p) }]
          if (why) return fail(tk ?? rest[i - 1] ?? last, ...why)
          if (p.name !== undefined) st.parts[p.name] = tk
          return ++i
        })
        match(field.definition.pattern)
        if (st.ok && i < rest.length) fail(rest[i], "LK0103.stray", { text: rest[i].text })
      } else if (!rest.length) fail(last, "LK0102.needs", { what: what(field) })
      else for (const [i, tk] of rest.entries()) {
        if (field.list && i % 2) tk.text === "," || fail(tk, "LK0102.comma")
        else if (!field.list && i) fail(tk, "LK0102.stray", { text: tk.text })
        else if (!fits(tk, field.kind, field.type)) fail(tk, "LK0102", { what: what(field), hint: field.kind === "string" && tk.kind === "word" ? say("LK0102.quote", { text: JSON.stringify(tk.text) }) : "" })
        if (!st.ok) break
      }
      if (st.ok && field.list && rest.length % 2 === 0) fail(rest[rest.length - 1], "LK0102.trailing")
      statements.push(st)
      const prev = written.get(field.name)
      if (prev && !field.repeat && field.name !== def.positional && !prev.inline) report("LK0104", (key[0] ?? first).start, last.end, say("LK0104", { label }))
      const values = field.kind === "pattern" ? [st.parts] : st.values
      written.set(field.name, !st.ok ? { error: true } : { values: prev?.values && field.repeat ? [...prev.values, ...values] : values })
    }

    const fields = {}, lit = (value, spans, source = "written") => ({ state: "literal", value, source, spans })
    for (const f of form.fields) {
      const w = written.get(f.name), dv = f.definition.default, v = w?.values
      const fallback = dv === undefined ? undefined : dv.const !== undefined ? { state: "const", name: dv.const }
        : lit(dv.keyword ? dv.keyword[keyword] : dv.when ? (Object.entries(dv.when).every(([k, x]) => fields[k]?.state === "literal" && fields[k].value === x) ? dv.then : dv.else) : dv, [], "default")
      const target = L.forms.find((x) => x.type === f.type)?.definition.header?.inline ?? "text"
      fields[f.name] = w?.error ? { state: "error", ...(fallback && { fallback }) }
        : !v ? fallback ?? { state: "absent" }
        : w.inline && f.kind === "ref" ? { state: "inline", span: v[0], fields: { ...(nameField && { [nameField]: lit(name, [], "default") }), [target]: lit(v[0].value, [v[0]]) } }
        : f.kind === "pattern" ? { state: "records", records: v }
        : f.kind === "code" ? { state: "code", island: v[0] }
        : f.kind === "ref" ? { state: "ref", names: v.map((x) => x.text), spans: v }
        : lit(f.list ? v.map(valueOf) : valueOf(v[0]), v)
      if (fields[f.name].state !== "absent" || !f.required || noBody) continue
      const how = f.keys.length ? tick(f.keys[0]) : f.name === hd.from ? `\`from <${f.type}>\`${hd.inline === f.name ? " or an inline string" : ""}` : `a ${f.name}`
      report("LK0105", nameSpan.start, nameSpan.end, say("LK0105", { decl, what: how }))
    }
    return { start, end, form: form.id, keyword, keywordSpan, type: form.type, name, nameSpan, exported: !!exp, indent, line: positionAt(source, start).line, header, ...(body && { body }), statements, comments, fields, ok: diagnostics.length === before }
  }

  let depth = 0, lineStart = true, from = 0
  for (let i = 0; i < n;) {
    if (lineStart && depth === 0) {
      lineStart = false
      const m = sticky(HEAD, source, i), form = m && L.forms.find((f) => f.id === L.keywords[m[3]])
      const at = form && i + m[0].length, c = source[at]
      if (form && (at >= n || /[\r\n{"'`A-Za-z_$]/.test(c) || (c === "(" && form.fields.some((f) => f.type === "params")) || token(at).comment)) {
        const d = declaration(i, m, form)
        if (from < i) host.push({ start: from, end: i })
        declarations.push(d)
        i = from = d.end
        continue
      }
      let h
      if ((h = sticky(HOST, source, i))) names.push({ name: h[1], start: i + h[0].length - h[1].length, end: i + h[0].length })
      else if ((h = sticky(IMPORT, source, i))) {
        const at = i + h[0].length, close = skipNonCode(source, at), bindings = [], ids = []
        let named = false
        for (const part of h[1].split(",")) {
          named ||= part.includes("{")
          const [imported, local = imported] = part.replace(/[{}]/g, "").trim().replace(/^type\s+/, "").split(/\s+as\s+/)
          if (!/^[A-Za-z_$][\w$]*$/.test(local)) continue
          const start = i + h[0].lastIndexOf(local)
          names.push({ name: local, start, end: start + local.length })
          if (imported !== "*") ids.push(imported)
          if (named && !/^[\s{]*type\s/.test(part) && !/^\s*import\s+type\s/.test(h[0])) bindings.push({ imported, local })
        }
        const specifier = close > at ? decode(source.slice(at, close)) : ""
        if (specifier.startsWith(".") && specifier.endsWith(`${L.extension}.vibe`)) imports.push({ specifier, names: ids, bindings })
      }
    }
    const skip = skipNonCode(source, i)
    if (skip >= 0) { i = skip; continue }
    const c = source[i++]
    if (c === "\n") lineStart = true
    else if ("([{".includes(c)) depth++
    else if (")]}".includes(c) && depth > 0) depth--
  }
  if (from < n) host.push({ start: from, end: n })
  const program = { file, source, declarations, host, imports, hostNames: [...new Set(names.map((x) => x.name))], diagnostics }
  spans.set(program, names)
  return program
}
