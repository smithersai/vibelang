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
// --examples <dir> and --log-root <dir> replace examples/ and
// .cache/check-examples-packed/; the checker's own test uses them.
//
// --tarballs uses the release's own tarballs from scripts/release/make-packages.mjs
// (its manifest.json) instead of packing, so a release rehearsal can gate on them.
//
// Names select examples or the starters (starter-app, starter-ui). The binary
// defaults to packages/compiler/native/vibelang, then typescript/built/local/tsc;
// build packages/runtime/dist first. Each project gets one table row: install,
// build, test count and result, run result. Each run writes its logs and
// report.md to its own directory under .cache/check-examples-packed/, printed
// at the start. A row fails when a project has no test that passes, when its
// declared start command fails, or when an example or starter pins a version
// the release does not ship. The exit status is 1 when any row fails.
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { createStarter, exampleRows, listedExamples, openRun, pinErrors, probeHttp, requiredTestCell, runKind, strip, testCell, viteBuilt } from "./check-examples-packed-lib.mjs"
import { prepareExample } from "./prepare-examples.mjs"
import { templateFilter } from "./template-files.mjs"

const root = fileURLToPath(new URL("../", import.meta.url))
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
const examplesDir = resolve(option("--examples") ?? join(root, "examples"))
const logRoot = resolve(option("--log-root") ?? join(root, ".cache/check-examples-packed"))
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

// A clean environment: projects must use the compiler and runtime they install.
const env = { ...process.env, VIBELANG_DISABLE_CACHE: "1", npm_config_audit: "false", npm_config_fund: "false" }
for (const name of ["VIBELANG", "VIBELANG_BINARY", "VIBELANG_RUNTIME", "VIBELANG_RUNTIME_DIR", "EFFECT_NODE_MODULES"]) delete env[name]

const run = openRun(logRoot)
const logs = run.dir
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

// project runs commands in one directory, appends them to its own log and
// keeps every output in memory, so no verdict reads a file another run shares.
function project(name, dir) {
  const log = join(logs, `${name}.log`)
  writeFileSync(log, "")
  const outputs = []
  const run = (command, argv, timeout) => {
    const result = sh(command, argv, dir, log, timeout)
    outputs.push(result.output)
    return result
  }
  const note = (text) => { outputs.push(text); writeFileSync(log, text, { flag: "a" }) }
  const warned = () => /warning EK\d+/.test(outputs.join("\n"))
  return { log, run, note, warned, step: (script, timeout) => run("bun", ["run", script], timeout) }
}

function installedCompilerOk(dir) {
  const installed = join(dir, "node_modules", ...platformName.split("/"), "bin", exe)
  return existsSync(installed) && sha256(installed) === expectedCompiler
}

async function runProject(name, dir, scripts, p, built) {
  const kind = runKind({ name, scripts, expectedOutput: existsSync(join(dir, "expected-output.txt")) })
  if (kind === "output") {
    const started = p.run("bun", ["run", "--silent", "start"], 15_000)
    const expected = readFileSync(join(dir, "expected-output.txt"), "utf8")
    return started.ok && started.output === expected ? "OK (output matches)" : started.ok ? "FAIL (output differs)" : "FAIL (start)"
  }
  if (kind === "http") {
    const probed = await probeHttp(dir, env)
    p.note(probed.output)
    return probed.cell
  }
  if (kind === "vite") return viteBuilt(built) ? "OK (production build)" : "FAIL (no production build)"
  if (kind === "start") {
    const started = p.step("start", 30_000)
    return started.ok ? "OK (start)" : "FAIL (start)"
  }
  if (kind === "missing-start") return "FAIL (no start script)"
  return "n/a (tests only)"
}

async function checkExample(name, tarballs) {
  const dir = join(scratch, "examples", name)
  const p = project(name, dir)
  const row = { name, install: "FAIL", build: "-", test: "-", run: "-" }
  // An example must pin the versions the release ships before its pins are
  // pointed at the tarballs, or it would install an older published compiler.
  const wrong = pinErrors(readJson(join(examplesDir, name, "package.json")), versions)
  if (wrong.length) { p.note(`pins the release does not ship: ${wrong.join(", ")}\n`); row.install = `FAIL (pins ${wrong.join(", ")})`; return row }
  const { "create-vibelang": _, ...packages } = tarballs
  prepareExample(join(examplesDir, name), dir, packages, effect)
  if (!p.run("bun", ["install", "--no-cache"]).ok) return row
  if (!installedCompilerOk(dir)) { row.install = "FAIL (compiler bytes)"; return row }
  row.install = "OK"
  const scripts = readJson(join(dir, "package.json")).scripts ?? {}
  let built = ""
  if (scripts.build) {
    const result = p.step("build")
    built += result.output
    row.build = result.ok ? "OK" : "FAIL"
    if (!result.ok) return row
  } else {
    const checked = p.step("typecheck")
    row.build = checked.ok ? "OK (typecheck)" : "FAIL (typecheck)"
    if (!checked.ok) return row
  }
  const tested = scripts.test ? p.step("test") : { ok: false, output: "" }
  if (scripts.test?.includes("vite build")) built += tested.output
  row.test = testCell(scripts.test, tested.ok, tested.output)
  const required = requiredTestCell(name, dir, (file) => p.run("node", [file], 120_000))
  if (required) row.test += `; ${required}`
  row.run = await runProject(name, dir, scripts, p, built)
  if (p.warned()) row.run += "; FAIL (compiler warning)"
  return row
}

