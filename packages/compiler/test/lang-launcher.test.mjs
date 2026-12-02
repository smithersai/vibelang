// The launcher's language-kit words (`vibe skills get vibelang`, `vibe lang`,
// `vibe skills`, `vibe health`, `vibe context`, `vibe explain`). Hermetic: the
// kit is a stub `node_modules/vibelang-lang-cli` written at run time into a
// temporary project, so this file never loads the real kit and needs no kit
// install.
import { strict as assert } from "node:assert"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { test } from "node:test"
import { resolveNativeBinary } from "../binary.mjs"

const launcher = fileURLToPath(new URL("../bin/vibelang", import.meta.url))
const skillPath = fileURLToPath(new URL("../skills/vibelang/SKILL.md", import.meta.url))
const packageVersion = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex")

const STUB_MAIN = `export async function main(argv) {
  process.stdout.write(JSON.stringify(argv) + "\\n")
  return Number(process.env.LANG_LAUNCHER_STUB_EXIT ?? 0)
}
`
const FAKE_NATIVE = `#!/usr/bin/env node
console.log(JSON.stringify({ native: process.argv.slice(2) }))
`

// A temporary project: package.json, a fake native compiler that echoes its
// argv, and (when `kit`) the stub vibelang-lang-cli.
function project({ kit }) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "vibelang-lang-launcher-")))
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "lang-launcher-probe", private: true, type: "module" }))
  const native = join(root, "fake-native")
  writeFileSync(native, FAKE_NATIVE)
  chmodSync(native, 0o755)
  if (kit) {
    const stub = join(root, "node_modules", "vibelang-lang-cli")
    mkdirSync(stub, { recursive: true })
    writeFileSync(join(stub, "package.json"), JSON.stringify({ name: "vibelang-lang-cli", private: true, version: "0.0.0-stub", type: "module", exports: { ".": "./index.mjs" } }))
    writeFileSync(join(stub, "index.mjs"), STUB_MAIN)
  }
  return { root, native, cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

function launch(args, { cwd, native, env = {}, encoding = "utf8" }) {
  const base = { ...process.env }
  delete base.NODE_PATH
  delete base.LANG_LAUNCHER_STUB_EXIT
  Object.assign(base, { VIBELANG_BINARY: native }, env)
  return spawnSync(process.execPath, [launcher, ...args], { cwd, env: base, encoding })
}

test("skills get vibelang prints the packaged skill byte for byte, with and without the kit", () => {
  const skill = readFileSync(skillPath)
  assert.ok(skill.length > 0)
  for (const kit of [false, true]) {
    const p = project({ kit })
    try {
      const result = launch(["skills", "get", "vibelang"], { cwd: p.root, native: p.native, encoding: "buffer" })
      assert.equal(result.status, 0, result.stderr.toString())
      assert.equal(result.stderr.length, 0)
      assert.ok(result.stdout.equals(skill), `kit ${kit}: stdout differs from packages/compiler/skills/vibelang/SKILL.md`)
      assert.equal(sha256(result.stdout), sha256(skill))
    } finally { p.cleanup() }
  }
})

test("skills get vibelang --json names the language, this package's version, the file and its text", () => {
  const p = project({ kit: false })
  try {
    for (const args of [["skills", "get", "vibelang", "--json"], ["skills", "get", "vibelang", "--allow-mismatch", "--json"]]) {
      const result = launch(args, { cwd: p.root, native: p.native })
      assert.equal(result.status, 0, result.stderr)
      assert.deepEqual(JSON.parse(result.stdout), {
        language: "vibelang", version: packageVersion, path: realpathSync(skillPath), text: readFileSync(skillPath, "utf8")
      })
    }
    const unknown = launch(["skills", "get", "vibelang", "--latest"], { cwd: p.root, native: p.native })
    assert.equal(unknown.status, 2)
    assert.equal(unknown.stdout, "")
    assert.equal(unknown.stderr, usage)
  } finally { p.cleanup() }
})

const usage = "Usage: vibelang skills get vibelang [--json] [--allow-mismatch]\n  Prints the skill of this compiler; it always matches, so --allow-mismatch has no effect.\n"

test("skills get vibelang --help lists every option it accepts, --allow-mismatch included", () => {
  const p = project({ kit: false })
  try {
    for (const flag of ["--help", "-h"]) {
      const help = launch(["skills", "get", "vibelang", flag], { cwd: p.root, native: p.native })
      assert.equal(help.status, 0, help.stderr)
      assert.equal(help.stdout, usage)
    }
    const allowed = launch(["skills", "get", "vibelang", "--allow-mismatch"], { cwd: p.root, native: p.native, encoding: "buffer" })
    assert.equal(allowed.status, 0, allowed.stderr.toString())
    assert.ok(allowed.stdout.equals(readFileSync(skillPath)), "--allow-mismatch prints the same bytes")
  } finally { p.cleanup() }
})

test("skills get vibelang prints the launcher's own skill even when the working directory installs a different vibelang", () => {
  // After a compiler bump the checkout's skill and a project's installed vibelang
  // can differ; `vibe skills get vibelang` answers for the compiler that runs.
  const p = project({ kit: true })
  try {
    const own = join(p.root, "node_modules", "vibelang")
    mkdirSync(join(own, "skills", "vibelang"), { recursive: true })
    writeFileSync(join(own, "package.json"), JSON.stringify({ name: "vibelang", version: "0.0.99" }))
    writeFileSync(join(own, "skills", "vibelang", "SKILL.md"), "# a different vibelang\n")
    const result = launch(["skills", "get", "vibelang"], { cwd: p.root, native: p.native, encoding: "buffer" })
    assert.equal(result.status, 0, result.stderr.toString())
    assert.ok(result.stdout.equals(readFileSync(skillPath)), "stdout is the launcher's packaged skill, not the working directory's")
    const json = JSON.parse(launch(["skills", "get", "vibelang", "--json"], { cwd: p.root, native: p.native }).stdout)
    assert.equal(json.version, packageVersion)
    assert.equal(json.path, realpathSync(skillPath))
  } finally { p.cleanup() }
})

const forwarded = [
  [["lang", "check", "x"], ["check", "x"]],
  [["lang"], []],
  [["lang", "--lang", "demo", "build", "--check"], ["--lang", "demo", "build", "--check"]],
  [["skills", "get", "demo"], ["skills", "get", "demo"]],
  [["skills", "get", "demo", "--json"], ["skills", "get", "demo", "--json"]],
  [["skills", "list"], ["skills", "list"]],
  [["skills"], ["skills"]],
  [["health", "--json"], ["health", "--json"]],
  [["context", "--focus", "T"], ["context", "--focus", "T"]],
  [["explain", "LK0101"], ["explain", "LK0101"]]
]

test("each kit-backed word calls vibelang-lang-cli main with the forwarded argv", () => {
  const p = project({ kit: true })
  try {
    for (const [args, expected] of forwarded) {
      const result = launch(args, { cwd: p.root, native: p.native })
      assert.equal(result.status, 0, `${args.join(" ")}: ${result.stderr}`)
      assert.equal(result.stderr, "")
      assert.deepEqual(JSON.parse(result.stdout), expected, args.join(" "))
    }
    // The kit resolves from the working directory, so a subdirectory finds the project's install.
    const nested = join(p.root, "src", "deep")
    mkdirSync(nested, { recursive: true })
    const fromNested = launch(["explain", "LK0101"], { cwd: nested, native: p.native })
    assert.equal(fromNested.status, 0, fromNested.stderr)
    assert.deepEqual(JSON.parse(fromNested.stdout), ["explain", "LK0101"])
    // main's return value is the exit status.
    const failing = launch(["health"], { cwd: p.root, native: p.native, env: { LANG_LAUNCHER_STUB_EXIT: "3" } })
    assert.equal(failing.status, 3)
    assert.deepEqual(JSON.parse(failing.stdout), ["health"])
  } finally { p.cleanup() }
})

test("without the kit each kit-backed word prints the install hint and exits 2", () => {
  const p = project({ kit: false })
  try {
    for (const [args] of forwarded) {
      const result = launch(args, { cwd: p.root, native: p.native })
      assert.equal(result.status, 2, args.join(" "))
      assert.equal(result.stdout, "", `${args.join(" ")} reached the native compiler or printed output`)
      assert.equal(result.stderr, `Install vibelang-lang-cli to use "vibe ${args[0]}".\n`)
    }
  } finally { p.cleanup() }
})

test("every other argument reaches the native compiler even when the kit is installed", () => {
  const p = project({ kit: true })
  try {
    for (const args of [["--version"], ["main.vibe"], ["--noEmit", "main.vibe"], ["-p", "tsconfig.json"],
      ["--pretty", "explain"], ["skill"], ["langs"], ["Health"], ["--lang", "check"]]) {
      const result = launch(args, { cwd: p.root, native: p.native })
      assert.equal(result.status, 0, `${args.join(" ")}: ${result.stderr}`)
      assert.deepEqual(JSON.parse(result.stdout), { native: args }, args.join(" "))
    }
  } finally { p.cleanup() }
})

// The real compiler: VIBELANG_BINARY (CI sets native/vibelang), else what
// binary.mjs resolves beside this package. A checkout without either skips.
const realNative = (() => {
  try {
    const found = resolveNativeBinary()
    return found && existsSync(found) ? found : undefined
  } catch { return undefined }
})()
const noNative = realNative ? false : "no native compiler: set VIBELANG_BINARY or run sh scripts/build-vibelang.sh"

test("--version and a file argument reach the real native compiler", { skip: noNative }, () => {
  const p = project({ kit: true })
  try {
    const version = launch(["--version"], { cwd: p.root, native: realNative })
    assert.equal(version.status, 0, version.stderr)
    assert.match(version.stdout, /^VibeLang \d+\.\d+\.\d+/)
    writeFileSync(join(p.root, "bad.vibe"), 'const x: number = "s"\nexport {}\n')
    const file = launch(["--noEmit", "--pretty", "false", "bad.vibe"], { cwd: p.root, native: realNative })
    assert.equal(file.status, 2)
    assert.match(file.stdout, /^bad\.vibe\(1,7\): error TS2322: /m)
    assert.ok(!existsSync(join(p.root, "bad.js")))
  } finally { p.cleanup() }
})
