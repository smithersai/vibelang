// Gate item 4 (design 5.6): kodylang's object form, ported through emit { call } with a collect-object link field,
// compared per declaration with the golden captured once from kodylang's own lowerer (fixtures/kody/golden.vibe).
import { readFileSync } from "node:fs"
import { compileDefinition } from "vibelang-lang"
import { lowerAsync } from "../../src/index.mjs"

const dir = new URL("kody/", import.meta.url)
// An object literal of the lowered text (unquoted keys, double-quoted strings) as a value.
const value = (text) => JSON.parse(text.replace(/([{,]\s*)([A-Za-z_$][\w$]*)\s*:/g, "$1\"$2\":"))
const squash = (text) => text.replace(/\s+/g, "")

export async function runKodyGate() {
  const L = compileDefinition((await import(new URL("language.mjs", dir).href)).default)
  const source = readFileSync(new URL("ontology.kody", dir), "utf8"), golden = readFileSync(new URL("golden.vibe", dir), "utf8")
  const lowered = await lowerAsync(L, source, { services: { loaders: {} } })
  const kit = lowered.code.slice(lowered.preludeLength).split("\n"), ref = golden.split("\n")
  const declarations = []
  for (const d of lowered.declarations) {
    const k = /^export const (\w+) = __kodyslice\.objectType\((.*)\)$/.exec(kit[d.line - 1]), r = /^export const (\w+): ObjectType = (.*)$/.exec(ref[d.line - 1])
    if (!k || !r) { declarations.push({ name: d.name, line: d.line, textEqual: false, valueEqual: false, kit: kit[d.line - 1], kodylang: ref[d.line - 1] ?? null }); continue }
    const kv = value(k[2]), rv = value(r[2])
    // kodylang writes the default foreign key (`<link>_id`) into the output; the kit leaves an unwritten `via`
    // out (a flat template has no fallback), and the runtime supplies the default. Compared both ways.
    for (const [name, link] of Object.entries(kv.links)) link.via ??= `${name}_id`
    declarations.push({ name: d.name, line: d.line, textEqual: squash(k[2]) === squash(r[2]), valueEqual: JSON.stringify(kv) === JSON.stringify(rv), ...(squash(k[2]) !== squash(r[2]) && { kit: k[2], kodylang: r[2] }) })
  }
  const lines = kit.length === ref.length - (ref.at(-2)?.startsWith("import type") ? 1 : 0)
  return {
    diagnostics: lowered.diagnostics, declarations, linesPreserved: lines,
    textEqual: declarations.filter((d) => d.textEqual).length, valueEqual: declarations.filter((d) => d.valueEqual).length, total: declarations.length,
    golden: JSON.parse(readFileSync(new URL("reference.json", dir), "utf8")),
  }
}
