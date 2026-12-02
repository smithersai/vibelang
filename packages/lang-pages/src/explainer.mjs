// The explainer page (feature 15): the ontology diagram, one section per form with its checked example and lowered
// line, before/after panels with token counts, and the rule list. A pure function of the definition and examples/.
import { formatDiagnostic, parse } from "vibelang-lang"
import { declaredOntology } from "vibelang-lang-ontology"
import { check, lowerFile } from "vibelang-lang-cli"
import { countTokens } from "vibelang-lang-cli/tokens"
import { harvestExamples, synopsis } from "vibelang-lang-skill"
import { esc, examples, page } from "./html.mjs"

/** The graph the diagram draws: the definition's ontology merged with the types declared in examples/ (9.7), the
 * invariant rules, and for each type that `implements` a declaration, the type of that declaration's form. */
export function explainerGraph(loaded, files = examples(loaded)) {
  const L = loaded.language, programs = files.map((e) => parse(L, e.source, { file: e.file, hooks: loaded.hooks }))
  const { objects, links, actions } = declaredOntology(L, programs), types = new Set(objects.map((o) => o.type))
  const formOf = (name) => programs.flatMap((p) => p.declarations).find((d) => d.name === name)?.form
  const backings = objects.filter((o) => o.backing).map((o) => ({ from: o.type, to: L.forms.find((f) => f.id === formOf(o.backing))?.type, name: o.backing })).filter((b) => types.has(b.to))
  return { objects, links, actions, invariants: L.rules.filter((r) => r.kind === "invariant"), backings, programs }
}

const CH = 7.2, LH = 16, PAD = 10, MINW = 170, MAXW = 360, GAPX = 48, GAPY = 70, MARGIN = 24
const MAXC = Math.floor((MAXW - 2 * PAD) / CH)
const r1 = (n) => Math.round(n * 10) / 10
const typeOf = (f) => `${f.kind === "code" && f.definition?.role === "prop" ? f.type : f.kind === "ref" || f.kind === "enum" ? f.type : f.kind === "code" ? `code:${f.type}` : f.kind}${f.list ? "[]" : ""}`
const count = (list, word) => `${list.length} ${word}${list.length === 1 ? "" : "s"}`
const indent = (t) => /^ */.exec(t)[0]

/** A line longer than a box holds, wrapped at spaces (a longer word is split) with its continuation indented. */
function wrap([text, cls]) {
  const pad = indent(text), out = []
  let line = ""
  for (const w of text.trim().split(/ +/).flatMap((w) => w.match(new RegExp(`.{1,${MAXC - pad.length - 2}}`, "g")) ?? [])) {
    const lead = out.length ? `${pad}  ` : pad
    if (line && lead.length + line.length + 1 + w.length > MAXC) out.push(lead + line), (line = w)
    else line = line ? `${line} ${w}` : w
  }
  out.push((out.length ? `${pad}  ` : pad) + line)
  return out.map((t) => [t, cls])
}

/** The text lines of one box: name, origin, identity, fields, invariant rules, then each action on the type as a badge. */
function boxLines(o, actions, invariants = []) {
  const lines = [[o.type, "title"], [o.declared ? "declared in source" : o.form ? `form ${o.form}` : "object type", "dim"], [`key ${o.key}`, "dim"]]
  if (o.title) lines.push([`title ${o.title}`, "dim"])
  if (o.backing) lines.push([`implements ${o.backing}`, "dim"])
  for (const f of o.fields) lines.push([`${f.name}: ${typeOf(f)}`, ""])
  for (const r of invariants.filter((x) => x.on === o.type)) lines.push([`rule ${r.code}${r.at ? ` at ${r.at}` : ""}: ${r.message}`, "rule"])
  for (const a of actions.filter((x) => x.on === o.type)) {
    lines.push([`action ${a.name}${a.declared ? `(${a.params.join(", ")})` : ""}${a.tier ? ` · ${a.tier}` : ""}`, "act"])
    for (const c of a.capabilities ?? []) lines.push([`  may ${c}`, "act"])
    for (const r of a.rules ?? []) lines.push([`  ${r.code} ${r.message}`, "act"])
    for (const r of a.runtimeRules ?? []) lines.push([`  require ${r.condition}: ${r.message}`, "act"])
  }
  return lines.flatMap(wrap)
}

