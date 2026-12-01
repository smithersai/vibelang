// Derives the JSON Schema (draft 2020-12) of the language definition format from the shape table that the
// validator reads (packages/lang/src/shape.json), so the schema and the validator cannot disagree.
//
//   node scripts/lang-kit/definition-schema.mjs           exit 1 when packages/lang/src/definition-schema.json is stale
//   node scripts/lang-kit/definition-schema.mjs --write   rewrite it
import { readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

const shapePath = fileURLToPath(new URL("../../packages/lang/src/shape.json", import.meta.url))
const schemaPath = fileURLToPath(new URL("../../packages/lang/src/definition-schema.json", import.meta.url))
const bare = (k) => k.replace(/\?$/, "")

export function deriveSchema(shape) {
  const to = (s) => {
    if (s.ref) return { $ref: `#/$defs/${s.ref}` }
    if (s === "literal") return { $ref: "#/$defs/literal" }
    if (typeof s === "string") return { type: s }
    if (s.one) return { enum: s.one }
    if (s.or) return { anyOf: s.or.map(to) }
    if (s.arr) return { type: "array", items: to(s.arr) }
    if (s.rec) return { type: "object", additionalProperties: to(s.rec) }
    const keys = Object.keys(s.obj)
    return { type: "object", properties: Object.fromEntries(keys.map((k) => [bare(k), to(s.obj[k])])), required: keys.filter((k) => !k.endsWith("?")), additionalProperties: false }
  }
  const $defs = { literal: { anyOf: [{ type: ["string", "number", "boolean"] }, { type: "array", items: { $ref: "#/$defs/literal" } }] } }
  for (const [k, s] of Object.entries(shape.defs)) $defs[k] = to(s)
  return { $schema: "https://json-schema.org/draft/2020-12/schema", title: "LanguageDefinition", ...to(shape.root), $defs }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const text = JSON.stringify(deriveSchema(JSON.parse(readFileSync(shapePath, "utf8"))), null, 1) + "\n"
  if (process.argv.includes("--write")) (writeFileSync(schemaPath, text), console.log("definition-schema: written"))
  else {
    const same = readFileSync(schemaPath, "utf8") === text
    console.log(same ? "definition-schema: up to date" : "definition-schema: stale; run with --write")
    process.exitCode = same ? 0 : 1
  }
}
