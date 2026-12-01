// vibelang-lang-ontology/ext (design 9.6, 10.4): the `conformance` generator and the LK0203 / LK0507 checks.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join, relative, resolve, sep } from "node:path"
import { pathToFileURL } from "node:url"
import { generatedNotice } from "vibelang-lang-cli"
import { conformanceChecks, ontologyModule } from "./conformance.mjs"
import { codeOf } from "./declared.mjs"
import { say } from "./ontology.mjs"

const slash = (p) => p.split(sep).join("/")
const rel = (from, to) => { const r = slash(relative(from, to)); return r.startsWith(".") ? r : `./${r}` }

/** The runtime as a module imported from `dir`: the in-repo entry when the language package is its own runtime. */
function runtimeFrom(loaded, dir) {
  const rt = loaded.language.definition.runtime
  return rt.dev && loaded.manifest?.name === rt.module ? rel(dir, resolve(loaded.root, rt.dev)) : rt.module
}

// Type names an in-repo runtime's sources export. An npm runtime gives []: the generator (sources only) then writes no
// enum check, and `check` compiles them all and keeps those whose type the runtime exports (design 9.6).
function runtimeExports(loaded) {
  const dev = loaded.language.definition.runtime.dev
  if (!dev || loaded.manifest?.name !== loaded.language.definition.runtime.module) return []
  const names = new Set(), walk = (dir) => {
    for (const e of existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : []) {
      if (e.isDirectory() && !e.name.startsWith(".") && e.name !== "node_modules") walk(join(dir, e.name))
      else if (/\.(vibe|ts|mts)$/.test(e.name)) for (const m of codeOf(readFileSync(join(dir, e.name), "utf8")).code.matchAll(/^\s*export\s+(?:declare\s+)?(?:type|interface|schema|enum|class|data)\s+(?:error\s+)?([A-Za-z_$][\w$]*)/gm)) names.add(m[1])
    }
  }
  walk(dirname(resolve(loaded.root, dev)))
  return [...names]
}

/** Imports a module the language project provides (vibelang, vibelang-runtime), else this package's own copy. */
async function importFrom(loaded, specifier) {
  for (const base of [join(loaded.root, "package.json"), import.meta.url]) {
    try {
      return await import(pathToFileURL(createRequire(base).resolve(specifier)).href)
    } catch {}
  }
  return undefined
}

// Position in the definition of the key path `keys` (bare or quoted, each after the last), then of the string `value`.
function locate(loaded, keys, value) {
  const text = existsSync(loaded.definitionPath) ? readFileSync(loaded.definitionPath, "utf8") : "", { code, strings } = codeOf(text)
  const keyed = [...[...code.matchAll(/(?<![\w$.])([\w$]+)\s*:/g)].map((m) => ({ start: m.index, value: m[1] })), ...strings.filter((s) => /^\s*:/.test(code.slice(s.end, s.end + 99)))]
  let at = 0
  for (const [i, k] of [...keys, value].entries()) {
    const hit = Math.min(...(i < keys.length ? keyed : strings).filter((s) => s.start >= at && s.value === k).map((s) => s.start))
    if (hit === Infinity) break
    at = hit
  }
  const before = text.slice(0, at).split("\n")
  return { line: before.length, column: before[before.length - 1].length + 1 }
}

const generator = {
  id: "conformance",
  summary: say("summary"),
  async generate({ loaded }) {
    const notice = `// ${generatedNotice(loaded)}\n`, files = []
    const c = conformanceChecks(loaded.language, { runtime: runtimeFrom(loaded, join(loaded.root, "generated")), exports: runtimeExports(loaded) })
    if (c) files.push({ path: "generated/conformance.vibe", content: notice + c.text })
    const o = ontologyModule(loaded.language)
    if (o) files.push({ path: "generated/ontology.vibe", content: notice + o })
    return files
  },
}

export async function capabilityDiagnostics(loaded) {
  const patterns = loaded.language.actions.flatMap((a) => [...(a.capabilities ?? []), ...(a.effects?.reads ?? []), ...(a.effects?.writes ?? [])].map((p) => [a.name, p]))
  if (!patterns.length) return []
  const Capability = await importFrom(loaded, "vibelang-runtime/experimental/Capability")
  if (!Capability?.parsePattern) return []
  const file = slash(relative(loaded.root, loaded.definitionPath))
  return patterns.filter(([, p]) => typeof p !== "string" || Capability.parsePattern(p)._tag !== "Some").map(([action, p]) => ({
    file, ...locate(loaded, ["actions", action], p), category: "error", code: "LK0203", origin: "kit",
    text: say("LK0203", { action, pattern: JSON.stringify(p), actions: Capability.actions?.join(", ") }),
  }))
}

export async function conformanceDiagnostics(loaded) {
  const dir = join(loaded.root, ".vibelang", "conformance")
  const c = conformanceChecks(loaded.language, { runtime: runtimeFrom(loaded, dir) })
  if (!c) return []
  const project = await importFrom(loaded, "vibelang/project"), binary = await importFrom(loaded, "vibelang/binary")
  if (!project || !binary) return []
  mkdirSync(dir, { recursive: true })
  try {
    writeFileSync(join(dir, "conformance.vibe"), c.text)
    const base = join(loaded.root, "tsconfig.json")
    const defaults = { target: "es2022", lib: ["esnext"], module: "nodenext", moduleResolution: "nodenext", strict: true, types: [], skipLibCheck: true }
    writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({ ...(existsSync(base) ? { extends: "../../tsconfig.json" } : {}), compilerOptions: { ...(existsSync(base) ? {} : defaults), noEmit: true, allowArbitraryExtensions: true, allowImportingTsExtensions: true, rootDir: "../.." }, include: [], files: ["conformance.vibe"] }))
    const r = project.compileProjectSync({ project: join(dir, "tsconfig.json"), root: loaded.root, compiler: binary.findBinary(), cache: false })
    const file = slash(relative(loaded.root, loaded.definitionPath)), out = new Map()
    for (const d of r.errors) {
      if (!d.file || resolve(d.file) !== join(dir, "conformance.vibe")) continue
      const what = c.checks.find((x) => x.line === d.line)
      // TS2694, no exported member: the runtime has no type named like the enum, so nothing to compare.
      if (what?.enum && d.code === "TS2694") continue
      const key = what ? `${what.form}.${what.field}.${what.enum}` : `line ${d.line}`
      if (out.has(key)) continue
      const where = what?.enum ? locate(loaded, ["enums", what.enum]) : what ? locate(loaded, ["forms", what.form, ...(what.field ? [what.field] : [])]) : { line: 1, column: 1 }
      const subject = what?.enum ? `enum \`${what.enum}\`` : what ? `form \`${what.form}\`${what.field ? ` field \`${what.field}\`` : ""}` : "the conformance module"
      out.set(key, { file, ...where, category: "error", code: "LK0507", origin: "kit", text: say("LK0507", { subject, text: what?.text ?? "it does not compile", code: d.code, first: d.text.split("\n")[0] }) })
    }
    return [...out.values()]
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export const extension = {
  id: "vibelang-lang-ontology",
  generators: [generator],
  async checks({ loaded }) {
    return [...(await capabilityDiagnostics(loaded)), ...(await conformanceDiagnostics(loaded))]
  },
}
