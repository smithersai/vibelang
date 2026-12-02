// Helpers of the ontology-runtime tests and proof (not a test file; fixtures are skipped by the repo's test walker).
import { spawnSync } from "node:child_process"
import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { scratchProject } from "vibelang-lang-cli/testing"

const here = dirname(fileURLToPath(import.meta.url))
export const packageRoot = join(here, "..", "..")
export const fixture = (name) => join(here, name)

/**
 * A scratch project (vibelang-lang-cli/testing) whose vibelang-lang-ontology is an installed copy rather than the
 * workspace link, as a published install would be. (The runtime imports its `effect` and `vibelang-runtime` peers as
 * the program's project resolves them, so the linked layout works too; ontology-runtime.test.mjs runs both.)
 */
export function ontologyProject(options = {}) {
  const s = scratchProject(options)
  const target = join(s.root, "node_modules", "vibelang-lang-ontology")
  rmSync(target, { recursive: true, force: true })
  mkdirSync(target, { recursive: true })
  for (const entry of ["package.json", "index.d.mts", "src"]) cpSync(join(packageRoot, entry), join(target, entry), { recursive: true })
  return s
}

/** Writes a tsconfig for `files` (VibeLang experimental builtins on: task and workflow) and returns its path. */
export function projectConfig(root, name, files, extra = {}) {
  const path = join(root, name)
  const config = {
    compilerOptions: { target: "es2022", lib: ["esnext"], module: "nodenext", moduleResolution: "nodenext", strict: true, types: ["node"], skipLibCheck: true, noEmit: true, allowArbitraryExtensions: true, allowImportingTsExtensions: true, ...extra },
    include: files,
    vibe: { experimental: ["builtins"] },
  }
  writeFileSync(path, JSON.stringify(config, null, 2) + "\n")
  return path
}

/** Type-checks a project with the published compiler (vibelang 0.0.15, findBinary()). */
export async function typecheck(root, project) {
  const require = createRequire(join(root, "package.json"))
  const { compileProjectSync } = await import(pathToFileURL(require.resolve("vibelang/project")).href)
  const { findBinary } = await import(pathToFileURL(require.resolve("vibelang/binary")).href)
  const r = compileProjectSync({ project, root, compiler: findBinary(), cache: false })
  return { errors: r.errors, warnings: r.warnings }
}

/** Runs `entry` with `node --import vibelang/register` under the given project, as `vibelang run` does. */
export function runVibe(root, project, entry, args = []) {
  const register = createRequire(join(root, "package.json")).resolve("vibelang/register")
  const r = spawnSync(process.execPath, ["--enable-source-maps", "--import", pathToFileURL(register).href, join(root, entry), ...args], {
    cwd: root, env: { ...process.env, VIBELANG_PROJECT: project }, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"],
  })
  return { code: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" }
}
