#!/usr/bin/env node
// Checks every example and both create-vibelang starters against npm tarballs
// packed from this checkout, the way a release ships them: a host platform
// package holding the native compiler, vibelang, vibelang-runtime,
// vibelang-vite and create-vibelang with its pinned templates. No VIBELANG_BINARY
// or runtime override reaches the projects; each installs the packed compiler
// and the check verifies the installed binary's bytes.
//
//   node scripts/check-examples-packed.mjs [--binary <vibelang>] [--report <file.md>] [name ...]
//   node scripts/check-examples-packed.mjs --tarballs dist-npm/tarballs [--report <file.md>] [name ...]
//
// --tarballs uses the release's own tarballs from scripts/release/make-packages.mjs
// (its manifest.json) instead of packing, so a release rehearsal can gate on them.
//
// Names select examples or the starters (starter-app, starter-ui). The binary
// defaults to packages/compiler/native/vibelang, then typescript/built/local/tsc;
// build packages/runtime/dist first. Each project gets one table row: install,
// build, test count and result, run result. Logs stay in .cache/check-examples-packed/.
// The exit status is 1 when any row fails.
import { spawn, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { prepareExample } from "./prepare-examples.mjs"
import { templateFilter } from "./template-files.mjs"

const root = fileURLToPath(new URL("../", import.meta.url))
const logs = join(root, ".cache/check-examples-packed")
const args = process.argv.slice(2)
const option = (name) => {
  const index = args.indexOf(name)
  if (index < 0) return undefined
  const [, value] = args.splice(index, 2)
  if (!value) throw new Error(`${name} needs a value`)
  return value
}
const binaryArg = option("--binary")
const tarballsArg = option("--tarballs")
const reportPath = option("--report")
const selected = new Set(args)
const binary = resolve(binaryArg ?? [join(root, "packages/compiler/native/vibelang"), join(root, "typescript/built/local/tsc")].find(existsSync) ?? "")
if (!tarballsArg && !existsSync(binary)) throw new Error("no native compiler; build one or pass --binary")
if (!tarballsArg && !existsSync(join(root, "packages/runtime/dist/index.js"))) throw new Error("packages/runtime/dist is missing; build the runtime first")

const platform = `${process.platform}-${process.arch}`
const platformName = process.platform === "win32" ? `@smthrs/cli-${platform}` : `vibelang-${platform}`
const exe = process.platform === "win32" ? "vibelang.exe" : "vibelang"
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"))
const version = readJson(join(root, "packages/compiler/package.json")).version
const runtimeManifest = readJson(join(root, "packages/runtime/package.json"))
const effect = runtimeManifest.devDependencies?.effect ?? runtimeManifest.peerDependencies?.effect
const sha256 = (file) => createHash("sha256").update(readFileSync(file)).digest("hex")
const hashBytes = (bytes) => createHash("sha256").update(bytes).digest("hex")
const strip = (text) => text.replace(/\x1b\[[0-9;]*m/g, "")

// A clean environment: projects must use the compiler and runtime they install.
const env = { ...process.env, VIBELANG_DISABLE_CACHE: "1", npm_config_audit: "false", npm_config_fund: "false" }
for (const name of ["VIBELANG", "VIBELANG_BINARY", "VIBELANG_RUNTIME", "VIBELANG_RUNTIME_DIR", "EFFECT_NODE_MODULES"]) delete env[name]

mkdirSync(logs, { recursive: true })
const scratch = mkdtempSync(join(tmpdir(), "vibelang-packed-"))
process.on("exit", () => { if (!process.env.KEEP) rmSync(scratch, { recursive: true, force: true }) })

function sh(command, argv, cwd, log, timeout = 600_000) {
  writeFileSync(log, `$ ${command} ${argv.join(" ")}\n`, { flag: "a" })
  const result = spawnSync(command, argv, { cwd, env, encoding: "utf8", timeout, killSignal: "SIGKILL", maxBuffer: 64 << 20 })
  const output = (result.stdout ?? "") + (result.stderr ?? "") + (result.error ? `\n${result.error.message}\n` : "")
  writeFileSync(log, output, { flag: "a" })
  return { ok: result.status === 0, output }
}

function pack(dir) {
  const result = spawnSync("npm", ["pack", dir, "--pack-destination", join(scratch, "tarballs"), "--json", "--silent", "--ignore-scripts"], { encoding: "utf8" })
  if (result.status !== 0) throw new Error(`npm pack ${dir} failed:\n${result.stderr}`)
  const packed = JSON.parse(result.stdout)
  return join(scratch, "tarballs", (Array.isArray(packed) ? packed[0] : packed).filename)
}

// packAll stages the five packages like scripts/release/make-packages.mjs, for
// the host platform only, and returns their tarball paths by package name.
function packAll() {
  const stage = join(scratch, "stage")
  mkdirSync(join(scratch, "tarballs"), { recursive: true })
  const platformDir = join(stage, "platform")
  mkdirSync(join(platformDir, "bin"), { recursive: true })
  copyFileSync(binary, join(platformDir, "bin", exe))
  chmodSync(join(platformDir, "bin", exe), 0o755)
  writeFileSync(join(platformDir, "package.json"), JSON.stringify({
    name: platformName, version, license: "Apache-2.0", os: [process.platform], cpu: [process.arch], files: ["bin"], preferUnplugged: true
  }, null, 2) + "\n")
  const platformTgz = pack(platformDir)

  const compilerDir = join(stage, "vibelang")
  cpSync(join(root, "packages/compiler"), compilerDir, { recursive: true, filter: (p) => !/[\\/](?:native|node_modules|test)$/.test(p) })
  const compiler = readJson(join(compilerDir, "package.json"))
  compiler.optionalDependencies = { [platformName]: version }
  writeFileSync(join(compilerDir, "package.json"), JSON.stringify(compiler, null, 2) + "\n")
  // The formatter plugin names the host platform package, checked by its tarball's hash.
  const dprintPlatform = { "darwin-arm64": "darwin-aarch64", "darwin-x64": "darwin-x86_64", "linux-arm64": "linux-aarch64", "linux-x64": "linux-x86_64", "win32-arm64": "windows-aarch64", "win32-x64": "windows-x86_64" }[platform]
  writeFileSync(join(compilerDir, "dprint-plugin.json"), JSON.stringify({
    schemaVersion: 2, kind: "process", name: "dprint-plugin-vibelang", version,
    [dprintPlatform]: { reference: `npm:${platformName}@${version}/bin/${exe}`, checksum: sha256(platformTgz) }
  }, null, 2) + "\n")
  for (const file of ["LICENSE", "NOTICE"]) if (!existsSync(join(compilerDir, file))) copyFileSync(join(root, "LICENSE"), join(compilerDir, file))
  mkdirSync(join(compilerDir, "editor"), { recursive: true })
  if (!existsSync(join(compilerDir, "editor/vibelang.vsix"))) writeFileSync(join(compilerDir, "editor/vibelang.vsix"), "")
  const compilerTgz = pack(compilerDir)

  const createDir = join(stage, "create-vibelang")
  cpSync(join(root, "packages/create-vibelang"), createDir, { recursive: true, filter: (p) => !/[\\/](?:node_modules|test)$/.test(p) })
  for (const [source, target] of [["templates/app", "template"], ["templates/effect-ui", "template-ui"]]) {
    cpSync(join(root, source), join(createDir, target), { recursive: true, filter: templateFilter })
    for (const name of [".gitignore", ".gitattributes"]) {
      if (existsSync(join(createDir, target, name))) renameSync(join(createDir, target, name), join(createDir, target, name.slice(1)))
    }
    const manifest = readJson(join(createDir, target, "package.json"))
    manifest.dependencies["vibelang-runtime"] = version
    manifest.devDependencies.vibelang = version
    manifest.devDependencies["vibelang-vite"] = version
    writeFileSync(join(createDir, target, "package.json"), JSON.stringify(manifest, null, 2) + "\n")
  }
  return {
    [platformName]: platformTgz,
    vibelang: compilerTgz,
    "vibelang-runtime": pack(join(root, "packages/runtime")),
    "vibelang-vite": pack(join(root, "packages/vite")),
    "create-vibelang": pack(createDir)
  }
}

// vitestCount sums the "Tests  N passed" lines of every Vitest run in the output.
function vitestCount(output) {
  let passed = 0, failed = 0, seen = false
  for (const line of strip(output).split("\n")) {
    const match = /^\s*Tests\s+(.*)$/.exec(line)
    if (!match) continue
    seen = true
    passed += Number(/(\d+) passed/.exec(match[1])?.[1] ?? 0)
    failed += Number(/(\d+) failed/.exec(match[1])?.[1] ?? 0)
  }
  return seen ? `${passed} passed${failed ? `, ${failed} failed` : ""}` : "(test script, no Vitest summary)"
}

// runHttpApi starts the persistent server and posts one valid and one taken user.
async function runHttpApi(dir, log) {
  const child = spawn(process.execPath, ["dist/entry.js"], { cwd: dir, env, stdio: ["ignore", "pipe", "pipe"] })
  let output = ""
  child.stdout.on("data", (chunk) => { output += chunk })
  child.stderr.on("data", (chunk) => { output += chunk })
  const post = (name) => fetch("http://127.0.0.1:3000/users", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name })
  }).then((response) => response.status)
  try {
    for (let attempt = 0; attempt < 50; attempt++) {
      const status = await post("Packed").catch(() => undefined)
      if (status !== undefined) {
        const invalid = await fetch("http://127.0.0.1:3000/users", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }).then((r) => r.status)
        writeFileSync(log, `POST /users -> ${status}; invalid body -> ${invalid}\n`, { flag: "a" })
        return status === 201 && invalid === 400 ? "OK (201, 400)" : `FAIL (${status}, ${invalid})`
      }
      await new Promise((done) => setTimeout(done, 200))
    }
    return "FAIL (no server)"
  } finally {
    child.kill("SIGKILL")
    writeFileSync(log, output, { flag: "a" })
  }
}

