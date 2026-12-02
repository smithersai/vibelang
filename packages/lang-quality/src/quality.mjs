// runQuality, bench and evalFiles (design 10.10, feature 12).
import { spawnSync } from "node:child_process"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { parse, toLowered, toSource } from "vibelang-lang"
import { check, checkVirtual, compilerInfo, lowerFile } from "vibelang-lang-cli"
import { cleanProgram, seededDefects } from "./defects.mjs"
import { fuzzParser, fuzzStructure, structured } from "./fuzz.mjs"
import { sampleProgram } from "./sample.mjs"
import TEXT from "./text.json" with { type: "json" }

export const rename = (L, source, suffix) => [...new Set(parse(L, source).declarations.map((d) => d.name))].reduce((t, n) => t.replace(new RegExp(`(?<![\\w$])${n.replace(/\$/g, "\\$")}(?![\\w$])`, "g"), `${n}_${suffix}`), source)
const result = (runs, problems) => ({ runs, ok: runs > 0 && !problems.length, problems })

/** The fast parse oracle: [] when `--estree` parses the lowered text. */
export const estree = (file, code) => ((r) => (r.stdout.startsWith('{"ast"') ? [] : [`${file} --estree: ${r.stdout}${r.stderr}`.trim()]))(spawnSync(compilerInfo().binary, ["--estree", file], { input: code, encoding: "utf8", maxBuffer: 1 << 28 }))

export async function lowerTypecheck(loaded, { seed, programs }) {
  const L = loaded.language, sources = {}, problems = []
  for (let s = seed, i = 0; i < programs && s < seed + programs * 20; s++) ((text) => text && (sources[`q${i}${L.extension}`] = rename(L, text, `q${i++}`)))(cleanProgram(L, s, 6))
  for (const [f, text] of Object.entries(sources)) problems.push(...estree(`${f}.vibe`, (await lowerFile(loaded, join(loaded.root, f), text, { noFiles: true })).code))
  problems.push(...(await checkVirtual(loaded, sources, { noFiles: true })).diagnostics.map((d) => `${d.file}:${d.line}:${d.column} ${d.code} ${d.text.split("\n")[0]}`))
  return result(Object.keys(sources).length, problems)
}

const shape = (p) => JSON.stringify(p.declarations.map((d) => [d.name, d.form, d.fields]), (k, v) => (["spans", "span", "start", "end", "text"].includes(k) ? undefined : v))
export function formatIdempotent(loaded, format, { seed, programs }) {
  const L = loaded.language, problems = []
  const inputs = Array.from({ length: programs }, (_, i) => [sampleProgram(L, { seed: seed + i }).source, structured(L, [seed + i, [0, 3, 6, 8, 9, 10].map((k) => [k, seed + 7 * i + k])]).text]).flat()
  for (const source of inputs) {
    const once = format.formatProgram(L, source), bad = format.formatProgram(L, once) !== once ? "not idempotent" : shape(parse(L, once)) !== shape(parse(L, source)) && "changes the parse"
    if (bad) problems.push(`${bad}: ${JSON.stringify(source).slice(0, 200)}`)
  }
  return result(inputs.length, problems)
}

export async function roundTrip(loaded, { seed, programs }) {
  const L = loaded.language, problems = []
  let runs = 0
  for (let i = 0; i < programs; i++) {
    const source = sampleProgram(L, { seed: seed + i }).source, low = await lowerFile(loaded, `${loaded.root}/rt${L.extension}`, source, { noFiles: true })
    // toLowered(toSource(p)) === p in a verbatim copy; a key or quoted name maps into its span.
    for (const [gs, ge, ss, se] of low.segments) for (let p = gs, copy = low.code.slice(gs, ge) === source.slice(ss, se); p < ge; p++, runs++) {
      const at = toSource(low, p).offset, back = toLowered(low, at).offset
      if (copy ? back !== p : at < ss || at > se) problems.push(`program ${seed + i}: lowered ${p} -> source ${at} -> lowered ${back}`)
    }
  }
  return result(runs, problems.slice(0, 5))
}

export async function verifyDefects(loaded, defects) {
  const L = loaded.language, files = {}, at = (r, k) => r.diagnostics.filter((x) => x.file === `${k}${L.extension}`)
  defects.forEach((d, i) => Object.assign(files, { [`base${i}${L.extension}`]: rename(L, d.base, `b${i}`), [`mutant${i}${L.extension}`]: rename(L, d.mutant, `m${i}`) }))
  const r = defects.length ? await checkVirtual(loaded, files) : { diagnostics: [] }
  return defects.map((d, i) => {
    const base = at(r, `base${i}`).map((x) => `${x.code} ${x.line}:${x.column}`), got = at(r, `mutant${i}`).map((x) => x.code)
    return { kind: d.kind, expect: d.expect, got, ok: !base.length && got.length > 0 && got.every((c) => c === d.expect), ...(base.length && { base }) }
  })
}

const FUZZ = { "never-throws": "Threw", "offsets-in-range": "OffsetRange", "segments-ordered": "SegmentOrder", "line-count": "LineCount" }
const dev = (path) => import(`vibelang-lang-dev/${path}`).catch(() => undefined)

