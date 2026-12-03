#!/usr/bin/env node
// Differential parity harness: projects inputs with lang-mapper and compares text, extension, segments
// (with kind and features), diagnostics and supplemental outputs against Go-mapper goldens in the
// artifacts/plugin-arch/goldens format (UTF-8 byte offsets). Every pack port reuses it:
//
//   node test/parity.mjs                                  brand fixtures, vibe-prelude composition, all must match
//   node test/parity.mjs --composition C --goldens DIR --root SRC [--filter RE] [--require-all] [--show N]
//   node test/parity.mjs --corpus [--filter RE]           artifacts/plugin-arch/goldens over the repo inputs
//
// A golden at DIR/<rel>.json pairs with the input SRC/<rel>. Exit status 1 when --require-all and any differs.
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { loadComposition } from "../src/composition.ts"
import { codecFor } from "../src/encoding.ts"
import { Engine, loadPacks } from "../src/pipeline.ts"
import { FeatureAll } from "../src/spanmap.ts"

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, "../../..")

function walk(dir, found = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) walk(path, found)
    else if (entry.name.endsWith(".json") && entry.name !== "index.json") found.push(path)
  }
  return found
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
  return (fileName, content) => {
    const original = codecFor(content, "utf-8")
    const projection = engine.project(fileName, content)
    if (!projection) return undefined
    return {
      ...wireOutput(projection, original),
      diagnostics: projection.diagnostics.map(d => ({ start: original.toWire(d.start),
        length: original.toWire(d.start + d.length) - original.toWire(d.start), code: d.code, message: d.message })),
      supplemental: projection.supplemental.map(s => {
        const { text, extension, segments } = wireOutput(s, original)
        const virtual = codecFor(s.text, "utf-8")
        return { extension, text, segments, diagnosticDirectives: s.directives.map(d => ({
          originalStart: original.toWire(d.originalStart), originalLength: original.toWire(d.originalEnd) - original.toWire(d.originalStart),
          virtualStart: virtual.toWire(d.virtualStart), virtualEnd: virtual.toWire(d.virtualEnd), policy: 0 })) }
      }),
    }
  }
}

/** The first difference between a golden and an actual projection, or undefined when they match. */
export function difference(golden, actual) {
  if (!actual) return "lang-mapper routed no file binding"
  for (const key of ["text", "extension", "segments", "diagnostics", "supplemental"]) {
    const want = JSON.stringify(golden[key] ?? []), got = JSON.stringify(actual[key] ?? [])
    if (want === got) continue
    let i = 0
    while (i < want.length && want[i] === got[i]) i++
    return `${key} differs at ${i}:\n    go:   ${want.slice(Math.max(0, i - 60), i + 100)}\n    lang: ${got.slice(Math.max(0, i - 60), i + 100)}`
  }
  return undefined
}

export async function parity({ composition, goldens, root, filter, accepted = {}, show = 5 }) {
  const project = await createProjector(composition)
  const results = { total: 0, matched: 0, failed: [], accepted: [] }
  for (const path of walk(goldens).sort()) {
    const rel = relative(goldens, path).slice(0, -".json".length)
    if (filter && !filter.test(rel)) continue
    const input = join(root, rel)
    if (!existsSync(input)) continue
    const golden = JSON.parse(readFileSync(path, "utf8"))
    if (golden.error) continue
    results.total++
    const why = difference(golden, project(input, readFileSync(input, "utf8")))
    if (!why) results.matched++
    else if (accepted[rel]) results.accepted.push({ rel, why, reason: accepted[rel] })
    else results.failed.push({ rel, why })
  }
  for (const { rel, why } of results.failed.slice(0, show)) console.log(`DIFF ${rel}: ${why}`)
  return results
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const value = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined }
  const corpus = args.includes("--corpus")
  const options = {
    composition: value("--composition") ?? join(here, "packs/vibe-prelude/vibe.lang"),
    goldens: value("--goldens") ?? (corpus ? join(repo, "artifacts/plugin-arch/goldens") : join(here, "fixtures/brand/goldens")),
    root: value("--root") ?? (corpus ? repo : join(here, "fixtures/brand/app/src")),
    filter: value("--filter") ? new RegExp(value("--filter")) : undefined,
    show: Number(value("--show") ?? 5),
  }
  const acceptedPath = value("--accepted") ?? (!corpus && !value("--goldens") ? join(here, "fixtures/brand/accepted.json") : undefined)
  options.accepted = acceptedPath ? JSON.parse(readFileSync(acceptedPath, "utf8")) : {}
  const requireAll = args.includes("--require-all") || !corpus && !value("--goldens")
  const { total, matched, failed, accepted } = await parity(options)
  for (const { rel, reason } of accepted) console.log(`accepted ${rel}: ${reason}`)
  console.log(`parity: ${matched}/${total} byte-identical, ${accepted.length} accepted differences, ${failed.length} unexplained`)
  if (requireAll && failed.length) process.exitCode = 1
}
