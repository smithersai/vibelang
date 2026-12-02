// Skill examples: a clean pin, else the form's shortest clean declaration in examples/ (D16).
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join, relative, resolve } from "node:path"
import { check, lowerFile } from "vibelang-lang-cli"
import { slash } from "./fences.mjs"

const trim = (text) => text.replace(/^(?:[ \t]*\n)+/, "").trimEnd()

/** The declaration and those of its file it references, transitively, in source order. */
function closure(program, declaration) {
  const byName = new Map(program.declarations.map((d) => [d.name, d])), seen = new Set([declaration.name]), queue = [declaration]
  const visit = (s) => s?.state === "ref" ? s.names : s?.state === "inline" ? Object.values(s.fields).flatMap(visit) : s?.state === "records" ? s.records.flatMap((r) => Object.values(r).filter((v) => v.kind === "word").map((v) => v.text)) : []
  for (const d of queue) for (const n of Object.values(d.fields).flatMap(visit)) if (byName.has(n) && !seen.has(n)) seen.add(n), queue.push(byName.get(n))
  return program.declarations.filter((d) => seen.has(d.name))
}

function example(form, file, lowered, declaration) {
  const { program } = lowered, span = lowered.declarations.find((d) => d.name === declaration.name).lowered
  const blocks = closure(program, declaration).map((d) => ({ name: d.name, source: trim(program.source.slice(d.start, d.end)) }))
  const filled = Object.values(declaration.fields).filter((f) => f.state === "const" || (f.state === "literal" && f.source === "default")).length
  return { form, file, name: declaration.name, source: blocks.map((b) => b.source).join("\n\n"), lowered: trim(lowered.code.slice(span.start, span.end)).split("\n").filter((l) => l.trim()).join("\n"), names: blocks.map((b) => b.name), blocks, filled }
}

export function exampleFiles(loaded) {
  const dir = join(loaded.root, "examples")
  return existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(loaded.language.extension)).sort().map((f) => join(dir, f)) : []
}
const lowerAt = (loaded, path, lower = lowerFile) => lower(loaded, path, readFileSync(path, "utf8"), { file: slash(relative(loaded.root, path)) })

export const unusedPins = (definition, ex) => Object.entries(definition.skill?.examples ?? {}).filter(([f, ref]) => `${ex[f]?.file}#${ex[f]?.name}` !== ref)

export async function harvestExamples(loaded) {
  const language = loaded.language, out = {}, files = exampleFiles(loaded), pins = Object.entries(language.definition.skill?.examples ?? {}).map(([form, ref]) => [form, resolve(loaded.root, ref.split("#")[0]), ...ref.split("#")])
  // One check of examples/ and pinned files; clean: no error in it or what it references.
  const paths = [...new Set([...files, ...pins.map((p) => p[1])])].filter(existsSync), result = paths.length && (await check(loaded, { files: paths }))
  const cleanOf = (path, test) => {
    const l = result.lowered[path], lineOf = (offset) => l.program.source.slice(0, offset).split("\n").length
    const errors = result.diagnostics.filter((d) => d.category === "error" && d.file === l.program.file).map((d) => d.line)
    const clean = (x) => x.ok && !errors.some((n) => n >= lineOf(x.start) && n <= lineOf(x.end))
    return l.program.declarations.filter((d) => test(d) && closure(l.program, d).every(clean)).map((d) => [d, l])
  }
  for (const [form, abs, path, name] of pins) for (const [d, l] of paths.includes(abs) ? cleanOf(abs, (x) => x.name === name && x.form === form) : []) out[form] = example(form, slash(path), l, d)
  for (const form of language.forms.filter((f) => !out[f.id])) {
    let best
    for (const path of files) for (const [d, l] of cleanOf(path, (x) => x.form === form.id)) if (!best || d.end - d.start < best[0]) best = [d.end - d.start, example(form.id, slash(relative(loaded.root, path)), l, d)]
    if (best) out[form.id] = best[1]
  }
  return Object.fromEntries(language.forms.filter((f) => out[f.id]).map((f) => [f.id, out[f.id]]))
}

/** One example per rewrite rule (5.6) in the lowerings of examples/: a rewritten token or statement line. */
export async function literalExamples(loaded, options = {}) {
  const rw = loaded.language.definition.rewrite ?? {}, rules = [...(rw.literals ?? []), ...(rw.statements ?? [])], found = []
  const test = (rule) => new RegExp(rule.kind === "unit" ? `^[0-9][0-9_]*(\\.[0-9]+)?[ \\t]+(${Object.keys(rule.units).join("|")})$` : `^(?:${rule.match})$`)
  for (const path of exampleFiles(loaded)) {
    const source = readFileSync(path, "utf8"), l = await lowerAt(loaded, path, options.lower)
    for (const [g0, g1, s0, s1, kind] of l.segments) {
      const from = source.slice(s0, s1), to = l.code.slice(g0, g1)
      if (kind === 1 && from !== to) rules.forEach((rule, i) => (found[i] ??= rule.kind && test(rule).test(from) ? { from, to } : undefined))
    }
    const src = source.split("\n"), out = (" ".repeat(l.preludeLength) + l.code.slice(l.preludeLength)).split("\n")
    rules.forEach((rule, i) => {
      const k = rule.keyword ? src.findIndex((line, n) => new RegExp(`^\\s*${rule.keyword}\\s`).test(line) && out[n] !== undefined && out[n].trim() !== line.trim()) : -1
      if (k >= 0) found[i] ??= { from: src[k].trim(), to: out[k].trim() }
    })
  }
  return rules.map((rule, i) => ({ rule, example: found[i] }))
}
