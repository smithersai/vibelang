// `skills get` and `skills list` (features 5 and 6); an installed language's skill must match its stamp (LK0403, exit 3).
import { existsSync, readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join, resolve } from "node:path"
import { installedLanguages } from "vibelang-lang-cli"
import { countTokens } from "vibelang-lang-cli/tokens"
import { AUTHORING, authoringSkills } from "./authoring.mjs"
import { say } from "./fences.mjs"
import { skillStamp } from "./render.mjs"

const readJson = (p) => JSON.parse(readFileSync(p, "utf8"))

/** The `vibelang` package the working directory resolves, else the one the kit runs with. */
export function compilerPackage(cwd) {
  for (const base of [join(cwd, "package.json"), import.meta.url]) {
    try {
      const pkg = createRequire(base).resolve("vibelang/package.json")
      return { root: dirname(pkg), version: readJson(pkg).version }
    } catch {}
  }
}

const parse = (v) => /^v?(\d+)\.(\d+)\.(\d+)(?:-([\w.-]+))?$/.exec(v.trim())?.slice(1).map((x, i) => (i < 3 ? Number(x) : x))
const cmp = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2] || (a[3] === b[3] ? 0 : a[3] === undefined ? 1 : b[3] === undefined || a[3] < b[3] ? -1 : 1)

/** npm-style ranges: exact, =, ^, ~, comparisons, x wildcards, `*`, spaces (and) and `||` (or). */
export function satisfies(version, range) {
  const v = parse(version)
  return !!v && range.split("||").some((alt) => alt.trim().split(/\s+/).every((c) => {
    const m = /^(\^|~|>=|<=|>|<|=)?v?(\d+|x|\*)?(?:\.(\d+|x|\*))?(?:\.(\d+|x|\*))?(?:-([\w.-]+))?$/.exec(c)
    if (!m) return false
    const op = m[1] ?? "", nums = m.slice(2, 5), w = nums.findIndex((n) => n === undefined || n === "x" || n === "*"), b = [...nums.map((n) => +n || 0), m[5]]
    if (w >= 0 && !op) return v.slice(0, w).every((n, i) => n === b[i])
    if (op === "^" || op === "~") {
      let i = op === "~" ? (w === 1 ? 0 : 1) : b[0] ? 0 : b[1] ? 1 : 2
      if (op === "^" && w >= 0) i = Math.max(0, Math.min(i, w - 1))
      return cmp(v, b) >= 0 && v.slice(0, i + 1).every((n, k) => n === b[k])
    }
    const d = cmp(v, b)
    return { "": !d, "=": !d, ">": d > 0, ">=": d >= 0, "<": d < 0, "<=": d <= 0 }[op]
  }))
}

/** Every skill `skills get` can print, with its kind; a language named like an authoring skill is shadowed. */
export function skillList(cwd) {
  const paths = authoringSkills(), list = AUTHORING.map((name) => ({ name, kind: "authoring", path: paths[name] })), compiler = compilerPackage(cwd)
  if (compiler) list.push({ name: "vibelang", kind: "compiler", version: compiler.version, path: join(compiler.root, "skills", "vibelang", "SKILL.md") })
  for (const l of installedLanguages(cwd)) {
    const skill = readJson(join(l.root, "package.json")).vibelang?.skill, twin = list.find((s) => s.name === l.name)
    list.push({ name: l.name, kind: "language", version: l.version, root: l.root, ...(skill ? { path: join(l.root, skill) } : {}), ...(twin ? { shadowedBy: twin.kind } : {}) })
  }
  return list
}

/** `{ text, json[, warning] }`, or `{ code, error }`: 2 for an unknown or missing skill, 3 (LK0403) for a stamp or compiler mismatch. */
export function getSkill(cwd, name, options = {}) {
  const all = skillList(cwd).filter((s) => !s.shadowedBy), entry = all.find((s) => s.name === name)
  if (!entry) return { code: 2, error: say("noSkill", { name, names: all.map((s) => s.name).join(", ") }) }
  if (!entry.path || !existsSync(entry.path)) return { code: 2, error: say("noFile", { name, hint: entry.kind === "language" ? say("noFileHint") : "" }) }
  const text = readFileSync(entry.path, "utf8"), path = entry.path
  if (entry.kind === "authoring") return { text, json: { name, kind: "authoring", path, text, tokens: countTokens(text) } }
  if (entry.kind === "compiler") return { text, json: { language: "vibelang", version: entry.version, path, text } }
  const field = readJson(join(entry.root, "package.json")).vibelang, stamp = skillStamp(text), compiler = compilerPackage(cwd)
  const json = resolve(entry.root, field.language ?? "generated/language.json"), installed = existsSync(json) ? readJson(json) : {}
  const hash = installed.hash ?? field.hash, range = installed.definition?.compiler ?? field.compiler, problems = []
  if (!stamp) problems.push(say("noStamp"))
  else if (!hash?.startsWith(stamp.hash)) problems.push(say("staleHash", { stamp: stamp.hash, hash: hash ? hash.slice(0, 12) : "unknown" }))
  if (range && compiler && !satisfies(compiler.version, range)) problems.push(say("outOfRange", { version: compiler.version, range }))
  const result = { text, json: { language: name, version: entry.version, hash: stamp?.hash ?? "", vibelang: stamp?.vibelang ?? "", path, text } }
  if (!problems.length) return result
  const message = say("mismatch", { path, name, problems: problems.join("; ") })
  return options.allowMismatch ? { ...result, warning: message.replace(" error ", " warning ") } : { code: 3, error: message + say("mismatchHint") }
}
