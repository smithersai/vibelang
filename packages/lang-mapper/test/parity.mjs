#!/usr/bin/env node
// Differential parity harness: projects inputs with lang-mapper and compares text, extension, segments (with kind
// and features), diagnostics and supplemental outputs against Go-mapper goldens in the artifacts/plugin-arch/goldens
// format (UTF-8 byte offsets). Golden diagnostic codes are the Go mapper's EK numbers; they are renamed through the
// union of packs/*/codes.json (EK8301 -> BR8301) and compared with lang-mapper's prefixed codes. Usage: packs/README.md.
//
//   node test/parity.mjs [--pack P]           test/fixtures/P (default brand); every difference must be accepted
//   node test/parity.mjs --corpus [--pack P]  artifacts/plugin-arch/goldens over the repo inputs, vibelang.lang
//   options: --composition C  --goldens DIR --root SRC  --accepted FILE  --filter RE  --show N  --top N  --require-all
//
// A golden at DIR/<rel>.json pairs with the input SRC/<rel>. Exit status 1 when --require-all and any differs.
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { codesOf, DEFAULT_COMPOSITION, Engine, keywordsOf, loadComposition, loadPacks } from "vibelang-lang-dag"
import { codecFor, FeatureAll, findKeywords, scanTokens } from "vibelang-lang-lower"

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, "../../..")
const packsDir = join(repo, "packs")

function walk(dir, found = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) walk(path, found)
    else if (entry.name.endsWith(".json") && entry.name !== "index.json") found.push(path)
  }
  return found
}

/** Legacy Go-mapper code -> pack code, the union of packs/<p>/codes.json ({ "EK8301": "BR8301" }). */
export function codeMap(dir = packsDir) {
  const map = {}
  for (const pack of existsSync(dir) ? readdirSync(dir) : []) {
    const file = join(dir, pack, "codes.json")
    if (existsSync(file)) Object.assign(map, JSON.parse(readFileSync(file, "utf8")))
  }
  return map
}

const pad = code => String(code).padStart(4, "0")

/** A golden with its diagnostic codes (and codes quoted in messages) renamed to the packs' codes. */
export function normalizeGolden(golden, map) {
  if (!golden.diagnostics?.length) return golden
  const rename = code => map[code] ?? code
  return { ...golden, diagnostics: golden.diagnostics.map(d => ({ ...d, code: rename(`EK${pad(d.code)}`),
    message: d.message.replace(/\bEK\d{4}\b/g, rename) })) }
}

/** Encodes a lang-mapper output like the goldens: UTF-8 offsets, 6-tuple segments. */
function wireOutput(output, original) {
  const virtual = codecFor(output.text, "utf-8")
  return {
    text: output.text, extension: output.extension,
    segments: output.segments.map(s => [virtual.toWire(s.virtualStart), virtual.toWire(s.virtualEnd),
      original.toWire(s.originalStart), original.toWire(s.originalEnd), s.kind, s.features ?? FeatureAll]),
  }
}

export async function createProjector(compositionPath) {
  const { composition } = loadComposition(resolve(compositionPath))
  const engine = new Engine(composition, await loadPacks(composition))
  const project = (fileName, content) => {
    const original = codecFor(content, "utf-8")
    const projection = engine.project(fileName, content)
    if (!projection) return undefined
    return {
      ...wireOutput(projection, original),
      diagnostics: projection.diagnostics.map(d => ({ start: original.toWire(d.start),
        length: original.toWire(d.start + d.length) - original.toWire(d.start),
        code: `${codesOf(composition.languages[d.pack]) ?? "EK"}${pad(d.code)}`, message: d.message })),
      supplemental: projection.supplemental.map(s => {
        const { text, extension, segments } = wireOutput(s, original)
        const virtual = codecFor(s.text, "utf-8")
        return { extension, text, segments, diagnosticDirectives: s.directives.map(d => ({
          originalStart: original.toWire(d.originalStart), originalLength: original.toWire(d.originalEnd) - original.toWire(d.originalStart),
          virtualStart: virtual.toWire(d.virtualStart), virtualEnd: virtual.toWire(d.virtualEnd), policy: 0 })) }
      }),
    }
  }
  return Object.assign(project, { composition })
}

