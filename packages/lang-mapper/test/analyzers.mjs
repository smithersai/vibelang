// Shared by check-parity.mjs and the analyzer unit tests: the acceptance cases, their Go-mapper goldens (converted
// to UTF-16 projections), their expected codes renamed through packs/*/codes.json, and an in-process runner of the
// analyzer packs' check hooks over a golden projection with a scripted queryType.
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { codecFor, hostTypeScript } from "vibelang-lang-lower"
import { virtualView } from "../src/check.ts"
import { codeMap } from "./parity.mjs"

const here = dirname(fileURLToPath(import.meta.url))
export const repo = resolve(here, "../../..")
export const casesDir = join(repo, "typescript/vibelang/cases")
export const goldensDir = join(repo, "artifacts/plugin-arch/goldens")
/** The packs whose check and emit hooks this work item owns (schema: emit only; syntax: check only), with their diagnostic prefixes. */
export const ANALYZER_PACKS = [["effect", "EK"], ["durable", "DUR"], ["match", "MT"], ["brand", "BR"], ["schema", "SC"], ["syntax", "SX"]]

const renames = codeMap(join(repo, "packs"))
/** A legacy code (EK5504) under its pack's prefix (DUR5504). */
export const rename = code => renames[code] ?? code

/** The case's input files with a golden: [{ rel, path, golden }]. */
export function caseInputs(name) {
  const dir = join(casesDir, name)
  const found = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile()) continue
    const golden = join(goldensDir, "typescript/vibelang/cases", name, entry.name + ".json")
    if (existsSync(golden)) found.push({ rel: entry.name, path: join(dir, entry.name), golden: JSON.parse(readFileSync(golden, "utf8")) })
  }
  return found
}

/** Error codes a case expects (its `// expect:` line) and, when it has one, expected/diagnostics.txt as { file, line, column, category, code }. */
export function expectations(name) {
  const dir = join(casesDir, name)
  const codes = new Set()
  let located
  for (const entry of readdirSync(dir)) {
    if (!/\.(vibe|vibex|ts|tsx)$/.test(entry)) continue
    const head = /^\/\/ expect:([^\n]*)/.exec(readFileSync(join(dir, entry), "utf8"))
    for (const code of head?.[1].match(/\b[A-Z]+\d{4,5}\b/g) ?? []) codes.add(rename(code))
  }
  const listed = join(dir, "expected/diagnostics.txt")
  if (existsSync(listed)) {
    located = []
    for (const line of readFileSync(listed, "utf8").split("\n")) {
      const m = /^(.+?)\((\d+),(\d+)\): (error|warning|suggestion|message) ([A-Z]+\d+)/.exec(line)
      if (m) located.push({ file: m[1], line: +m[2], column: +m[3], category: m[4], code: rename(m[5]) })
    }
  }
  return { codes, located }
}

/** A golden (UTF-8 offsets, 6-tuple segments) as a lang-dag Projection over source (UTF-16). */
export function goldenProjection(source, golden, packs = ANALYZER_PACKS.map(([p]) => p)) {
  const original = codecFor(source, "utf-8"), virtual = codecFor(golden.text, "utf-8")
  return {
    text: golden.text, extension: golden.extension ?? ".ts", directives: [], diagnostics: [], supplemental: [], packs,
    segments: golden.segments.map(([vs, ve, os, oe, kind, features]) => ({ virtualStart: virtual.fromWire(vs), virtualEnd: virtual.fromWire(ve),
      originalStart: original.fromWire(os), originalEnd: original.fromWire(oe), kind, features })),
  }
}

let loaded
/** The analyzer packs' hook modules that exist: Map<pack, { codes, hooks }>. */
export async function analyzerPacks() {
  if (loaded) return loaded
  loaded = new Map()
  for (const [name, codes] of ANALYZER_PACKS) {
    const hooks = {}
    for (const kind of ["check", "emit"]) {
      const path = join(repo, "packs", name, "src", kind + ".ts")
      if (existsSync(path)) hooks[kind] = (await import(path))[kind]
    }
    loaded.set(name, { name, language: { name, codes }, hooks })
  }
  return loaded
}

/**
 * Runs the analyzer packs' check hooks over a projection (a golden's by default) in process, as lang-mapper's
 * checkFile does, and returns their diagnostics with prefixed codes (`DUR5504`) in source offsets, plus every
 * queryType request. `types(request, at)` answers queryType; `at` is the text at the request's offset.
 */
export async function runChecks({ fileName, source, golden, projection, diagnostics = [], projectFileNames = [fileName], types, options = {}, rules = {} }) {
  const packs = await analyzerPacks()
  projection ??= goldenProjection(source, golden)
  const virtual = virtualView(fileName, projection)
  const queries = []
  const queryType = async request => {
    queries.push(request)
    const text = request.originalOffset === false ? projection.text : source
    const at = /^[\w$.]*/.exec(text.slice(request.offset))[0]
    return (types && await types(request, at)) ?? { found: false }
  }
  const found = [], replaced = []
  for (const [name, pack] of packs) {
    if (!pack.hooks.check) continue
    const result = await pack.hooks.check({ fileName, language: name, originalText: source, projectFileNames, diagnostics, options,
      queryType, ts: hostTypeScript, virtual })
    // The project's rules option over each diagnostic's default category, as lang-mapper's Engine.severity does.
    const tag = d => { const code = `${pack.language.codes}${String(d.code).padStart(4, "0")}`; return { ...d, code, category: rules[code] ?? d.category ?? "error", pack: name } }
    for (const d of result?.diagnostics ?? []) { const out = tag(d); if (out.category !== "off") found.push(out) }
    for (const r of result?.replaceDiagnostics ?? []) replaced.push({ index: r.index, replacement: r.replacement && tag(r.replacement) })
  }
  return { diagnostics: found, replaced, queries }
}

/** Effect's lint rules VibeLang imports, by the plugin's rule name, with the plugin's default severity. */
export const EFFECT_RULES = { floatingEffect: ["EK3801", "error"], effectSleepZeroToYieldNow: ["EK3833", "suggestion"], extendsNativeError: ["EK3837", "off"],
  schemaLiteralNonFinite: ["EK38108", "error"], unnecessaryArrowBlock: ["EK38123", "off"] }

/**
 * The lang-mapper `rules` option a case's tsconfig.json stands for: the @effect/language-service plugin turns the
 * imported lint rules on at their defaults and its diagnosticSeverity overrides them; `vibe.severities` sets codes.
 */
export function caseRules(name) {
  let config
  try { config = JSON.parse(readFileSync(join(casesDir, name, "tsconfig.json"), "utf8")) } catch { return {} }
  const rules = {}
  const plugin = (config.compilerOptions?.plugins ?? []).find(p => p?.name === "@effect/language-service")
  if (plugin) {
    for (const [code, severity] of Object.values(EFFECT_RULES)) rules[code] = severity
    for (const [rule, severity] of Object.entries(plugin.diagnosticSeverity ?? {})) if (EFFECT_RULES[rule]) rules[EFFECT_RULES[rule][0]] = severity
  }
  for (const [code, severity] of Object.entries(config.vibe?.severities ?? config.compilerOptions?.vibelang?.severities ?? {})) rules[rename(code)] = severity
  return rules
}

/** Line and 1-based column of offset in text. */
export function lineColumn(text, offset) {
  const before = text.slice(0, offset)
  const line = before.split("\n").length
  return { line, column: offset - before.lastIndexOf("\n") }
}