/** The SVG diagram with a deterministic layered layout: a type sits one row above the deepest type it links to. */
export function diagram(graph) {
  const types = graph.objects.map((o) => o.type), index = new Map(types.map((t, i) => [t, i]))
  const links = graph.links.filter((l) => index.has(l.from) && index.has(l.to))
  // Links and `implements` arrows (dashed) are laid out together, so neither crosses a box the other avoids.
  const edges = [...links, ...(graph.backings ?? []).filter((b) => index.has(b.from) && index.has(b.to)).map((b) => ({ ...b, field: `implements ${b.name}`, backing: true }))]
  const level = new Map(), visiting = new Set()
  const depth = (t) => {
    if (level.has(t)) return level.get(t)
    if (visiting.has(t)) return 0
    visiting.add(t)
    const d = Math.max(-1, ...edges.filter((e) => e.from === t && e.to !== t).map((e) => depth(e.to))) + 1
    visiting.delete(t)
    level.set(t, d)
    return d
  }
  types.forEach(depth)
  const top = Math.max(0, ...level.values())
  const boxes = graph.objects.map((o) => {
    const lines = boxLines(o, graph.actions, graph.invariants)
    return { o, lines, row: top - level.get(o.type), w: r1(Math.min(MAXW, Math.max(MINW, Math.max(...lines.map(([t]) => Math.min(t.length, MAXC))) * CH + 2 * PAD))), h: lines.length * LH + 2 * PAD }
  })
  const rows = Array.from({ length: top + 1 }, (_, r) => boxes.filter((b) => b.row === r))
  const rowWidth = (row) => row.reduce((s, b) => s + b.w, 0) + GAPX * Math.max(0, row.length - 1)
  const width = Math.max(MINW, ...rows.map(rowWidth)), loops = edges.some((e) => e.from === e.to) ? 80 : 0
  const at = new Map()
  let y = MARGIN
  for (const row of rows) {
    // Barycenter of the types above that link here, so arrows cross less; ties keep definition order.
    const bary = (b) => {
      const xs = edges.filter((e) => e.to === b.o.type && at.has(e.from)).map((e) => at.get(e.from).cx)
      return xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : Infinity
    }
    row.sort((a, b) => bary(a) - bary(b) || index.get(a.o.type) - index.get(b.o.type))
    let x = MARGIN + (width - rowWidth(row)) / 2
    for (const b of row) at.set(b.o.type, Object.assign(b, { x: r1(x), y, cx: r1(x + b.w / 2) })), (x += b.w + GAPX)
    y += Math.max(0, ...row.map((b) => b.h)) + GAPY
  }
  const nodes = boxes.map((b) => `<g class="node${b.o.declared ? " declared" : ""}" data-type="${esc(b.o.type)}"><rect class="box" x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="6"/><rect class="head" x="${b.x + 1}" y="${b.y + 1}" width="${b.w - 2}" height="${LH + PAD - 2}" rx="5"/>${b.lines.map(([t, cls], i) => `<text${cls ? ` class="${cls}"` : ""} x="${r1(b.x + PAD + indent(t).length * 6)}" y="${b.y + PAD + (i + 1) * LH - 4}">${esc(t.trim())}</text>`).join("")}</g>`)
  const spread = (list, e, b) => (list.indexOf(e) - (list.length - 1) / 2) * Math.min(26, (b.w - 20) / Math.max(1, list.length))
  const lines = edges.map((e) => {
    const a = at.get(e.from), b = at.get(e.to), label = `${e.field}${e.many ? "[]" : ""}`
    let d, lx, ly
    if (a === b) {
      const x = a.x + a.w, y0 = a.y + LH + PAD
      d = `M${x} ${y0}C${x + 46} ${y0} ${x + 46} ${y0 + 34} ${x} ${y0 + 34}`, (lx = x + 50), (ly = y0 + 21)
    } else {
      const out = edges.filter((x) => x.from === e.from && x.to !== x.from), into = edges.filter((x) => x.to === e.to && x.to !== x.from)
      const down = b.row > a.row, up = b.row < a.row
      const x1 = r1(down || up ? a.cx + spread(out, e, a) : a.cx < b.cx ? a.x + a.w : a.x)
      const y1 = down ? a.y + a.h : up ? a.y : a.y + a.h / 2
      const x2 = r1(down || up ? b.cx + spread(into, e, b) : a.cx < b.cx ? b.x : b.x + b.w)
      const y2 = down ? b.y : up ? b.y + b.h : b.y + b.h / 2
      d = `M${x1} ${y1}L${x2} ${y2}`, (lx = r1((x1 + x2) / 2)), (ly = r1((y1 + y2) / 2 - 4))
    }
    return `<g class="edge${e.backing ? " backing" : ""}" data-from="${esc(e.from)}" data-to="${esc(e.to)}" data-${e.backing ? `name="${esc(e.name)}"` : `field="${esc(e.field)}"`}><path d="${d}" marker-end="url(#arrow)"/><text x="${lx}" y="${ly}" text-anchor="${a === b ? "start" : "middle"}">${esc(label)}</text></g>`
  })
  const w = r1(width + 2 * MARGIN + loops), h = r1(y - GAPY + MARGIN)
  return `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="Ontology diagram: ${boxes.length} object types, ${links.length} links" data-nodes="${boxes.length}" data-edges="${links.length}" data-backings="${edges.length - links.length}"><defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z"/></marker></defs>${lines.join("")}${nodes.join("")}</svg>`
}