/** The packs a golden exercises: those whose keywords the input uses, and the owners of its diagnostic codes. */
function packsTouched(composition, fileName, content, golden) {
  const touched = new Set()
  const tokens = scanTokens(content, fileName.endsWith("x"))
  // A token two languages claim (a bind shared along the monad lattice, `try`) says nothing about which pack is used.
  const claims = new Map()
  for (const { token, language } of composition.slots) claims.set(token, new Set([...claims.get(token) ?? [], language]))
  for (const name of composition.order) {
    const keywords = keywordsOf(composition, name).filter(k => claims.get(k.word)?.size === 1)
    if (keywords.length && findKeywords(tokens, keywords).size) touched.add(name)
  }
  for (const d of golden.diagnostics ?? []) {
    const owner = composition.diagnosticPrefixes[/^[A-Z]+/.exec(d.code)?.[0] ?? ""]
    if (owner) touched.add(owner)
  }
  return touched
}

const tokenAt = (text, i) => /^(?:[\w$]+|\s+|\S)/.exec(text.slice(i))?.[0]?.replace(/\s+/g, " ").slice(0, 24) ?? "<end>"

/** The first difference: `{ reason, detail }` (reason is a bucket for the summary), or undefined when equal. */
export function difference(golden, actual) {
  if (!actual) return { reason: "no file binding routes the input", detail: "" }
  for (const key of ["text", "extension", "segments", "diagnostics", "supplemental"]) {
    const want = JSON.stringify(golden[key] ?? []), got = JSON.stringify(actual[key] ?? [])
    if (want === got) continue
    let i = 0
    while (i < want.length && want[i] === got[i]) i++
    const detail = `${key} differs at ${i}:\n    go:   ${want.slice(Math.max(0, i - 60), i + 100)}\n    lang: ${got.slice(Math.max(0, i - 60), i + 100)}`
    let reason = key
    if (key === "text") {
      let j = 0
      while (j < golden.text.length && golden.text[j] === actual.text[j]) j++
      while (j > 0 && /[\w$]/.test(golden.text[j - 1])) j--
      reason = `text: go ${JSON.stringify(tokenAt(golden.text, j))}, lang ${JSON.stringify(tokenAt(actual.text, j))}`
    } else if (key === "diagnostics") {
      const count = list => list.reduce((m, d) => m.set(d.code, (m.get(d.code) ?? 0) + 1), new Map())
      const go = count(golden.diagnostics ?? []), lang = count(actual.diagnostics ?? [])
      const missing = [...go].filter(([c, n]) => (lang.get(c) ?? 0) < n).map(([c]) => c)
      const extra = [...lang].filter(([c, n]) => (go.get(c) ?? 0) < n).map(([c]) => c)
      reason = missing.length ? `diagnostics: missing ${missing.join(", ")}` : extra.length ? `diagnostics: extra ${extra.join(", ")}` : "diagnostics: same codes, other spans or messages"
    }
    return { reason, detail }
  }
  return undefined
}

/**
 * Runs the goldens. `pack` keeps only goldens that touch it (its keywords or diagnostic codes); `perPack` counts
 * every pack's goldens. Results: { total, matched, failed, accepted, reasons, packs }.
 */
