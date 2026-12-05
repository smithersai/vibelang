// A project with a committed loader record and a compiler that counts its
// runs, for the tests of concurrent vibelang/register children
// (loader-lock.test.mjs, loader-lock.property.test.mjs). The compiler copies
// each src/*.vibe file to JavaScript unchanged, after an optional delay that
// keeps a compile open while other children start.
import { spawn } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { fileURLToPath } from "node:url"

const compilerPackage = fileURLToPath(new URL("../", import.meta.url))

const fakeCompiler = (calls) => `import { appendFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join, relative } from "node:path"
const args = process.argv.slice(2)
appendFileSync(${JSON.stringify(calls)}, process.pid + " " + process.env.VIBELANG_COMPILER_PARENT_PID + "\\n")
const delay = Number(process.env.VIBELANG_TEST_COMPILE_MS || 0)
if (delay) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay)
const project = args[args.indexOf("--project") + 1]
const outDir = args[args.indexOf("--outDir") + 1]
const rootDir = args[args.indexOf("--rootDir") + 1]
const src = join(project, "..", "src")
console.log(project)
const broken = readdirSync(src).find((name) => readFileSync(join(src, name), "utf8").includes("BROKEN"))
if (broken) {
  console.log(join(src, broken) + "(1,1): error TS2304: Cannot find name 'BROKEN'.")
  process.exit(2)
}
for (const name of readdirSync(src).filter((name) => name.endsWith(".vibe")).sort()) {
  const source = join(src, name)
  const out = join(outDir, relative(rootDir, source).replace(/\\.vibe$/, ".js"))
  mkdirSync(join(out, ".."), { recursive: true })
  writeFileSync(out, readFileSync(source, "utf8") + "\\n//# sourceMappingURL=" + name.replace(/\\.vibe$/, ".js.map") + "\\n")
  writeFileSync(out + ".map", JSON.stringify({ version: 3, sources: [source], mappings: "" }))
  console.log(source)
}
`

/** A file written this close to a compile keeps it out of the cache and the record. */
export const settle = () => sleep(120)

/**
 * Makes the project: `modules` source modules m<i>.vibe, each exporting a
 * number, and main.vibe, whose `total` lists them. Returns the paths and
 * helpers the tests use.
 */
export function loaderProject(modules = 3) {
  const top = realpathSync(mkdtempSync(join(tmpdir(), "vibelang-loader-lock-")))
  const root = join(top, "app")
  const project = join(root, "tsconfig.json")
  const calls = join(top, "calls")
  const compiler = join(top, "compiler.mjs")
  mkdirSync(join(root, "src"), { recursive: true })
  mkdirSync(join(root, "node_modules"))
  symlinkSync(compilerPackage, join(root, "node_modules/vibelang"))
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "loader-lock-app", private: true, type: "module" }))
  writeFileSync(project, JSON.stringify({ compilerOptions: { target: "ES2022", module: "NodeNext", moduleResolution: "NodeNext", outDir: "dist" }, include: ["src/**/*.vibe"] }))
  writeFileSync(compiler, fakeCompiler(calls))
  const values = Array.from({ length: modules }, (_, i) => i)
  const edit = (i, value) => {
    values[i] = value
    writeFileSync(join(root, `src/m${i}.vibe`), `export const v${i} = ${value}\n`)
  }
  values.forEach((value, i) => edit(i, value))
  writeFileSync(join(root, "src/main.vibe"), values.map((_, i) => `import { v${i} } from "./m${i}.vibe"\n`).join("") +
    `export const total = [${values.map((_, i) => `v${i}`).join(", ")}].join(",")\n`)
  // Each compile, as [compiler pid, pid of the process that ran it].
  const runs = () => existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n").map((line) => line.split(" ").map(Number)) : []
  const compiles = (parents) => runs().filter(([, parent]) => parents === undefined || parents.includes(parent)).length
  const expected = () => values.join(",")
  // A killed child leaves its compiler running; stop it before removing the project.
  const stopCompilers = () => {
    for (const [pid] of runs()) {
      try { process.kill(pid, "SIGKILL") } catch { /* it finished */ }
    }
  }
  const cleanup = () => {
    stopCompilers()
    rmSync(top, { recursive: true, force: true })
  }
  return { top, root, project, compiler, calls, compiles, edit, expected, stopCompilers, cleanup }
}

/**
 * Starts a vibelang/register child that prints main.vibe's `total`. Each child
 * gets a temporary directory of its own unless `tmp` names one, so it starts
 * with a cold compile cache, as a test child with a private TMPDIR does.
 */
export function startChild(app, { tmp, compileMs = 0 } = {}) {
  const childTmp = tmp ?? mkdtempSync(join(app.top, "tmp-"))
  const env = { ...process.env, TMPDIR: childTmp, XDG_CACHE_HOME: childTmp, VIBELANG_BINARY: app.compiler, VIBELANG_REGISTER_DEBUG: "1", VIBELANG_TEST_COMPILE_MS: String(compileMs) }
  delete env.VIBELANG_CACHE_DIR
  delete env.VIBELANG_DISABLE_CACHE
  delete env.VIBELANG_PROJECT
  delete env.NODE_OPTIONS
  const child = spawn(process.execPath, ["--import", "vibelang/register", "--input-type=module", "-e", "const m = await import(\"./src/main.vibe\"); console.log(m.total)"], { cwd: app.root, env })
  let stdout = "", stderr = ""
  child.stdout.setEncoding("utf8").on("data", (data) => { stdout += data })
  child.stderr.setEncoding("utf8").on("data", (data) => { stderr += data })
  const done = new Promise((accept) => child.on("close", (status, signal) => accept({ status, signal, stdout: stdout.trim(), stderr })))
  return { child, done }
}
