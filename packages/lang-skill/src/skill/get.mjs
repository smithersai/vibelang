// `skills get` and `skills list` (features 5, 6); a language's skill must match its stamp (LK0403, exit 3).
import { existsSync, readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join, resolve } from "node:path"
import { satisfies } from "vibelang-lang"
import { installedLanguages } from "vibelang-lang-cli"
import { countTokens } from "vibelang-lang-cli/tokens"
import { AUTHORING, authoringSkills } from "./authoring.mjs"
import { say } from "./fences.mjs"
import { skillStamp, textDigest } from "./render.mjs"

export { satisfies }
const readJson = (p) => JSON.parse(readFileSync(p, "utf8"))

/** The `vibelang` package `dir` resolves (never the kit's own). */
export function compilerPackage(dir) {
  try {
    const pkg = createRequire(join(dir, "package.json")).resolve("vibelang/package.json")
    return { root: dirname(pkg), version: readJson(pkg).version }
  } catch {}
}

/** Every skill `skills get` can print, with its kind; a language named like an authoring skill is shadowed. */
export function skillList(cwd) {
  const paths = authoringSkills(), list = AUTHORING.map((name) => ({ name, kind: "authoring", path: paths[name] })), compiler = compilerPackage(cwd)
  if (compiler) list.push({ name: "vibelang", kind: "compiler", version: compiler.version, path: join(compiler.root, "skills", "vibelang", "SKILL.md") })
  for (const l of installedLanguages(cwd)) {
    const skill = readJson(join(l.root, "package.json")).vibelang?.skill, twin = list.find((s) => s.name === l.name)
    list.push({ name: l.name, kind: "language", version: l.version, root: l.root, ...(skill && { path: join(l.root, skill) }), ...(twin && { shadowedBy: twin.kind }) })
  }
  return list
}

/** `{ text, json[, warning] }`, or `{ code, error }`: 2 unknown or missing, 3 (LK0403) a stamp, text or compiler mismatch. */
export function getSkill(cwd, name, options = {}) {
  const all = skillList(cwd).filter((s) => !s.shadowedBy), entry = all.find((s) => s.name === name)
  if (!entry) return { code: 2, error: say(name === "vibelang" ? "noCompiler" : "noSkill", { name, cwd, names: all.map((s) => s.name).join(", ") }) }
  if (!entry.path || !existsSync(entry.path)) return { code: 2, error: say("noFile", { name, hint: entry.kind === "language" ? say("noFileHint") : "" }) }
  const { path } = entry, text = readFileSync(path, "utf8")
  if (entry.kind === "authoring") return { text, json: { name, kind: "authoring", path, text, tokens: countTokens(text) } }
  if (entry.kind === "compiler") return { text, json: { language: "vibelang", version: entry.version, path, text } }
  const field = readJson(join(entry.root, "package.json")).vibelang, stamp = skillStamp(text), compiler = compilerPackage(cwd) ?? compilerPackage(entry.root)
  const json = resolve(entry.root, field.language ?? "generated/language.json"), installed = existsSync(json) ? readJson(json) : {}
  const hash = installed.hash ?? field.hash, range = installed.definition?.compiler ?? field.compiler, problems = []
  if (!stamp) problems.push(say("noStamp"))
  else {
    if (!hash?.startsWith(stamp.hash)) problems.push(say("staleHash", { stamp: stamp.hash, hash: hash?.slice(0, 12) ?? "unknown" }))
    if (stamp.text !== textDigest(text)) problems.push(say("edited"))
  }
  if (range && !satisfies(compiler?.version ?? "none", range)) problems.push(say(compiler ? "outOfRange" : "noVibelang", { version: compiler?.version, range }))
  const result = { text, json: { language: name, version: entry.version, hash: stamp?.hash ?? "", vibelang: stamp?.vibelang ?? "", path, text } }
  if (!problems.length) return result
  const message = say("mismatch", { path, name, problems: problems.join("; ") })
  return options.allowMismatch ? { ...result, warning: message.replace(" error ", " warning ") } : { code: 3, error: message + say("mismatchHint") }
}