function defaultOf(d) {
  if (d === undefined) return ""
  if (d === null || typeof d !== "object" || Array.isArray(d)) return JSON.stringify(d)
  if (d.const) return d.const
  if (d.keyword) return `by keyword: ${Object.entries(d.keyword).map(([k, v]) => `${k} → ${JSON.stringify(v)}`).join(", ")}`
  if (d.when) return `${JSON.stringify(d.then)} when ${Object.entries(d.when).map(([k, v]) => `${k} is ${JSON.stringify(v)}`).join(", ")}, else ${JSON.stringify(d.else)}`
  return JSON.stringify(d)
}
const writtenAs = (form, f) => f.keys.length ? f.keys.map((k) => `<code>${esc(k)}</code>`).join(" or ")
  : f.definition.pattern ? `<code>${esc(f.definition.pattern.map((p) => p.lit ?? (p.optional ? "[…]" : `<${p.name}>`)).join(" "))}</code>`
  : [form.definition.header?.from, form.definition.header?.inline, ...(form.definition.header?.parts ?? []).map((p) => p.field)].includes(f.name) ? "header" : "body"

function formSection(form, ex) {
  const rows = form.fields.map((f) => `<tr><td><code>${esc(f.name)}</code></td><td>${writtenAs(form, f)}</td><td><code>${esc(typeOf(f))}</code></td><td>${f.required ? "required" : esc(defaultOf(f.definition.default)) || "optional"}${f.repeat ? ", repeatable" : ""}</td><td>${esc(f.definition.doc ?? "")}</td></tr>`).join("\n")
  const example = ex ? `<div class="pair"><figure><figcaption>${esc(ex.file)}: <code>${esc(ex.name)}</code>${ex.names.length > 1 ? " with what it references" : ""}</figcaption><pre class="example-source" data-form="${esc(form.id)}">${esc(ex.source)}</pre></figure>
<figure><figcaption>Lowered VibeLang of <code>${esc(ex.name)}</code></figcaption><pre class="example-lowered" data-form="${esc(form.id)}" data-file="${esc(ex.file)}" data-name="${esc(ex.name)}">${esc(ex.lowered)}</pre></figure></div>`
    : `<p class="muted">No declaration of this form under examples/ checks clean, so none is shown.</p>`
  return `<section class="form" id="form-${esc(form.id)}">
<h3><code>${esc(form.keywords.join(" | "))}</code> declares <code>${esc(form.type)}</code></h3>
<p><code>${esc(synopsis(form))}</code>${form.definition.doc ? ` ${esc(form.definition.doc)}` : ""}</p>
<table><thead><tr><th>Field</th><th>Written as</th><th>Type</th><th>Default</th><th>Notes</th></tr></thead><tbody>
${rows}
</tbody></table>
${example}
</section>`
}

