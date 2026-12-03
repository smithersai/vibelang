import { readFileSync } from "node:fs"
import { parseLang } from "vibelang-lang-dsl"

export const repo = new URL("../../../", import.meta.url)
export const PACKS = ["effect", "service", "schema", "data", "match", "brand", "durable", "proofs", "agent", "jsx", "syntax", "vibelang"]
export const read = (rel) => readFileSync(new URL(rel, repo), "utf8")
export const parseFile = (rel) => parseLang(read(rel), { file: rel })
export const packPath = (p) => `packs/${p}/${p}.lang`
/** "file:line:column CODE" for each diagnostic. */
export const where = (ds) => ds.map((d) => `${d.file ?? ""}:${d.line}:${d.column} ${d.code}`)