// checkStarter creates a starter with the packed create-vibelang through npm,
// checks that it pins the versions the release ships, and only then points
// those pins at the local tarballs.
function checkStarter(name, ui, tarballs) {
  const dir = join(scratch, name)
  const p = project(name, scratch)
  const row = { name, install: "FAIL", build: "-", test: "-", run: "-" }
  const created = createStarter(tarballs["create-vibelang"], dir, ui, scratch, env)
  p.note(created.output)
  if (!created.ok) { row.install = "FAIL (npm create)"; return row }
  const path = join(dir, "package.json")
  const manifest = readJson(path)
  const wrong = pinErrors(manifest, versions)
  if (wrong.length) { p.note(`pins the release does not ship: ${wrong.join(", ")}\n`); row.install = `FAIL (pins ${wrong.join(", ")})`; return row }
  const { "create-vibelang": _, ...packages } = tarballs
  const local = Object.fromEntries(Object.entries(packages).map(([key, file]) => [key, `file:${file}`]))
  for (const section of ["dependencies", "devDependencies"]) {
    for (const key of Object.keys(local)) if (manifest[section]?.[key]) manifest[section][key] = local[key]
  }
  manifest.overrides = { ...manifest.overrides, ...local }
  writeFileSync(path, JSON.stringify(manifest, null, 2) + "\n")
  const q = project(`${name}-project`, dir)
  if (!q.run("bun", ["install", "--no-cache"]).ok) return row
  if (!installedCompilerOk(dir)) { row.install = "FAIL (compiler bytes)"; return row }
  row.install = "OK"
  const built = q.step("build")
  row.build = built.ok ? "OK" : "FAIL"
  if (!built.ok) return row
  const tested = q.step("test")
  row.test = testCell("test", tested.ok, tested.output)
  if (ui) row.run = viteBuilt(built.output) ? "OK (production build)" : "FAIL (no production build)"
  else {
    const started = q.step("start", 30_000)
    row.run = started.ok && strip(started.output).trim() ? "OK (start)" : "FAIL (start)"
  }
  if (!q.step("check").ok) row.run += "; FAIL (format/lint check)"
  if (q.warned()) row.run += "; FAIL (compiler warning)"
  return row
}

// Every example the README lists must be installable; a missing directory or
// manifest is a failed row under its name, not a project silently skipped.
const discovered = exampleRows(examplesDir, listedExamples(readFileSync(join(examplesDir, "README.md"), "utf8")))
const examples = discovered.names
const wanted = (name) => selected.size === 0 || selected.has(name)
for (const name of selected) {
  if (![...examples, ...discovered.rows.map((row) => row.name), "starter-app", "starter-ui"].includes(name)) throw new Error(`unknown project ${name}`)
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
// The version each released package ships, read from its own tarball; a
// starter must pin exactly these before its pins are pointed at the tarballs.
const versions = Object.fromEntries(["vibelang", "vibelang-runtime", "vibelang-vite"].map((name) => {
  const manifest = spawnSync("tar", ["-xOzf", tarballs[name], "package/package.json"], { encoding: "utf8" })
  if (manifest.status !== 0) throw new Error(`${tarballs[name]} holds no package/package.json`)
  return [name, JSON.parse(manifest.stdout).version]
}))
console.log(`check-examples-packed: logs and report in ${logs}`)
console.log(`check-examples-packed: ${tarballsArg ? "using" : "packed"} ${Object.keys(tarballs).join(", ")} ${version}${tarballsArg ? ` from ${tarballsArg}` : ` with ${binary}`}`)
const rows = []
const record = (row) => {
  rows.push(row)
  const failed = Object.values(row).some((cell) => String(cell).includes("FAIL"))
  console.log(`${failed ? "FAIL" : "OK  "} ${row.name.padEnd(18)} install ${row.install}; build ${row.build}; test ${row.test}; run ${row.run}`)
}
for (const row of discovered.rows.filter((row) => wanted(row.name))) record(row)
for (const name of examples.filter(wanted)) record(await checkExample(name, tarballs))
if (wanted("starter-app")) record(checkStarter("starter-app", false, tarballs))
if (wanted("starter-ui")) record(checkStarter("starter-ui", true, tarballs))

const table = ["| Project | Install | Build | Test | Run |", "| --- | --- | --- | --- | --- |",
  ...rows.map((row) => `| ${row.name} | ${row.install} | ${row.build} | ${row.test} | ${row.run} |`)].join("\n") + "\n"
run.report(table)
if (reportPath) writeFileSync(resolve(reportPath), table)
process.stdout.write("\n" + table)
process.exitCode = rows.some((row) => Object.values(row).some((cell) => String(cell).includes("FAIL"))) ? 1 : 0
