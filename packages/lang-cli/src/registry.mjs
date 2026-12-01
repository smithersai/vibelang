// `vibe-lang registry --check`: the package.json `vibelang` field and the files it names (LK0508).
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { validateRegistryField } from "vibelang-lang"
import { say } from "./project.mjs"

export function checkRegistry(loaded) {
  const out = []
  const add = (key, v) => out.push({ file: "package.json", line: 1, column: 1, category: "error", code: "LK0508", text: say(`registry.${key}`, v), origin: "kit" })
  const path = join(loaded.root, "package.json")
  if (!existsSync(path)) return (add("noPackage"), out)
  const value = JSON.parse(readFileSync(path, "utf8")).vibelang
  if (value === undefined) return (add("noField"), out)
  const { field, errors } = validateRegistryField(value)
  for (const e of errors) add("invalid", { error: e })
  if (!field) return out
  if (field.name !== loaded.language.name) add("name", { name: field.name, language: loaded.language.name })
  if (field.hash !== loaded.language.hash) add("hash")
  const paths = [field.definition, field.language, field.skill, field.explainer, field.playground, ...Object.values(field.grammar ?? {})]
  for (const p of paths) if (typeof p === "string" && !p.startsWith("https:") && !existsSync(join(loaded.root, p))) add("missing", { path: p })
  return out
}
