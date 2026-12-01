// Line-preserving lowering with a namespaced prelude on line 1 and a segment map (design 7.1, 7.2).
import { countNewlines, quote } from "./scan.mjs"
import { hostNameSpans, parse } from "./parse.mjs"
import { positionAt } from "./map.mjs"
import { kitDiagnostic, say } from "./diagnostics.mjs"

// A JSON value as VibeLang source: defaults, including record lists of `repeat` pattern fields.
const js = (v) => typeof v === "string" ? quote(v) : Array.isArray(v) ? `[${v.map(js).join(", ")}]`
  : v && typeof v === "object" ? `{ ${Object.entries(v).map(([k, x]) => `${k}: ${js(x)}`).join(", ")} }` : String(v)

export function lower(L, source, options = {}) {
  const program = options.program ?? parse(L, source, options)
  const def = L.definition, ns = L.prelude.namespace, plugin = options.plugins?.[0], nameField = def.nameField ?? "name"
  const runtime = options.runtime ?? def.runtime.module, exportAll = options.exportAll ?? def.exportAll ?? true
  const diagnostics = [...program.diagnostics], segments = [], declarations = []
  const report = (code, s, e, key, v, category) => diagnostics.push(kitDiagnostic(program.file, source, code, s, e, say(key, v), category))
  let out = "", count = 0, warned = false
  const seg = (s, e, ss, se, k) => e > s && segments.push([s, e, ss, se, k])
  const put = (text, sp) => (sp && seg(out.length, out.length + text.length, sp.start, sp.end, 1), (out += text), true)
  const take = (r, at) => (r.segments.forEach(([s, e, ss, se, k]) => seg(out.length + s, out.length + e, at + ss, at + se, k)), diagnostics.push(...(r.diagnostics ?? [])), (out += r.text))
  const each = (xs, f) => xs.forEach((x, i) => (i && put(", "), f(x, i)))
  for (const h of hostNameSpans(program)) if (h.name === ns) report("LK0107", h.start, h.end, "LK0107", { ns, language: L.name })

  const parts = (ps) => ps.flatMap((p) => p.optional ? parts(p.optional) : p.name !== undefined ? [p] : [])
  const part = (tk, p) => tk.kind === "code" ? tk.text : Array.isArray(p.type) || ["string", "word"].includes(p.type) || L.enums[p.type] ? quote(tk.value) : ["int", "number"].includes(p.type) ? String(tk.value) : tk.text
  function value(s, f) {
    const { state } = s
    if (state === "error") return !!s.fallback && value(s.fallback, f)
    if (state === "absent") return false
    if (state === "const") return put(`${ns}.${s.name}`)
    if (state === "code") return put(s.island.text, s.island)
    if (state === "inline") return put("{ "), each(Object.entries(s.fields), ([k, x]) => (put(`${k}: `), put(quote(x.value), x.spans[0]))), put(" }")
    if (state === "literal" && !s.spans.length) return put(js(s.value))
    const many = state === "records" || (state === "ref" ? f.list : Array.isArray(s.value))
    const items = state === "records" ? s.records : state === "ref" ? s.names : many ? s.value : [s.value]
    if (many) put("[")
    each(items, (x, i) => state === "records" ? (put("{ "), each(parts(f.definition.pattern).filter((p) => x[p.name]), (p) => (put(`${p.name}: `), put(part(x[p.name], p), x[p.name]))), put(" }"))
      : put(state === "ref" ? x : js(x), s.spans[i]))
    return many ? put("]") : true
  }

  function emitRecord(d, form) {
    put(`${d.indent}${d.exported || exportAll ? "export " : ""}const `)
    put(d.name, d.nameSpan)
    put(`${form.extern ? `: ${ns}.${form.type}` : ""} = { `)
    let first = !nameField
    if (nameField) put(`${nameField}: `), put(quote(d.name), d.nameSpan)
    for (const f of form.fields) {
      const s = d.fields[f.name], at = out.length
      if (!first) put(", ")
      put(`${f.name}: `, s.state === "records" ? Object.values(s.records[0] ?? {})[0] : s.span ?? s.island ?? s.spans?.[0])
      if (value(s, f) || (f.required && !d.ok && put("null!"))) first = false
      else (out = out.slice(0, at)), segments.splice(segments.findIndex((x) => x[0] >= at) >>> 0)
    }
    put(" }")
  }

  for (const x of [...program.host, ...program.declarations].sort((a, b) => a.start - b.start)) {
    if (!x.form) {
      const t = source.slice(x.start, x.end)
      if (def.rewrite && plugin) take(plugin.rewrite({ language: L, text: t, line: positionAt(source, x.start).line, context: "host", namespace: ns }), x.start)
      else {
        if (def.rewrite && !warned) (warned = true), report("LK0309", x.start, x.start, "LK0309", { what: "; rewrites not applied" }, "warning")
        seg(out.length, out.length + t.length, x.start, x.end, 0)
        out += t
      }
      continue
    }
    const form = L.forms.find((f) => f.id === x.form), start = out.length, lines = countNewlines(source.slice(x.start, x.end)), decl = `${x.keyword} ${x.name}`
    const rec = form.emit === "record" && !form.fields.some((f) => f.kind === "code")
    const r = rec ? emitRecord(x, form) : plugin?.emit({ language: L, program, declaration: x, namespace: ns, loaded: options.loaded ?? {}, hooks: options.hooks })
    const good = r && countNewlines(r.text) === lines
    if (rec || good) count++, good && take(r, 0)
    else if (r) report("LK0108", x.nameSpan.start, x.nameSpan.end, "LK0108", { decl, got: countNewlines(r.text), want: lines })
    else report("LK0309", x.keywordSpan.start, x.keywordSpan.end, "LK0309", { what: ` to lower \`${decl}\`` })
    if (!good) out += "\n".repeat(lines)
    declarations.push({ kind: x.keyword, form: x.form, type: x.type, name: x.name, line: x.line, exported: x.exported || exportAll, lowered: { start, end: out.length } })
  }
  const hidden = new Set([...program.hostNames, ...program.declarations.map((x) => x.name)])
  const values = L.prelude.values.filter((x) => !hidden.has(x)), types = L.prelude.types.filter((x) => !hidden.has(x))
  const named = [...values, ...types.map((t) => `type ${t}`)], from = ` from ${quote(runtime)}; `
  const prelude = count > 0 || L.prelude.always ? `import * as ${ns}${from}${named.length ? `import { ${named.join(", ")} }${from}` : ""}` : ""
  const w = prelude.length
  return {
    code: prelude + out, segments: segments.map(([s, e, ...rest]) => [s + w, e + w, ...rest]).sort((a, b) => a[0] - b[0]),
    declarations: declarations.map((x) => ({ ...x, lowered: { start: x.lowered.start + w, end: x.lowered.end + w } })),
    program, diagnostics, preludeLength: w, imports: { module: runtime, namespace: ns, values, types },
  }
}