export async function runQuality(loaded, options) {
  const { seed, executions } = options, programs = options.programs ?? 6, properties = {}, problems = {}
  const store = options.corpus ?? join(loaded.root, "test/corpus/fuzz"), parser = await fuzzParser(loaded, { seed, executions, store }), structure = await fuzzStructure(loaded, { seed, executions: executions * 2, store })
  for (const [name, tag] of Object.entries(FUZZ)) properties[name] = { runs: parser.executions, ok: !parser.findings.some((f) => f.signature === `PropertyError:${tag}` || (tag === "Threw" && f.signature.startsWith("Died"))) }
  properties["scanner-classification"] = { runs: structure.executions, ok: !structure.findings.length }
  const add = (name, r) => ((properties[name] = { runs: r.runs, ok: r.ok }), r.problems.length && (problems[name] = r.problems))
  const [format, replay] = [await dev("format"), await dev("ext/replay")], skipped = [[format, "format-idempotent"], [replay, "replays"]].filter(([x]) => !x).map(([, property]) => ({ property, reason: "needs vibelang-lang-dev" }))
  add("lower-typecheck", await lowerTypecheck(loaded, { seed, programs }))
  if (format) add("format-idempotent", formatIdempotent(loaded, format, { seed, programs }))
  add("position-round-trip", await roundTrip(loaded, { seed, programs }))
  const defects = await verifyDefects(loaded, seededDefects(loaded, { seed }))
  const replays = replay ? (await replay.replayExamples(loaded)).map((r) => ({ example: r.example, ok: r.ok, ...(r.detail && { detail: r.detail }) })) : []
  if (replay && !replays.length) skipped.push({ property: "replays", reason: "no example has a recording under test/replay" })
  const findings = [["parser", parser], ["structure", structure]].flatMap(([t, r]) => r.findings.map((f) => `${t} ${f.signature}: ${f.message} (input ${JSON.stringify(f.input).slice(0, 400)})`))
  return { seed, fuzz: { executions: parser.executions + structure.executions, findings }, properties, defects, replays, problems, skipped }
}

export const passed = (r) => !r.fuzz.findings.length && Object.values(r.properties).every((p) => p.ok) && r.defects.every((d) => d.ok) && r.replays.every((x) => x.ok)

export async function bench(loaded, options = {}) {
  const ext = loaded.language.extension, rounds = Math.max(1, options.rounds ?? 3), best = { parseMs: Infinity, lowerMs: Infinity, checkMs: Infinity }
  const files = ["examples", "corpus"].flatMap((d) => (existsSync(join(loaded.root, d)) ? readdirSync(join(loaded.root, d)).filter((f) => f.endsWith(ext)).sort().map((f) => join(loaded.root, d, f)) : []))
  const texts = files.map((f) => readFileSync(f, "utf8")), steps = { parseMs: (f, i) => parse(loaded.language, texts[i], { file: f, hooks: loaded.hooks }), lowerMs: (f, i) => lowerFile(loaded, f, texts[i]) }
  for (let r = 0, t; r < rounds; r++) for (const k of Object.keys(best)) {
    t = performance.now()
    k === "checkMs" ? await check(loaded, { files }) : await Promise.all(files.map(steps[k]))
    best[k] = Math.min(best[k], performance.now() - t)
  }
  return { files: files.length, rounds, ...Object.fromEntries(Object.entries(best).map(([k, v]) => [k, Math.round(v * 100) / 100])) }
}

export const fill = (text, values) => text.replace(/\{(name|hash|ext|file|expect|fence|model|program)\}/g, (m, k) => values[k] ?? m)
export const MODEL = "anthropic:claude-sonnet-5-5"
export function evalFiles(loaded, options = {}) {
  const L = loaded.language, prompt = (d) => fill(TEXT.evalPrompt, { name: L.name, expect: d.expect, fence: L.extension.slice(1), program: d.mutant.trimEnd() })
  const cases = seededDefects(loaded, options).map((d) => ({ name: d.kind, expect: d.expect, prompt: prompt(d), reference: d.base, mutant: d.mutant }))
  const n = L.name, values = { name: n, hash: L.hash.slice(0, 12), ext: L.extension, model: JSON.stringify(options.model ?? MODEL) }
  return { [`${n}.eval.vibe`]: fill(TEXT.evalFile, values), [`${n}.eval.cases.json`]: `${JSON.stringify(cases, null, 2)}\n`, [`${n}.eval.record.mjs`]: fill(TEXT.evalRecord, values) }
}

/** Runs <name>.eval.record.mjs: the reference answers, then the baseline. */
export function recordReference(loaded, dir, io) {
  const file = `${loaded.language.name}.eval.record.mjs`, r = spawnSync(process.execPath, ["--import", "vibelang/register", file], { cwd: dir, encoding: "utf8" })
  return r.status === 0 ? (io.stdout(r.stdout), 0) : (io.stderr(`${file} exited ${r.status}\n${r.stdout}${r.stderr}`), 1)
}