function ruleList(language, graph) {
  const where = (a) => graph.programs.find((p) => p.declarations.some((d) => d.name === a.name))?.file
  const rows = [
    ...language.rules.map((r) => [r.code, r.kind === "action" ? `action ${r.action} on ${r.on}` : `invariant on ${r.on}`, r.message, r.because ?? "compile time, and at run time through the guard"]),
    ...graph.actions.filter((a) => a.declared).flatMap((a) => a.runtimeRules.map((r) => [`require ${r.condition}`, `action ${a.name} on ${a.on}`, r.message, `run time, ${where(a)}:${r.line}`])),
  ]
  const acts = graph.actions.map((a) => `<tr><td><code>${esc(a.name)}</code></td><td><code>${esc(a.on)}</code></td><td>${a.declared ? "declared in source" : esc(a.tier ?? "")}</td><td>${esc([...(a.capabilities ?? []), ...(a.params ?? []).map((p) => `param ${p}`)].join(", "))}</td><td>${esc(a.doc ?? "")}</td></tr>`).join("\n")
  return `${rows.length ? `<table class="rules"><thead><tr><th>Rule</th><th>Applies to</th><th>Message</th><th>Checked</th></tr></thead><tbody>
${rows.map((r) => `<tr><td><code>${esc(r[0])}</code></td><td>${esc(r[1])}</td><td>${esc(r[2])}</td><td>${esc(r[3])}</td></tr>`).join("\n")}
</tbody></table>` : `<p class="muted">The language declares no rules.</p>`}
${acts ? `<h3>Actions</h3><table><thead><tr><th>Action</th><th>On</th><th>Tier</th><th>Capabilities and parameters</th><th>Notes</th></tr></thead><tbody>
${acts}
</tbody></table>` : ""}`
}

export async function explainerHtml(loaded) {
  const L = loaded.language, files = examples(loaded), graph = explainerGraph(loaded, files), harvested = await harvestExamples(loaded)
  // Before/after panels only for programs that check clean, as the form examples (the same `check` harvestExamples runs).
  const checked = files.length ? await check(loaded, { files: files.map((e) => e.path) }) : { diagnostics: [] }, panels = []
  for (const e of files) {
    const errors = checked.diagnostics.filter((d) => d.category === "error" && d.file === e.file)
    if (errors.length) {
      panels.push(`<section class="panel unchecked"><h3>${esc(e.file)}</h3><p class="muted">This program does not check clean (${count(errors, "error")}), so it has no before/after panel.</p>
<pre class="diagnostics" data-file="${esc(e.file)}">${esc(errors.map(formatDiagnostic).join("\n"))}</pre></section>`)
      continue
    }
    const lowered = await lowerFile(loaded, e.path, e.source, { file: e.file }), a = countTokens(e.source), b = countTokens(lowered.code)
    panels.push(`<section class="panel"><h3>${esc(e.file)}</h3><p class="muted">${a} tokens written, ${b} tokens lowered (${(b / Math.max(1, a)).toFixed(2)}×).</p>
<div class="pair"><figure><figcaption>Before: ${esc(e.file)}</figcaption><pre class="before" data-file="${esc(e.file)}">${esc(e.source)}</pre></figure>
<figure><figcaption>After: ${esc(e.file)}.vibe</figcaption><pre class="after" data-file="${esc(e.file)}" data-tokens="${b}">${esc(lowered.code)}</pre></figure></div></section>`)
  }
  const declared = graph.objects.filter((o) => o.declared).length
  const body = `<h1>${esc(L.name)} <span class="badge">${esc(L.extension)}</span></h1>
<p class="lead">${esc(L.definition.doc ?? `A language built with the VibeLang language kit.`)}</p>
<p class="muted">${count(L.forms, "form")}, ${count(graph.objects, "object type")}${declared ? ` (${declared} declared in examples/)` : ""}, ${count(graph.links, "link")}, ${count(graph.actions, "action")}, ${count(L.rules, "rule")}. Definition hash <code>${L.hash.slice(0, 12)}</code>.</p>
<nav><a href="#ontology">Ontology</a><a href="#forms">Forms</a><a href="#before-after">Before and after</a><a href="#rules">Rules</a></nav>
<h2 id="ontology">Ontology</h2>
<div class="diagram">${diagram(graph)}</div>
<p class="legend">Boxes are object types with their key, fields and invariant rules; arrows are links, labelled with the field (<code>[]</code> for a list). Actions sit on the type they act on, with their tier, capabilities and rules.${graph.backings.length ? " A dashed arrow goes from a type to the type of the declaration that implements it." : ""}${declared ? " Amber boxes are types declared in source; their <code>require</code> rules run when the action is called." : ""}</p>
<h2 id="forms">Forms</h2>
${L.forms.length ? L.forms.map((f) => formSection(f, harvested[f.id])).join("\n") : `<p class="muted">This language has no surface forms yet: its ontology is the whole definition.</p>`}
<h2 id="before-after">Before and after</h2>
${panels.length ? panels.join("\n") : `<p class="muted">No programs under examples/.</p>`}
<h2 id="rules">Rules</h2>
${ruleList(L, graph)}`
  return page(loaded, `${L.name} explained`, body)
}