async function checkExample(name, tarballs) {
  const dir = join(scratch, "examples", name)
  const log = join(logs, `${name}.log`)
  writeFileSync(log, "")
  const { "create-vibelang": _, ...packages } = tarballs
  prepareExample(join(root, "examples", name), dir, packages, effect)
  const row = { name, install: "FAIL", build: "-", test: "-", run: "-" }
  if (!sh("bun", ["install", "--no-cache"], dir, log).ok) return row
  const installed = join(dir, "node_modules", ...platformName.split("/"), "bin", exe)
  if (!existsSync(installed) || sha256(installed) !== expectedCompiler) { row.install = "FAIL (compiler bytes)"; return row }
  row.install = "OK"
  const scripts = readJson(join(dir, "package.json")).scripts ?? {}
  const step = (script) => sh("bun", ["run", script], dir, log)
  if (scripts.build) {
    const built = step("build")
    row.build = built.ok ? "OK" : "FAIL"
    if (!built.ok) return row
  } else {
    const checked = step("typecheck")
    row.build = checked.ok ? "OK (typecheck)" : "FAIL (typecheck)"
    if (!checked.ok) return row
  }
  if (scripts.test) {
    const tested = step("test")
    row.test = `${tested.ok ? "OK" : "FAIL"} ${vitestCount(tested.output)}`
  } else row.test = "none"
  if (existsSync(join(dir, "expected-output.txt"))) {
    const started = sh("bun", ["run", "--silent", "start"], dir, log, 15_000)
    const expected = readFileSync(join(dir, "expected-output.txt"), "utf8")
    row.run = started.ok && started.output === expected ? "OK (output matches)" : started.ok ? "FAIL (output differs)" : "FAIL"
  } else if (name === "http-api") {
    row.run = await runHttpApi(dir, log)
  } else if (scripts.test?.includes("vite build")) {
    row.run = /✓ built in|built in \d/.test(strip(readFileSync(log, "utf8"))) ? "OK (production build)" : "FAIL (no production build)"
  } else row.run = "n/a (library: tests only)"
  if (/warning EK\d+/.test(readFileSync(log, "utf8"))) row.run += "; FAIL (compiler warning)"
  return row
}

