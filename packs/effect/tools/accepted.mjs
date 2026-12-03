#!/usr/bin/env node
// Writes packs/effect/parity-accepted.json: each corpus golden the effect pack touches that differs and whose
// source also uses another pack's syntax, attributed "needs <pack>" (keywords as parity.mjs reads them, plus the
// syntax pack's `|>` and the match pack's `match (…)` and `x is P`). Prints what stays unexplained.
// Run from packages/lang-mapper: node ../../packs/effect/tools/accepted.mjs [--write] [--list]
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join, relative, resolve } from "node:path"
import { codeMap, createProjector, difference, normalizeGolden } from "../../../packages/lang-mapper/test/parity.mjs"
import { DEFAULT_COMPOSITION, keywordsOf } from "../../../packages/lang-dag/src/index.ts"
import { findKeywords, scanTokens } from "../../../packages/lang-lower/src/index.ts"

const repo = resolve(import.meta.dirname, "../../..")
const goldens = join(repo, "artifacts/plugin-arch/goldens")
const project = await createProjector(DEFAULT_COMPOSITION)
const c = project.composition, codes = codeMap()
const walk = (d, out = []) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) walk(p, out); else if (e.name.endsWith(".json") && e.name !== "index.json") out.push(p) } return out }
const claims = new Map()
for (const { token, language } of c.slots) claims.set(token, new Set([...claims.get(token) ?? [], language]))

/** The packs other than effect whose syntax the source uses. */
function others(input, content, golden) {
  const touched = new Set()
  const tokens = scanTokens(content, input.endsWith("x"))
  for (const name of c.order) {
    const k = keywordsOf(c, name).filter(k => claims.get(k.word)?.size === 1)
    if (k.length && findKeywords(tokens, k).size) touched.add(name)
  }
  for (const d of golden.diagnostics ?? []) { const o = c.diagnosticPrefixes[/^[A-Z]+/.exec(d.code)?.[0] ?? ""]; if (o) touched.add(o) }
  tokens.forEach((t, i) => {
    if (t.text === "|>" || t.text === "|" && tokens[i + 1]?.text === ">" && tokens[i + 1].start === t.end) touched.add("syntax")
    // The topic % stands where an operand does: after a punctuator other than a closing one, or after return.
    const before = tokens[i - 1]?.text
    if (t.text === "%" && before !== undefined && (/^[^\w$)\]}"'`]+$/.test(before) || before === "return")) touched.add("syntax")
    if (t.text === "match" && tokens[i + 1]?.text === "(") touched.add("match")
    if (t.text === "catch" && tokens[i + 1]?.text === "{" && tokens[i + 2]?.text === "when") touched.add("match")
    if (t.text === "is" && tokens[i - 2]?.text !== ":" && !tokens[i].lineBreak) touched.add("match")
    if (t.text === "module" && tokens[i + 1] && !tokens[i + 1].lineBreak && /^[A-Za-z_"']/.test(tokens[i + 1].text)) touched.add("syntax")
    if (t.text === "from" && tokens[i + 1] && /^[A-Za-z_]/.test(tokens[i + 1].text) && tokens[i - 1]?.text === "}") touched.add("syntax")
  })
  if (input.endsWith(".vibex")) touched.add("jsx")
  touched.delete("effect")
  return touched
}

const KNOWN = {
  "typescript/vibelang/cases/do-declaration-initializer-order/main.vibe": "splice lowering (spec 5B): type-check + runtime equivalent",
  "typescript/vibelang/cases/do-loop-head-function-positions.fail/main.vibe": "splice lowering (spec 5B): type-check + runtime equivalent",
  "typescript/vibelang/cases/do-loop-head-jump-owner.fail/main.vibe": "splice lowering (spec 5B): type-check + runtime equivalent",
  "typescript/vibelang/cases/producer-do-yield-edges/main.vibe": "splice lowering (spec 5B): type-check + runtime equivalent",
  "typescript/vibelang/cases/try-nested-value.fail/main.vibe": "splice lowering (spec 5B): type-check + runtime equivalent",
  "typescript/vibelang/cases/try-nested-runs-each/main.vibe": "go mapper bug: vipKeywords reparse leaves outer try unblanked in try try (TS parse errors); effect pack lowers cleanly",
  "typescript/vibelang/cases/try-twice.fail/main.vibe": "go mapper bug: vipKeywords reparse leaves outer try unblanked in try try (TS parse errors); effect pack lowers cleanly",
  "typescript/vibelang/cases/try-twice/main.vibe": "go mapper bug: vipKeywords reparse leaves outer try unblanked in try try (TS parse errors); effect pack lowers cleanly",
  "typescript/vibelang/cases/try-nested/main.vibe": "go mapper bug: vipKeywords reparse leaves outer try unblanked in try try (TS parse errors); effect pack lowers cleanly",
  "typescript/vibelang/cases/effect-lint-built-in-mixed-inputs/main.vibe": "go mapper bug: vipKeywords omits semicolon guard before ()=> on new line (TS1005); effect pack lowers effect block cleanly",
  "typescript/vibelang/cases/do-parameter-default-await.fail/main.vibe": "go mapper reprints do in parameter default with undeclared $await; effect pack keeps await verbatim and reports EK9001",
  "typescript/tsc/internal/vibelangmapper/testdata/fuzz/FuzzProjectionSpans/2f500c00827ed4c6": "go fuzz corpus file without .vibe extension: no file binding routes it",
  "typescript/tsc/internal/vibelangmapper/testdata/fuzz/FuzzProjectionSpans/406733e8d4be860f": "go fuzz corpus file without .vibe extension: no file binding routes it",
}

const accepted = {}, unexplained = []
let total = 0, matched = 0
for (const path of walk(goldens).sort()) {
  const rel = relative(goldens, path).slice(0, -5)
  const input = join(repo, rel)
  if (!existsSync(input)) continue
  const raw = JSON.parse(readFileSync(path, "utf8"))
  if (raw.error) continue
  const golden = normalizeGolden(raw, codes)
  const content = readFileSync(input, "utf8")
  const tokens = scanTokens(content, input.endsWith("x"))
  const own = keywordsOf(c, "effect").filter(k => claims.get(k.word)?.size === 1)
  const effectTouched = findKeywords(tokens, own).size || (golden.diagnostics ?? []).some(d => d.code.startsWith("EK"))
  if (!effectTouched) continue
  total++
  const diff = difference(golden, project(input, content))
  if (!diff) { matched++; continue }
  const packs = [...others(input, content, golden)].sort()
  if (packs.length) accepted[rel] = `needs ${packs.join(", ")}: ${diff.reason}`
  else if (KNOWN[rel]) accepted[rel] = KNOWN[rel]
  else unexplained.push({ rel, reason: diff.reason })
}
if (process.argv.includes("--write")) writeFileSync(join(repo, "packs/effect/parity-accepted.json"), JSON.stringify(accepted, null, 2) + "\n")
const reasons = new Map()
for (const u of unexplained) reasons.set(u.reason, [...reasons.get(u.reason) ?? [], u.rel])
const list = process.argv.includes("--list")
for (const [r, rels] of [...reasons].sort((a, b) => b[1].length - a[1].length)) {
  console.log(String(rels.length).padStart(4), r, rels[0])
  if (list) for (const rel of rels.slice(1)) console.log("        ", rel)
}
console.log(`effect: ${matched}/${total} match, ${Object.keys(accepted).length} accepted (needs another pack), ${unexplained.length} unexplained`)
