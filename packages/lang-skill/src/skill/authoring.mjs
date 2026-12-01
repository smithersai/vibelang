// The two authoring skills (feature 5) and the `SK` lints of `skill --lint`; the ids are the ones write-language-skill documents.
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { diag, extractFences, say } from "./fences.mjs"
import { skillStamp } from "./render.mjs"
import T from "./text.json" with { type: "json" }

export const AUTHORING = ["write-language-skill", "codebase-to-language"]
export const LINTS = T.lints
export const authoringSkills = () => Object.fromEntries(AUTHORING.map((n) => [n, fileURLToPath(new URL(`../../skills/${n}/SKILL.md`, import.meta.url))]))
export function authoringSkill(name) {
  if (!AUTHORING.includes(name)) throw new Error(`No authoring skill ${name}; there are ${AUTHORING.join(" and ")}.`)
  return readFileSync(authoringSkills()[name], "utf8")
}

/** SK lints of one page: SK02 needs `fresh` (the text generation produces now); `definitionLints` adds SK03 to SK05. */
export function lintPage(loaded, file, text, options) {
  const out = [], defn = loaded.language.definition, ex = options.examples ?? {}
  const lint = (line, code, key, v, category) => out.push({ ...diag(file, line, 1, code, `${say(key, v)}\n${LINTS[code]}`, category) })
  const front = /^---\n([\s\S]*?)\n---\n/.exec(text)?.[1], raw = front && /^description:\s*(.*)$/m.exec(front)?.[1], description = raw?.startsWith("\"") ? JSON.parse(raw) : raw
  if (!front || !/^name:\s*\S/m.test(front) || !description) lint(1, "SK01", "lint.SK01")
  else if (description.length > 1024) lint(2, "SK01", "lint.SK01.long", { n: description.length })
  const stamp = skillStamp(text)
  if (stamp && options.fresh !== undefined && text !== options.fresh) lint(1, "SK02", "lint.SK02", { why: loaded.language.hash.startsWith(stamp.hash) ? "" : say("lint.SK02.why") })
  if (options.definitionLints) {
    for (const [form, ref] of Object.entries(defn.skill?.examples ?? {})) if (`${ex[form]?.file}#${ex[form]?.name}` !== ref) lint(1, "SK03", "lint.SK03", { ref, form })
    for (const f of loaded.language.forms) if (!ex[f.id]) lint(1, "SK04", "lint.SK04", { form: f.id }, "warning")
    for (const d of defn.skill?.donts ?? []) if (!/^Do not\b/.test(d) || !/`[^`]+`/.test(d)) lint(1, "SK05", "lint.SK05", { dont: d })
  }
  for (const f of extractFences(text, file)) if (f.directives.fragment) lint(f.line, "SK06", "lint.SK06")
  return out
}