export async function parity({ composition, goldens, root, filter, accepted = {}, show = 5, pack, perPack = false, codes = codeMap() }) {
  const project = await createProjector(composition)
  const results = { total: 0, matched: 0, failed: [], accepted: [], reasons: new Map(), packs: new Map() }
  if (pack && !project.composition.languages[pack]) throw new Error(`no language ${pack} in ${composition}`)
  for (const path of walk(goldens).sort()) {
    const rel = relative(goldens, path).slice(0, -".json".length)
    if (filter && !filter.test(rel)) continue
    const input = join(root, rel)
    if (!existsSync(input)) continue
    const raw = JSON.parse(readFileSync(path, "utf8"))
    if (raw.error) continue
    const golden = normalizeGolden(raw, codes)
    const content = readFileSync(input, "utf8")
    const touched = pack || perPack ? packsTouched(project.composition, input, content, golden) : undefined
    if (pack && !touched.has(pack)) continue
    results.total++
    const diff = difference(golden, project(input, content))
    if (!diff) results.matched++
    else if (accepted[rel]) results.accepted.push({ rel, why: diff.detail, reason: accepted[rel] })
    else {
      results.failed.push({ rel, why: diff.detail, reason: diff.reason })
      results.reasons.set(diff.reason, (results.reasons.get(diff.reason) ?? 0) + 1)
    }
    for (const name of touched ?? []) {
      const counts = results.packs.get(name) ?? { total: 0, matched: 0, alone: 0, aloneMatched: 0 }
      counts.total++
      if (!diff) counts.matched++
      if (touched.size === 1) { counts.alone++; if (!diff) counts.aloneMatched++ }
      results.packs.set(name, counts)
    }
  }
  for (const { rel, why } of results.failed.slice(0, show)) console.log(`DIFF ${rel}: ${why}`)
  return results
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const value = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined }
  const corpus = args.includes("--corpus")
  const pack = value("--pack") ?? (corpus ? undefined : "brand")
  const fixtures = join(here, "fixtures", pack ?? "")
  if (!corpus && !value("--goldens") && !existsSync(join(fixtures, "goldens"))) {
    console.error(`parity: no fixtures for pack ${pack} (test/fixtures/${pack}/goldens); run it on the corpus with --corpus --pack ${pack}`)
    process.exit(2)
  }
  const config = !corpus && existsSync(join(fixtures, "parity.json")) ? JSON.parse(readFileSync(join(fixtures, "parity.json"), "utf8")) : {}
  const options = {
    composition: value("--composition") ?? (config.composition ? resolve(fixtures, config.composition) : DEFAULT_COMPOSITION),
    goldens: value("--goldens") ?? (corpus ? join(repo, "artifacts/plugin-arch/goldens") : join(fixtures, "goldens")),
    root: value("--root") ?? (corpus ? repo : join(fixtures, "app/src")),
    filter: value("--filter") ? new RegExp(value("--filter")) : undefined,
    show: Number(value("--show") ?? 5),
    pack: corpus ? pack : undefined,
    perPack: corpus,
  }
  const acceptedPath = value("--accepted") ?? (corpus ? pack && join(packsDir, pack, "parity-accepted.json") : join(fixtures, "accepted.json"))
  options.accepted = acceptedPath && existsSync(acceptedPath) ? JSON.parse(readFileSync(acceptedPath, "utf8")) : {}
  const requireAll = args.includes("--require-all") || !corpus && !value("--goldens")
  const { total, matched, failed, accepted, reasons, packs } = await parity(options)
  for (const { rel, reason } of accepted) console.log(`accepted ${rel}: ${reason}`)
  if (packs.size) {
    console.log("\npack         goldens   match | only this pack: goldens   match")
    for (const [name, c] of [...packs].sort((a, b) => b[1].total - a[1].total)) {
      console.log(`${name.padEnd(10)} ${String(c.total).padStart(9)} ${String(c.matched).padStart(7)} | ${String(c.alone).padStart(24)} ${String(c.aloneMatched).padStart(7)}`)
    }
  }
  const top = [...reasons].sort((a, b) => b[1] - a[1]).slice(0, Number(value("--top") ?? 10))
  if (top.length) {
    console.log("\ntop mismatch reasons:")
    for (const [reason, n] of top) console.log(`${String(n).padStart(6)}  ${reason}`)
  }
  console.log(`\nparity${pack ? ` (${pack})` : ""}: ${matched}/${total} byte-identical, ${accepted.length} accepted differences, ${failed.length} unexplained`)
  if (requireAll && failed.length) process.exitCode = 1
}
