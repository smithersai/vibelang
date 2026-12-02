// `vibe-lang run`: a generated driver run with the source-map chain (7.4, 11.2).
import { spawn } from "node:child_process"
import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join, relative, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { formatDiagnostic, toSource } from "vibelang-lang"
import { parseOutput } from "vibelang/project"
import { check, loweredPath, runtimeSpecifier, say, slash, writeProjectConfig } from "./project.mjs"

const rel = (from, to, r = slash(relative(from, to))) => r.startsWith(".") ? r : `./${r}`
const object = (entries) => `{${entries.length ? ` ${entries.map(([k, v]) => `${k}: ${typeof v === "string" ? JSON.stringify(v) : v}`).join(", ")} ` : ""}}`

export const driverPath = (loaded, file) => join(loaded.root, ".vibelang", "run", `${relative(loaded.root, resolve(loaded.root, file))}.run.vibe`)

export function driverSource(loaded, options) {
  const run = loaded.language.definition.run, flags = options.flags ?? {}
  const file = resolve(loaded.root, options.file), dir = dirname(driverPath(loaded, file)), program = JSON.stringify(rel(dir, loweredPath(file)))
  const head = `${say("driverHead", { file: slash(relative(loaded.root, file)) })}\n`
  if (!run) return `${head}import ${program}\n`
  const names = [...(run.provide && !options.provide ? [run.provide] : []), run.call].sort().join(", ")
  const call = `${run.call}(program, ${object(Object.keys(run.options ?? {}).filter((k) => flags[k] !== undefined).map((k) => [k, flags[k]]))})`
  const provided = object(Object.entries(run.provideOptions ?? {}).filter(([, o]) => flags[o.flag] !== undefined).map(([k, o]) => [k, o.negate ? !flags[o.flag] : flags[o.flag]]))
  const layer = options.provide?.layer ?? (run.provide && `${run.provide}(${provided})`)
  return [`${head}import * as NodeRuntime from "@effect/platform-node/NodeRuntime"`, `import { ${names} } from ${JSON.stringify(runtimeSpecifier(loaded, dir))}`, ...(options.provide?.imports ?? []), `import * as program from ${program}`, "", `NodeRuntime.runMain(${layer ? `Effect.provide(${call}, ${layer})` : call})`, ""].join("\n")
}

function remap(loaded, lowered, text) {
  const out = []
  for (const d of parseOutput(text, loaded.root).diagnostics) {
    const source = d.file && Object.keys(lowered).find((f) => loweredPath(f) === resolve(d.file))
    if (!source) continue
    const at = toSource(lowered[source], { line: d.line, column: d.column })
    out.push(formatDiagnostic({ ...d, file: lowered[source].program.file, line: at.line, column: at.column }))
  }
  return out.length ? `${out.join("\n")}\n` : ""
}

const own = fileURLToPath(new URL("./frames-hook.mjs", import.meta.url))
export function runCommand(loaded, driver) {
  const register = createRequire(join(loaded.root, "package.json")).resolve("vibelang/register")
  return [process.execPath, "--enable-source-maps", "--import", pathToFileURL(register).href, "--import", pathToFileURL(own).href, driver]
}

export async function run(loaded, options) {
  const file = resolve(loaded.root, options.file)
  const result = await check(loaded, { files: [file], checks: options.extensions })
  if (!result.ok) {
    const text = result.diagnostics.map((d) => formatDiagnostic(d)).join("\n") + "\n"
    if (options.stdio === "pipe") return { code: 1, stdout: "", stderr: text }
    process.stderr.write(text)
    return { code: 1 }
  }
  const driver = driverPath(loaded, file)
  mkdirSync(dirname(driver), { recursive: true })
  writeFileSync(driver, driverSource(loaded, options))
  const project = writeProjectConfig(loaded, loaded.root, [driver, ...Object.keys(result.lowered).map(loweredPath)], `.vibelang-run-${process.pid}.tsconfig.json`)
  try {
    const [node, ...args] = runCommand(loaded, driver)
    const child = spawn(node, [...args, ...(options.args ?? [])], { cwd: loaded.root, env: { ...process.env, VIBELANG_PROJECT: project }, stdio: options.stdio === "pipe" ? ["ignore", "pipe", "pipe"] : "inherit" })
    let stdout = "", stderr = ""
    child.stdout?.on("data", (d) => (stdout += d))
    child.stderr?.on("data", (d) => (stderr += d))
    const code = await new Promise((done) => child.on("close", (c, signal) => done(c ?? (signal ? 1 : 0))))
    const remapped = code !== 0 && stderr.includes("did not compile") ? remap(loaded, result.lowered, stderr) : ""
    return options.stdio === "pipe" ? { code, stdout, stderr: stderr + remapped } : { code }
  } finally {
    rmSync(project, { force: true })
  }
}
