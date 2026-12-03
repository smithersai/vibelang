#!/usr/bin/env node
// create-vibelang copies the VibeLang starter app into a new directory, pins the
// VibeLang packages to its own version, and installs dependencies with the
// package manager that ran it: `bun create vibelang@latest my-app` or
// `npm create vibelang@latest my-app`. Pass `--ui` for the Effect UI browser
// starter (`templates/effect-ui`), or `--smithers` for build targets. Pass
// `--lang <name>` (and optionally `--ext <.x>`) for a new language built with the
// VibeLang language kit (`templates/lang`).
import { spawnSync } from "node:child_process"
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs"
import { basename, dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const usage = "Usage: create-vibelang [directory] [--ui] [--smithers] [--no-install]"
const langUsage = "Usage: create-vibelang [directory] --lang <name> [--ext <.x>] [--no-install]"
const smithersVersion = "1.0.0-rc.18"
const own = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"))

let target
let install = true
let smithers = false
let ui = false
let lang
let ext
const args = process.argv.slice(2)
for (let index = 0; index < args.length; index++) {
  const arg = args[index]
  const equals = arg.startsWith("--") ? arg.indexOf("=") : -1
  const flag = equals < 0 ? arg : arg.slice(0, equals)
  if (flag === "--lang" || flag === "--ext") {
    // `--lang name` and `--lang=name` both take a value; a following option is not one.
    const value = equals < 0 ? args[++index] : arg.slice(equals + 1)
    if (value === undefined || value === "" || (equals < 0 && value.startsWith("-"))) fail(`${flag} needs a value\n${langUsage}`)
    if (flag === "--lang") lang = value
    else ext = value
  } else if (equals >= 0) fail(`unknown option ${arg}\n${usage}`)
  else if (arg === "--no-install") install = false
  else if (arg === "--smithers") smithers = true
  else if (arg === "--ui") ui = true
  else if (arg === "--no-git") continue // accepted; create-vibelang never runs git init
  else if (arg === "-h" || arg === "--help") {
    console.log(usage)
    process.exit(0)
  } else if (arg === "-v" || arg === "--version") {
    console.log(own.version)
    process.exit(0)
  } else if (arg.startsWith("-")) fail(`unknown option ${arg}\n${usage}`)
  else if (target === undefined) target = arg
  else fail(`unexpected argument ${arg}\n${usage}`)
}
if (ui) if (smithers) fail(`--ui and --smithers cannot be combined\n${usage}`)
if (lang !== undefined) {
  if (ui) fail(`--lang cannot be combined with --ui or --smithers\n${langUsage}`)
  if (smithers) fail(`--lang cannot be combined with --ui or --smithers\n${langUsage}`)
  if (!/^[a-z][a-z0-9-]*$/.test(lang)) fail(`--lang ${lang}: a language name starts with a lowercase letter and has only lowercase letters, digits and -\n${langUsage}`)
  ext ??= `.${lang}`
  if (!/^\.[a-z0-9][a-z0-9_-]*$/i.test(ext)) fail(`--ext ${ext}: an extension is a dot and a word, such as .greet\n${langUsage}`)
  // Files the kit or the compiler already gives a meaning to.
  if ([".vibe", ".vibex", ".ts", ".tsx", ".mts", ".cts", ".js", ".mjs", ".cjs", ".json", ".md", ".map"].includes(ext.toLowerCase())) fail(`--ext ${ext} is taken by another kind of file; choose your own extension\n${langUsage}`)
} else if (ext !== undefined) fail(`--ext needs --lang\n${langUsage}`)
target ??= lang ?? "vibelang-app"
const directory = resolve(target)
const manager = packageManager()
try {
  if (existsSync(directory)) {
    if (!statSync(directory).isDirectory()) fail(`${target} is not a directory. Choose a new directory name.`)
    if (readdirSync(directory).length > 0) fail(`${target} is not empty. Choose a new directory name.`)
  }

  // The published package carries templates in template/, template-ui/ and
  // template-lang/; a checkout uses templates/app, templates/effect-ui and
  // templates/lang directly.
  const [packagedName, checkoutName] = lang !== undefined ? ["template-lang", "lang"] : ui ? ["template-ui", "effect-ui"] : ["template", "app"]
  const packaged = fileURLToPath(new URL(`../${packagedName}`, import.meta.url))
  const template = existsSync(packaged)
    ? packaged
    : fileURLToPath(new URL(`../../../templates/${checkoutName}`, import.meta.url))
  mkdirSync(directory, { recursive: true })
  cpSync(template, directory, {
    recursive: true,
    filter: (path) => !["node_modules", "dist", ".vibe", "bun.lock", ".prototype"].includes(basename(path))
  })
  // npm drops .gitignore from published packages, so the template stores dotfiles without the dot.
  for (const name of ["gitignore", "gitattributes"]) {
    if (existsSync(join(directory, name))) renameSync(join(directory, name), join(directory, `.${name}`))
  }

  // The language template names the language (__LANG__) and its extension
  // without the dot (__EXT__) in file names and text.
  if (lang !== undefined) substitute(directory, { __LANG__: lang, __EXT__: ext.slice(1) })

  const manifestPath = join(directory, "package.json")
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"))
  manifest.version = "0.0.0"
  manifest.devDependencies["vibelang"] = own.version
  if (lang !== undefined) {
    // A language's package is named after the language: lowered files import
    // its runtime (runtime.module) by that name. vibelang-runtime keeps the
    // template's version, the first one with Test.recordService.
    manifest.name = lang
  } else {
    manifest.name = packageName(basename(directory))
    manifest.dependencies["vibelang-runtime"] = own.version
    manifest.devDependencies["vibelang-vite"] = own.version
  }
  if (smithers) {
    manifest.scripts.ci = "smthrs ci //..."
    manifest.devDependencies["@smthrs/cli"] = smithersVersion
    manifest.devDependencies["@smthrs/targets"] = smithersVersion
    writeFileSync(join(directory, "WORKSPACE.ts"), smithersWorkspace(manifest.name))
    writeFileSync(join(directory, "PACKAGE.ts"), smithersPackage())
    const gitignorePath = join(directory, ".gitignore")
    if (existsSync(gitignorePath)) {
      const existing = readFileSync(gitignorePath, "utf8")
      if (!existing.includes(".flows/")) {
        writeFileSync(gitignorePath, existing.replace(/\n?$/, "\n# Smithers local build cache.\n.flows/\n"))
      }
    }
  }
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n")
  if (manager === "pnpm") writeFileSync(join(directory, "pnpm-workspace.yaml"), pnpmWorkspace(manifest))

  // AGENTS.md names the commands with the manager that created the app, as the
  // next steps below do, so an agent's first command is one this machine has.
  const agentsPath = join(directory, "AGENTS.md")
  if (existsSync(agentsPath)) writeFileSync(agentsPath, readFileSync(agentsPath, "utf8").replaceAll("bun run ", `${manager} run `))
  const readmePath = join(directory, "README.md")
  if (existsSync(readmePath)) {
    const add = manager === "npm" ? "npm install" : `${manager} add`
    writeFileSync(readmePath, readFileSync(readmePath, "utf8")
      .replaceAll("bun run ", `${manager} run `)
      .replaceAll("bun install", `${manager} install`)
      .replaceAll("bun add -d ", `${add} ${manager === "yarn" ? "--dev" : "--save-dev"} `)
      .replaceAll("bun add ", `${add} `))
  }
} catch (error) {
  if (typeof error?.code !== "string" || !/^E[A-Z]+$/.test(error.code)) throw error
  fail(`Could not create ${target} (${error.code}). Check the path and directory permissions, then retry with a new or empty directory.`)
}
console.log(`Created ${target} with VibeLang ${own.version}${ui ? " (Effect UI)" : lang !== undefined ? ` (language ${lang}, ${ext} files)` : ""}.`)
if (install) {
  console.log(`Installing dependencies with ${manager}...`)
  const result = spawnSync(manager, ["install"], { cwd: directory, stdio: "inherit", shell: process.platform === "win32" })
  if (result.error) {
    if (result.error.code === "ENOENT") fail(`${manager} was not found. Install ${manager}, then run ${manager} install in ${target}.`)
    fail(`Could not start ${manager} install: ${result.error.message}. Retry in ${target}.`)
  }
  if (result.status !== 0) {
    console.error(`create-vibelang: ${manager} install failed. Run it again in ${target}.`)
    process.exit(result.status || 1)
  }
}

const nextCommands = lang !== undefined
  ? `  ${manager} run build    write generated/ from language.lang (commit it)
  ${manager} run test     check generated/, type-check, compare goldens, replay test/replay, check the SKILL
  ./node_modules/.bin/vibe-lang run examples/hello${ext}`
  : ui
  ? `  ${manager} run dev      start the Vite dev server with Effect UI DevTools
  ${manager} run test     run the .vibe Story and Scene tests with Vitest
  ${manager} run build    type-check with vibe --noEmit and build for production`
  : `  ${manager} run start    build and run src/main.vibe
  ${manager} run dev      rebuild and restart on every save
  ${manager} run test     run the .vibe tests with Vitest${smithers ? `\n  ${manager} run ci       run the Smithers build, test, and check targets` : ""}`

console.log(`
Next steps:
  cd ${shellQuote(target)}${install ? "" : `\n  ${manager} install`}
${nextCommands}

Editor support for VS Code or Cursor, after the install:
  code --install-extension node_modules/vibelang/editor/vibelang.vsix
  cursor --install-extension node_modules/vibelang/editor/vibelang.vsix

VibeLang is v0. The language will change in major, breaking ways. It is not suitable for production use.`)

function smithersWorkspace(name) {
  return `import { Smithers as S } from "@smthrs/targets"

export const Workspace = S.Workspace(${JSON.stringify(name)}, {
  repository: "local",
  cache: S.Cache({ directory: ".flows" }),
  host: S.Host({ bins: ["node"] }),
  discovery: { prune: ["dist", ".vibe", ".flows"] }
})
`
}

function smithersPackage() {
  return `import { Smithers as S } from "@smthrs/targets"

const node = S.Host.bin("node")
const srcs = S.Filegroup({
  srcs: S.glob(["src/**", "tsconfig.json", "tsconfig.test.json", "vitest.config.ts", "package.json"])
})

export const Package = S.Package({
  targets: {
    build: S.Shell.Build({
      summary: "Compile src/**/*.vibe with vibelang.",
      shell: "./node_modules/.bin/vibelang",
      data: [srcs],
      tools: [node],
      outDirs: ["dist", ".vibe"],
      sandbox: "none"
    }),
    test: S.Shell.Test({
      summary: "Run the Vitest suite over .vibe sources.",
      shell: "./node_modules/.bin/vitest run",
      data: [srcs],
      tools: [node],
      sandbox: "none"
    }),
    check: S.Shell.Test({
      summary: "Check formatting and lint rules on .vibe sources and tests.",
      shell: "./node_modules/.bin/vibelang format --check && ./node_modules/.bin/vibelang lint -p tsconfig.test.json",
      data: [srcs],
      tools: [node],
      sandbox: "none"
    })
  }
})
`
}

// substitute replaces the template's placeholders in every file name and file
// text under dir, deepest paths first so a renamed directory is not walked again.
function substitute(dir, values) {
  const replace = (text) => Object.entries(values).reduce((out, [from, to]) => out.replaceAll(from, to), text)
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) substitute(path, values)
    else if (entry.isFile()) {
      const text = readFileSync(path, "utf8")
      if (replace(text) !== text) writeFileSync(path, replace(text))
    }
    if (replace(entry.name) !== entry.name) renameSync(path, join(dirname(path), replace(entry.name)))
  }
}

// packageName turns a directory name into a valid npm package name.
function packageName(name) {
  const cleaned = name.toLowerCase().replace(/[^a-z0-9._~-]+/g, "-").replace(/^[._-]+/, "").replace(/-+$/, "").slice(0, 214)
  return !cleaned || ["node_modules", "favicon.ico"].includes(cleaned) ? "vibelang-app" : cleaned
}

// pnpmWorkspace holds the settings pnpm reads only from pnpm-workspace.yaml,
// as the existing-project guide documents. pnpm 11 and later fail an install
// with ERR_PNPM_IGNORED_BUILDS when a dependency's build script is neither
// allowed nor denied, and vibelang depends on dprint, whose script installs its
// binary. pnpm also takes the transitive Effect pin from here, not from the
// manifest's npm overrides.
function pnpmWorkspace(manifest) {
  const pins = Object.entries(manifest.overrides ?? {}).map(([name, version]) => `  ${JSON.stringify(name)}: ${JSON.stringify(version)}\n`).join("")
  return (pins ? `overrides:\n${pins}` : "") + "allowBuilds:\n  dprint: true\n"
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