function checkStarter(name, ui, tarballs) {
  const dir = join(scratch, name)
  const log = join(logs, `${name}.log`)
  writeFileSync(log, "")
  const row = { name, install: "FAIL", build: "-", test: "-", run: "-" }
  const createDir = join(scratch, "create")
  mkdirSync(createDir, { recursive: true })
  if (!sh("tar", ["-xzf", tarballs["create-vibelang"], "-C", createDir], scratch, log).ok) return row
  if (!sh(process.execPath, [join(createDir, "package/bin/create-vibelang.mjs"), dir, "--no-install", ...(ui ? ["--ui"] : [])], scratch, log).ok) return row
  const path = join(dir, "package.json")
  const manifest = readJson(path)
  const { "create-vibelang": _, ...packages } = tarballs
  const local = Object.fromEntries(Object.entries(packages).map(([key, file]) => [key, `file:${file}`]))
  for (const section of ["dependencies", "devDependencies"]) {
    for (const key of Object.keys(local)) if (manifest[section]?.[key]) manifest[section][key] = local[key]
  }
  manifest.overrides = { ...manifest.overrides, ...local }
  writeFileSync(path, JSON.stringify(manifest, null, 2) + "\n")
  if (!sh("bun", ["install", "--no-cache"], dir, log).ok) return row
  const installed = join(dir, "node_modules", ...platformName.split("/"), "bin", exe)
  if (!existsSync(installed) || sha256(installed) !== expectedCompiler) { row.install = "FAIL (compiler bytes)"; return row }
  row.install = "OK"
  const built = sh("bun", ["run", "build"], dir, log)
  row.build = built.ok ? "OK" : "FAIL"
  if (!built.ok) return row
  const tested = sh("bun", ["run", "test"], dir, log)
  row.test = `${tested.ok ? "OK" : "FAIL"} ${vitestCount(tested.output)}`
  if (ui) row.run = /built in/.test(strip(built.output)) ? "OK (production build)" : "FAIL (no production build)"
  else {
    const started = sh("bun", ["run", "start"], dir, log, 30_000)
    row.run = started.ok && strip(started.output).trim() ? "OK (start)" : "FAIL (start)"
  }
  const checked = sh("bun", ["run", "check"], dir, log)
  if (!checked.ok) row.run += "; FAIL (format/lint check)"
  if (/warning EK\d+/.test(readFileSync(log, "utf8"))) row.run += "; FAIL (compiler warning)"
  return row
}

