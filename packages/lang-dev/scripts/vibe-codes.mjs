// The EK and TS code table `vibe-lang explain` reads (design 8.4), from the imported lint rules, Appendix B of the
// design and TypeScript's message table. `--write` regenerates it; `--check` exits 1 when it is stale.
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..")
const OUT = "packages/lang-dev/codes/vibe-codes.json"
const INPUTS = { lint: "docs/design/inventory/lint-codes.json", appendix: "docs/design/src/900-appendices.md", ts: "typescript/tsc/internal/diagnostics/diagnosticMessages.json" }
const read = (p) => readFileSync(join(ROOT, p), "utf8")
const clean = (t) => t.replace(/\s*Replay \[example:[^\]]*\]\([^)]*\)\.?/g, "").replace(/\[([^\]]+)\]\(([^)]*)\)/g, "$1").replace(/\\\|/g, "|").replace(/\s+/g, " ").trim()
// The title is the rule's first sentence, after a leading severity clause ("interim warning ...; error otherwise: ").
const title = (t) => {
  const lead = /^([^:]{0,90}\b(?:error|warning)\b[^:]*): /.exec(t), rest = lead ? t.slice(lead[0].length) : t
  const first = /^(.*?[.;])(\s|$)/.exec(rest)?.[1] ?? rest
  return (first.length > 120 ? `${first.slice(0, 117).replace(/\s+\S*$/, "")}...` : first.replace(/[.;]$/, "")).replace(/^./, (c) => c.toUpperCase())
}
const chapter = (cell) => cell.replace(/\[([^\]]+)\]\(([^)#]*)(#[^)]*)?\)/g, (_, name, file, hash) => /^\d{3}-/.test(file) ? `${name} (docs/design/src/${file}${hash ?? ""})` : name)

export function generate() {
  const codes = {}, lint = JSON.parse(read(INPUTS.lint))
  for (const r of lint.rules) {
    codes[r.code] = { title: `Imported Effect lint rule ${r.rule}`, explain: `The lint rule effecttsgo/${r.rule}, imported from ${lint.upstream.tag} (VIP-38). Default severity: ${r.defaultSeverity}. Its source is ${r.source}.` }
  }
  const md = read(INPUTS.appendix), b = md.slice(md.indexOf("## Appendix B."), md.indexOf("## Appendix C."))
  let header = []
  for (const line of b.split("\n")) {
    const cells = line.split(/(?<!\\)\|/).slice(1, -1).map((c) => c.trim())
    if (/^\| (Emitted code|Code) \|/.test(line)) header = cells
    const m = /^(interim )?`(EK\d+)`$/.exec(cells[0] ?? "")
    if (!m || codes[m[2]]) continue
    const cell = (name) => cells[header.indexOf(name)] ?? ""
    const rule = clean(cell("Rule")), vip = cell("VIP") || cell("Retirement VIP")
    const more = [vip && `VIP: ${vip}.`, cell("Chapter") && `Chapter: ${clean(chapter(cell("Chapter")))}.`, cell("Replacement") && `Replacement: ${clean(cell("Replacement"))}`, cell("Default severity") && `Default severity: ${clean(cell("Default severity"))}.`]
    codes[m[2]] = { title: `${m[1] ? "Interim: " : ""}${title(rule)}`, explain: [rule, more.filter(Boolean).join(" ")].filter(Boolean).join("\n\n") }
  }
  for (const m of b.matchAll(/The old `(EK\d+)` is retired[^:]*: (.*?)(?= The old `EK|\n|$)/g)) {
    codes[m[1]] ??= { title: "Retired code; it will never be reassigned", explain: clean(m[2]) }
  }
  for (const [message, d] of Object.entries(JSON.parse(read(INPUTS.ts)))) {
    const category = d.category.toLowerCase()
    codes[`TS${d.code}`] ??= { title: message, category, explain: `TypeScript ${category}. TypeScript publishes only this message template, no longer text.` }
  }
  const order = (c) => [c.startsWith("TS") ? 1 : 0, Number(c.slice(2))]
  const keys = Object.keys(codes).sort((x, y) => order(x)[0] - order(y)[0] || order(x)[1] - order(y)[1] || x.localeCompare(y))
  const inputs = Object.values(INPUTS).map((file) => ({ file, sha256: createHash("sha256").update(read(file)).digest("hex") }))
  const head = { generatedBy: "node packages/lang-dev/scripts/vibe-codes.mjs --write", inputs, counts: { EK: keys.filter((k) => k.startsWith("EK")).length, TS: keys.filter((k) => k.startsWith("TS")).length } }
  return `{\n${Object.entries(head).map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)},`).join("\n")}\n  "codes": {\n${keys.map((k) => `    ${JSON.stringify(k)}: ${JSON.stringify(codes[k])}`).join(",\n")}\n  }\n}\n`
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const mode = process.argv.slice(2).join(" "), path = join(ROOT, OUT), say = (t, code = 0) => ((code ? process.stderr : process.stdout).write(`vibe-codes: ${t}\n`), (process.exitCode = code))
  const missing = Object.values(INPUTS).filter((f) => !existsSync(join(ROOT, f)))
  if (mode !== "--write" && mode !== "--check") say("usage: node packages/lang-dev/scripts/vibe-codes.mjs --write | --check", 2)
  else if (missing.length) say(`missing input ${missing.join(", ")}`, 2)
  else {
    const text = generate(), { EK, TS } = JSON.parse(text).counts, counts = `${EK} EK codes, ${TS} TS codes`
    if (mode === "--write") mkdirSync(dirname(path), { recursive: true }), writeFileSync(path, text), say(`wrote ${OUT} (${counts})`)
    else if (existsSync(path) && readFileSync(path, "utf8") === text) say(`${OUT} is up to date (${counts})`)
    else say(`${OUT} is stale; run node packages/lang-dev/scripts/vibe-codes.mjs --write`, 1)
  }
}
