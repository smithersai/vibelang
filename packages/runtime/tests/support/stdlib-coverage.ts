// Maps each runtime export of the stdlib modules (VIP-58, 61, 67-73) to the named tests whose body names it.
// Usage, from packages/runtime after a build: bun tests/support/stdlib-coverage.ts "$PWD"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
const root = process.argv[2]!
const modules: Record<string, string> = {
  Capability: "58", Trigger: "61", WorkQueue: "61", Sandbox: "67", Secrets: "68", Eval: "69", Scorer: "69",
  Fuzz: "70", FuzzSimulation: "70", Test: "71", Otlp: "72", Logger: "72", Patterns: "73"
}
const testsDir = join(root, "tests")
const files = readdirSync(testsDir, { recursive: true }).map(String).filter((f) => /\.test\.(ts|mjs)$/.test(f))
type Block = { file: string; name: string; body: string }
const blocks: Array<Block> = []
for (const file of files) {
  const text = readFileSync(join(testsDir, file), "utf8")
  const re = /^\s*(?:test|it(?:\.effect)?(?:\.fuzz)?)\(\s*(["'`])((?:\\.|(?!\1).)*)\1/gm
  const starts = [...text.matchAll(re)].map((m) => ({ index: m.index!, name: m[2]! }))
  const header = starts.length > 0 ? text.slice(0, starts[0]!.index) : text
  starts.forEach((s, i) => blocks.push({ file, name: s.name, body: header + text.slice(s.index, starts[i + 1]?.index ?? text.length) }))
}
const out: Array<string> = []
const uncovered: Array<string> = []
for (const [mod, vip] of Object.entries(modules)) {
  const m = await import(join(root, "dist", "experimental", `${mod}.js`))
  for (const name of Object.keys(m).sort()) {
    let tag: unknown
    try { tag = new (m[name] as new (a: object) => { _tag?: unknown })({})._tag } catch { tag = undefined }
    const alternatives = [`\\b${mod}\\.${name}\\b`]
    if (typeof tag === "string") alternatives.push(`["'\`]${tag}["'\`]`)
    if (mod === "Patterns") alternatives.push(`patterns/${name}["']`)
    const qualified = new RegExp(alternatives.join("|"))
    // A test that names the export only inside its own body, not only in shared helpers above the first test.
    const hits = blocks.filter((b) => qualified.test(b.body.slice(b.body.indexOf(b.name))))
    const viaHelper = hits.length === 0 ? blocks.filter((b) => qualified.test(b.body)) : []
    const used = hits.length > 0 ? hits : viaHelper
    const cell = used.slice(0, 2).map((b) => `\`${b.file}\`: ${b.name.slice(0, 90).replace(/\|/g, "\\|")}`).join("<br>")
    if (used.length === 0) uncovered.push(`VIP-${vip} ${mod}.${name}`)
    out.push(`| ${vip} | \`${mod}.${name}\` | ${used.length === 0 ? "**none**" : `${used.length}${viaHelper.length ? " (via file helper)" : ""}`} | ${cell} |`)
  }
}
console.log(out.join("\n"))
console.error("UNCOVERED:\n" + uncovered.join("\n"))
