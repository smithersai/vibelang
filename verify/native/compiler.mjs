import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, isAbsolute, join } from "node:path"
import { before } from "node:test"
import { fileURLToPath } from "node:url"

const compiler = process.env.VIBELANG_ARCHIVED_COMPILER
const packages = [
  ["vibelang-runtime", "0.0.16", process.env.VIBELANG_ARCHIVED_RUNTIME],
  ["effect", "4.1.6", process.env.VIBELANG_ARCHIVED_EFFECT]
]

before(() => {
  assert.ok(compiler && isAbsolute(compiler), "set VIBELANG_ARCHIVED_COMPILER as described in verify/README.md")
  for (const [name, version, path] of packages) {
    assert.ok(path && isAbsolute(path), "supply the archived " + name + " directory")
    const pkg = JSON.parse(readFileSync(join(path, "package.json"), "utf8"))
    assert.equal(pkg.name, name)
    assert.equal(pkg.version, version)
  }
  const version = execFileSync(compiler, ["--version"], { encoding: "utf8" })
  assert.match(version, /^VibeLang 0\.0\.16\s/)
})

export function predictions(model) {
  const proof = new URL("../lean/" + model + ".lean", import.meta.url)
  return JSON.parse(execFileSync("lean", ["-DwarningAsError=true", "--run", fileURLToPath(proof)], {
    cwd: new URL(".", proof), encoding: "utf8"
  }))
}

export function project(t) {
  const root = mkdtempSync(join(tmpdir(), "native-vibe-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, "node_modules"))
  for (const [name, , path] of packages) symlinkSync(path, join(root, "node_modules", name), "junction")
  writeFileSync(join(root, "package.json"), '{"type":"module"}')
  const write = (file, source) => {
    const target = join(root, file)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, typeof source === "string" ? source : JSON.stringify(source))
  }
  const build = (...flags) => {
    const result = spawnSync(compiler, ["-p", ".", "--pretty", "false", ...flags],
      { cwd: root, encoding: "utf8", timeout: 60000 })
    assert.ifError(result.error)
    assert.equal(result.signal, null)
    return { status: result.status, output: result.stdout + result.stderr }
  }
  return { root, write, build }
}