const examples = readdirSync(join(root, "examples"), { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && existsSync(join(root, "examples", entry.name, "package.json")))
  .map((entry) => entry.name).sort()
const wanted = (name) => selected.size === 0 || selected.has(name)
for (const name of selected) {
  if (!examples.includes(name) && !["starter-app", "starter-ui"].includes(name)) throw new Error(`unknown project ${name}`)
}
// releaseTarballs maps the five packages to make-packages.mjs's tarballs.
function releaseTarballs(dir) {
  const manifest = readJson(join(dir, "manifest.json"))
  if (manifest.version !== version) throw new Error(`${dir} holds ${manifest.version}, but this checkout is ${version}`)
  // Every platform package is overridden too, so a version npm lacks still installs.
  const platforms = manifest.packages.map((p) => p.name).filter((name) => /^(?:vibelang-(?:darwin|linux|win32)-|@smthrs\/cli-)/.test(name))
  const names = [...new Set([platformName, ...platforms, "vibelang", "vibelang-runtime", "vibelang-vite", "create-vibelang"])]
  return Object.fromEntries(names.map((name) => {
    const entry = manifest.packages.find((p) => p.name === name)
    if (!entry) throw new Error(`${dir}/manifest.json lists no ${name}`)
    return [name, resolve(dir, entry.file)]
  }))
}
const tarballs = tarballsArg ? releaseTarballs(resolve(tarballsArg)) : packAll()
// The installed compiler must be byte-identical to the one packed.
const expectedCompiler = hashBytes(spawnSync("tar", ["-xOzf", tarballs[platformName], `package/bin/${exe}`], { maxBuffer: 1 << 30 }).stdout)
console.log(`check-examples-packed: ${tarballsArg ? "using" : "packed"} ${Object.keys(tarballs).join(", ")} ${version}${tarballsArg ? ` from ${tarballsArg}` : ` with ${binary}`}`)
const rows = []
const record = (row) => {
  rows.push(row)
  const failed = Object.values(row).some((cell) => String(cell).includes("FAIL"))
  console.log(`${failed ? "FAIL" : "OK  "} ${row.name.padEnd(18)} install ${row.install}; build ${row.build}; test ${row.test}; run ${row.run}`)
}
for (const name of examples.filter(wanted)) record(await checkExample(name, tarballs))
if (wanted("starter-app")) record(checkStarter("starter-app", false, tarballs))
if (wanted("starter-ui")) record(checkStarter("starter-ui", true, tarballs))

const table = ["| Project | Install | Build | Test | Run |", "| --- | --- | --- | --- | --- |",
  ...rows.map((row) => `| ${row.name} | ${row.install} | ${row.build} | ${row.test} | ${row.run} |`)].join("\n") + "\n"
writeFileSync(join(logs, "report.md"), table)
if (reportPath) writeFileSync(resolve(reportPath), table)
process.stdout.write("\n" + table)
process.exitCode = rows.some((row) => Object.values(row).some((cell) => String(cell).includes("FAIL"))) ? 1 : 0
