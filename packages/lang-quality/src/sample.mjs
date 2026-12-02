// Deterministic sampler and mutants (design 10.10); browser-safe, imports only vibelang-lang.
import { parse } from "vibelang-lang"

export const rng = (s) => () => {
  let t = (s = (s + 0x6d2b79f5) >>> 0)
  t = Math.imul(t ^ (t >>> 15), t | 1)
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}
const WORDS = ["ship", "measure", "delete", "cache", "compiler", "launch", "thread", "voice", "draft", "small", "fast", "plain"]
const isCode = (p) => p.optional ? p.optional.some(isCode) : `${p.type}`.startsWith("code:")
const hasCode = (f) => f.kind === "code" || (f.kind === "pattern" && f.definition.pattern.some(isCode))
const example = (f) => /`([^`]+)`/.exec(f.definition.doc ?? "")?.[1]
const sampleable = (form) => form.fields.every((f) => !hasCode(f) || example(f) !== undefined)

export function sampleProgram(language, options) {
  const r = rng(options.seed), pick = (xs) => xs[Math.floor(r() * xs.length)]
  const forms = language.forms.filter((f) => !options.forms || options.forms.includes(f.id))
  const usable = forms.filter(sampleable), skipped = forms.filter((f) => !sampleable(f)).map((f) => f.id)
  const names = {}, lines = []
  const text = () => JSON.stringify(Array.from({ length: 1 + Math.floor(r() * 4) }, () => pick(WORDS)).join(" "))
  const value = (kind, type) => kind === "string" ? text() : kind === "int" ? String(1 + Math.floor(r() * 300)) : kind === "number" ? String(Math.floor(r() * 50) / 10)
    : kind === "boolean" ? pick(["true", "false"]) : kind === "enum" ? pick(language.enums[type]) : kind === "ref" ? pick(names[type] ?? []) : pick(WORDS)
  const kindOf = (t) => ["string", "int", "number", "boolean", "word"].includes(t) ? t : language.enums[t] ? "enum" : "ref"
  const partsText = (parts) => parts.flatMap((p) => p.optional ? (r() < 0.5 ? [partsText(p.optional)] : []) : p.lit !== undefined ? [p.lit] : Array.isArray(p.type) ? [pick(p.type)] : [value(kindOf(p.type), p.type) ?? "x"]).join(" ")
  const ready = (f) => f.fields.every((x) => !x.required || x.kind !== "ref" || names[x.type]?.length || [f.definition.header?.inline, f.definition.header?.from].includes(x.name) && (names[x.type]?.length || f.definition.header?.inline === x.name))
  const refsIn = (form, f, ex) => {
    const st = parse(language, `${form.keywords[0]} X {\n  ${f.keys[0]} ${ex}\n}\n`).declarations[0]?.statements.find((s) => s.field === f.name)
    let out = ex
    for (const p of f.definition.pattern.filter((p) => p.name && st?.parts?.[p.name] && !isCode(p) && kindOf(p.type) === "ref").reverse()) {
      if (!names[p.type]?.length) return f.required ? ex : undefined
      const v = st.parts[p.name], at = v.start - f.keys[0].length - form.keywords[0].length - 8
      out = out.slice(0, at) + pick(names[p.type]) + out.slice(at + v.end - v.start)
    }
    return out
  }
  const emit = (form, i) => {
    const name = `${form.type}${i}`, h = form.definition.header ?? {}, coded = form.fields.some(hasCode), kw = pick(form.keywords)
    let head = `${coded ? form.keywords[0] : kw} ${name}`, used = new Set()
    const from = h.from && form.fields.find((x) => x.name === h.from)
    if (from && names[from.type]?.length) (head += ` from ${pick(names[from.type])}`), used.add(from.name)
    else if (h.inline) (head += ` ${text()}`), used.add(h.inline)
    for (const part of h.parts ?? []) {
      const f = form.fields.find((x) => x.name === part.field), ex = example(f)
      if (coded && f.definition.default !== undefined) continue
      const v = f.type === "params" ? (ex !== undefined || f.required ? `(${ex ?? ""})` : undefined) : f.kind === "ref" ? names[f.type]?.length ? pick(names[f.type]) : undefined : ex ?? value(f.kind, f.type)
      if (v !== undefined && (f.required || ex !== undefined || r() < 0.7)) (head += ` ${part.lead ? `${part.lead} ` : ""}${v}`), used.add(f.name)
    }
    const body = [], code = form.fields.find((f) => f.type === "block" || f.type === "foreign")
    if (code) used.add(code.name), body.push(...(code.type === "block" ? example(code).split(/;\s*/) : [example(code)]))
    for (const f of form.fields) {
      if (used.has(f.name) || (!f.required && r() < 0.4)) continue
      if (hasCode(f)) {
        const ex = example(f) !== undefined && f.keys.length ? refsIn(form, f, example(f)) : undefined
        if (ex !== undefined) body.push(`${f.keys[0]} ${ex}`)
        continue
      }
      const n = f.repeat ? 1 + Math.floor(r() * 2) : 1
      for (let k = 0; k < n; k++) {
        if (f.kind === "pattern") body.push(`${f.keys[0] ? `${f.keys[0]} ` : ""}${partsText(f.definition.pattern)}`)
        else if (f.keys.length && (f.kind !== "ref" || names[f.type]?.length)) body.push(`${f.keys[0]} ${Array.from({ length: f.list ? 1 + Math.floor(r() * 3) : 1 }, () => value(f.kind, f.type)).join(", ")}`)
      }
    }
    lines.push(`${head} {`, ...body.map((b) => `  ${b}`), "}", "")
    ;(names[form.type] ??= []).push(name)
  }
  for (let i = 1; i <= (options.declarations ?? 6) && usable.length; i++) {
    const ok = usable.filter(ready)
    emit(ok.length ? pick(ok) : usable.find((f) => !f.fields.some((x) => x.required && x.kind === "ref")) ?? usable[0], i)
  }
  return { source: lines.join("\n"), names, skipped }
}

const SCALAR = ["int", "number", "boolean", "enum", "word"]
export const KINDS = ["misspell-key", "drop-required", "bad-enum", "wrong-kind", "duplicate-key", "dangling-ref", "wrong-ref-type", "delete-token", "swap-tokens"]

export function mutateProgram(language, sampled, options) {
  const r = rng(options.seed), src = sampled.source, program = parse(language, src)
  const field = (d, name) => language.forms.find((f) => f.id === d.form).fields.find((x) => x.name === name)
  const stmts = program.declarations.flatMap((d) => d.statements.filter((s) => s.field).map((s) => ({ d, s, f: field(d, s.field) })))
  const valued = stmts.filter((x) => x.s.values.length)
  const splice = (start, end, text) => src.slice(0, start) + text + src.slice(end)
  const pick = (xs) => xs[Math.floor(r() * xs.length)]
  const kinds = options.kinds ?? KINDS, first = Math.floor(r() * kinds.length), wrongKind = valued.filter((x) => x.f.kind === "string")
  for (let i = 0; i < kinds.length; i++) {
    const kind = kinds[(first + i) % kinds.length]
    const c = {
      "misspell-key": stmts.filter((x) => x.s.key.length),
      "drop-required": stmts.filter((x) => x.f.required && x.s.key.length),
      "bad-enum": valued.filter((x) => x.f.kind === "enum"),
      "wrong-kind": wrongKind.length ? wrongKind : valued.filter((x) => SCALAR.includes(x.f.kind) && x.s.key.length),
      "duplicate-key": stmts.filter((x) => x.s.key.length && !x.f.repeat),
      "dangling-ref": valued.filter((x) => x.f.kind === "ref"),
      "wrong-ref-type": valued.filter((x) => x.f.kind === "ref" && program.declarations.some((d) => d.type !== x.f.type)),
      "delete-token": valued,
      "swap-tokens": stmts.filter((x) => x.s.values.length > 1 || (x.s.key.length === 1 && x.s.values.length === 1)),
    }[kind]
    if (!c.length) continue
    const { d, s, f } = pick(c), v = s.values[0], k = s.key[0]
    const line = (at) => [src.lastIndexOf("\n", at - 1) + 1, src.indexOf("\n", at) + 1]
    if (kind === "misspell-key") return { kind, expect: "LK0101", source: splice(k.start, k.end, `${k.text}zz`) }
    if (kind === "drop-required") return { kind, expect: "LK0105", source: splice(...line(s.start), "") }
    if (kind === "bad-enum") return { kind, expect: "LK0102", source: splice(v.start, v.end, "notaword") }
    if (kind === "wrong-kind") return { kind, expect: "LK0102", source: splice(v.start, v.end, f.kind === "string" ? "42" : '"42"') }
    if (kind === "duplicate-key") return { kind, expect: "LK0104", source: splice(line(s.start)[1], line(s.start)[1], src.slice(...line(s.start))) }
    if (kind === "dangling-ref") return { kind, source: splice(v.start, v.end, `Missing${d.name}`) }
    if (kind === "wrong-ref-type") return { kind, expect: "LK0210", source: splice(v.start, v.end, program.declarations.find((x) => x.type !== f.type).name) }
    if (kind === "delete-token") return { kind, source: splice(v.start, v.end, "") }
    const [x, y] = s.values.length > 1 ? s.values : [k, v]
    return { kind, source: src.slice(0, x.start) + src.slice(y.start, y.end) + src.slice(x.end, y.start) + src.slice(x.start, x.end) + src.slice(y.end) }
  }
  return { kind: kinds[0], source: src }
}
