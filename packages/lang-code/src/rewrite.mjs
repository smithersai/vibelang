// Literal rewriters (design 5.6): `unit` and `match` rules on code characters only. The scanner decides what is
// code; a template's `${ }` holes are code runs, so they are rewritten too, and strings, comments and regular
// expression literals are copied unchanged. A rewritten token is a kind-1 segment; everything else is kind 0.
import { positionAt } from "vibelang-lang"
import { quote, runs } from "vibelang-lang/scan"

/** Text with segments (generated offsets relative to `text`, source offsets absolute) and diagnostics. */
export function builder() {
  const o = { text: "", segments: [], diagnostics: [] }
  o.add = (text, s, e, kind = 1) => (s !== undefined && text && o.segments.push([o.text.length, o.text.length + text.length, s, e, kind]), (o.text += text), o)
  o.take = (r) => (r.segments.forEach(([a, b, s, e, k]) => o.segments.push([o.text.length + a, o.text.length + b, s, e, k])), o.diagnostics.push(...(r.diagnostics ?? [])), (o.text += r.text), o)
  return o
}

export function diagnostic(program, code, s, e, text, category = "error") {
  const a = positionAt(program.source, s), b = positionAt(program.source, e)
  return { ...(program.file !== undefined && { file: program.file }), line: a.line, column: a.column, endLine: b.line, endColumn: b.column, category, code, text, origin: "kit" }
}

const cache = new WeakMap()
function compiled(L) {
  if (!cache.has(L)) cache.set(L, (L.definition.rewrite?.literals ?? []).map((r) => ({
    ...r,
    re: new RegExp(r.kind === "unit" ? `^([0-9][0-9_]*(?:\\.[0-9]+)?)[ \\t]+(${Object.keys(r.units).join("|")})(?![\\w$])` : `^(?:${r.match})(?![\\w$])`),
  })))
  return cache.get(L)
}

// The unit a `decimals` or `times` rule counts in: the one with 0 decimals or times "1".
const base = (rule, spec) => Object.keys(rule.units).find((u) => ("decimals" in spec ? rule.units[u].decimals === 0 : rule.units[u].times === "1")) ?? "units"

function apply(rule, m, hooks) {
  if (rule.kind === "unit") {
    const amount = m[1].replace(/_/g, ""), spec = rule.units[m[2]], [whole, fraction = ""] = amount.split(".")
    const n = (v) => `${v}${rule.type === "bigint" ? "n" : ""}`
    const bad = "decimals" in spec ? fraction.length > spec.decimals : amount.includes(".")
    if (bad) return { text: n(0), error: `${amount} ${m[2]} is not a whole number of ${base(rule, spec)}.` }
    return { text: n("decimals" in spec ? BigInt(whole + fraction.padEnd(spec.decimals, "0")) : BigInt(whole) * BigInt(spec.times)) }
  }
  const r = rule.hook ? hooks?.literals?.[rule.hook]?.(m[0]) ?? {} : {}, text = r.text ?? m[0]
  const forms = { text, lower: text.toLowerCase(), upper: text.toUpperCase() }
  return { error: r.error, text: rule.as.replace(/\$(text|lower|upper)(\.str)?/g, (_, k, str) => (str ? quote(forms[k]) : forms[k])) }
}

/**
 * Rewrites source[start, end) with the language's literal rules. Rules are tried in definition order at each
 * number or word start; a token no rule takes is copied whole, so its digits are not looked at again.
 */
export function literals(L, program, start, end, hooks) {
  const src = program.source, rules = compiled(L), o = builder()
  let from = start
  const flush = (to) => o.add(src.slice(from, to), from, to, 0)
  for (const run of runs(src.slice(start, end))) {
    if (run.kind !== "code") continue
    for (let i = start + run.start, stop = start + run.end; i < stop; ) {
      if (!/[\w$]/.test(src[i]) || /[\w$.]/.test(src[i - 1] ?? "")) { i++; continue }
      const rest = src.slice(i, stop)
      let hit
      for (const rule of rules) {
        const m = rule.re.exec(rest)
        if (m && (hit = { rule, m, r: apply(rule, m, hooks) })) break
      }
      if (!hit) { i += /^[0-9][\w.]*|^[\w$]+/.exec(rest)[0].length; continue }
      flush(i)
      const len = hit.m[0].length
      o.add(hit.r.text, i, i + len)
      if (hit.r.error) o.diagnostics.push(diagnostic(program, "LK0110", i, i + len, hit.r.error))
      i = from = i + len
    }
  }
  flush(end)
  return o
}

/** The plug-in's `rewrite`: a run of host text, an island or a block body (same newline count, 7.2). */
export function rewrite(input) {
  const { language: L, text } = input
  const program = input.program ?? { source: "\n".repeat(Math.max(0, input.line - 1)) + text }
  const at = input.program ? input.offset ?? 0 : program.source.length - text.length
  const r = literals(L, program, at, at + text.length, input.hooks)
  return { text: r.text, segments: r.segments.map(([a, b, s, e, k]) => [a, b, s - at, e - at, k]), diagnostics: r.diagnostics }
}
