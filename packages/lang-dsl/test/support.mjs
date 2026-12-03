import { readFileSync } from "node:fs"
import { parseLang } from "../src/index.mjs"

export const repo = new URL("../../../", import.meta.url)

export const read = (rel) => readFileSync(new URL(rel, repo), "utf8")
export const parseFile = (rel) => parseLang(read(rel), { file: rel })

/** "file:line:column CODE" for each diagnostic. */
export const where = (ds) => ds.map((d) => `${d.file ?? ""}:${d.line}:${d.column} ${d.code}`)
