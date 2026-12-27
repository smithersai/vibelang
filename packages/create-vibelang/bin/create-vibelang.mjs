#!/usr/bin/env node
import { spawnSync } from "node:child_process"
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs"
import { basename, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const usage = "Usage: create-vibelang [directory] [--no-install]"
const own = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"))

let target
let install = true
let positionalOnly = false
for (const arg of process.argv.slice(2)) {
  if (!positionalOnly && arg === "--") positionalOnly = true
  else if (!positionalOnly && arg === "--no-install") install = false
  else if (!positionalOnly && arg === "--no-git") continue // accepted; create-vibelang never runs git init
  else if (!positionalOnly && (arg === "-h" || arg === "--help")) {
    console.log(usage)
    process.exit(0)
  } else if (!positionalOnly && (arg === "-v" || arg === "--version")) {
    console.log(own.version)
    process.exit(0)
  } else if (!positionalOnly && arg.startsWith("-")) fail(`unknown option ${arg}\n${usage}`)
  else if (target === undefined) target = arg
  else fail(`unexpected argument ${arg}\n${usage}`)
}
target ??= "vibelang-app"
if (target === "") fail("empty directory argument. Use . for the current directory.")
const directory = resolve(target)
const manager = packageManager()
try {
  if (existsSync(directory)) {
    if (!statSync(directory).isDirectory()) fail(`${target} is not a directory. Choose a new directory name.`)
    if (readdirSync(directory).length > 0) fail(`${target} is not empty. Choose a new directory name.`)
  }

  const template = fileURLToPath(new URL("../template", import.meta.url))
  mkdirSync(directory, { recursive: true })
  cpSync(template, directory, {
    recursive: true,
    filter: (path) => !["node_modules", "dist", ".vibe", "bun.lock", ".prototype"].includes(basename(path))
  })
  // npm drops .gitignore from published packages, so the template stores dotfiles without the dot.
  for (const name of ["gitignore", "gitattributes"]) {
    if (existsSync(join(directory, name))) renameSync(join(directory, name), join(directory, `.${name}`))
  }

  const manifestPath = join(directory, "package.json")
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"))
  manifest.name = packageName(basename(directory))
  manifest.version = "0.0.0"
  manifest.devDependencies = { vibelang: own.version }
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n")
} catch (error) {
  if (typeof error?.code !== "string" || !/^E[A-Z]+$/.test(error.code)) throw error
  fail(`Could not create ${target} (${error.code}). Check the path and directory permissions, then retry with a new or empty directory.`)
}
console.log(`Created ${target} with VibeLang ${own.version}.`)
if (install) {
  console.log(`Installing dependencies with ${manager}...`)
  const result = spawnSync(manager, ["install"], { cwd: directory, stdio: "inherit", shell: process.platform === "win32" })
  // cmd.exe returns status 1 for a missing .cmd shim instead of ENOENT.
  // Check only after failure so the normal install needs no extra process.
  const missing = process.platform === "win32" && result.status === 1 &&
    spawnSync(join(process.env.SystemRoot, "System32", "where.exe"), [manager], {
      cwd: directory, stdio: "ignore"
    }).status === 1
  if (missing || result.error?.code === "ENOENT") {
    fail(`${manager} was not found. Install ${manager}, then run ${manager} install in ${target}.`)
  }
  if (result.error) {
    fail(`Could not start ${manager} install: ${result.error.message}. Retry in ${target}.`)
  }
  if (result.status !== 0) {
    console.error(`create-vibelang: ${manager} install failed. Run it again in ${target}.`)
    process.exit(result.status || 1)
  }
}

const cdTarget = target.startsWith("-") ? `-- ${shellQuote(target)}` : shellQuote(target)
const installStep = install ? "" : `\n  ${manager} install`
console.log(`Next steps:\n  cd ${cdTarget}${installStep}\n  ${manager} run build\n  ${manager} run start`)

// packageName turns a directory name into a valid npm package name.
function packageName(name) {
  const cleaned = name.toLowerCase().replace(/[^a-z0-9._~-]+/g, "-").replace(/^[._-]+/, "").replace(/-+$/, "").slice(0, 214)
  return !cleaned || ["node_modules", "favicon.ico"].includes(cleaned) ? "vibelang-app" : cleaned
}

// packageManager reports the tool that ran this script, from the user agent
// npm, bun, pnpm, and yarn set for package binaries.
function packageManager() {
  const name = (process.env.npm_config_user_agent || "").split("/")[0]
  if (["bun", "npm", "pnpm", "yarn"].includes(name)) return name
  return process.versions.bun ? "bun" : "npm"
}

function fail(message) {
  console.error(`create-vibelang: ${message}`)
  process.exit(1)
}

// Quote paths for POSIX shells while keeping simple next steps readable.
function shellQuote(value) {
  return /^[a-zA-Z0-9_./-]+$/.test(value) ? value : "'" + value.replaceAll("'", "'\\''") + "'"
}
