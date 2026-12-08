// The VIP-43 prove cases print a file of their temporary project by its path
// in the project, wherever the runner and the temporary directory are
// (projectPaths in cases/_vip43-prove.mjs). vibelang prove prints a file
// relative to the directory it runs in, so the spelling it prints follows the
// machine: the 14 cases that print a location passed on a machine whose
// temporary directory shares no parent with the checkout and failed under
// harness.mjs --isolated on Linux, where both sit in one scratch directory.
//
//   node --test typescript/vibelang/vip43-prove-paths.test.mjs
//
// No compiler runs here. A stand-in command prints locations as vibelang
// prove does, from its working directory as Go's os.Getwd names it, and the
// case helper runs it under each layout a runner meets. The negative controls
// are files outside the project, which must keep the printed spelling.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"
import { projectPaths } from "./cases/_vip43-prove.mjs"

const helper = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), "cases/_vip43-prove.mjs")).href

// One scratch directory per test, named physically, and removed after it.
function scratch(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vip43-prove-paths-")))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  return root
}
function write(file, text = "") {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
  return file
}

test("a project file printed relative to the runner's directory is named by its path in the project", (t) => {
  const root = scratch(t)
  // harness.mjs --isolated: the case copy and its TMPDIR share the scratch directory.
  const cwd = path.join(root, "repo/typescript/vibelang/cases/vip43-ek4312-bracket-search")
  const project = path.join(root, "tmp/vip43-ek4312-bracket-search/vip43-prove-TW3aZw/checked")
  fs.mkdirSync(cwd, { recursive: true })
  write(path.join(project, "main.vibe"))
  write(path.join(project, "src/deep/helper.vibe"))
  const printed = (file) => path.relative(cwd, file)
  // The first line is the spelling the failing targets printed in pull request checks.
  assert.equal(printed(path.join(project, "main.vibe")),
    "../../../../../tmp/vip43-ek4312-bracket-search/vip43-prove-TW3aZw/checked/main.vibe")
  const text = [
    printed(path.join(project, "main.vibe")) + "(5,27): error EK4312: A verified function compares primitives.",
    printed(path.join(project, "src/deep/helper.vibe")) + "(12,7): warning EK4313: reached (see main.vibe(5,27): error EK4312)",
    "failed  total  main.vibe:11",
    "0 proved, 2 not proved, 0 trusted.",
    "error TS5083: Cannot read file '" + path.join(project, "tsconfig.json") + "'.",
    "",
  ].join("\n")
  assert.equal(projectPaths(text, cwd, project), [
    "<project>/main.vibe(5,27): error EK4312: A verified function compares primitives.",
    "<project>/src/deep/helper.vibe(12,7): warning EK4313: reached (see main.vibe(5,27): error EK4312)",
    "failed  total  main.vibe:11",
    "0 proved, 2 not proved, 0 trusted.",
    "error TS5083: Cannot read file '" + path.join(project, "tsconfig.json") + "'.",
    "",
  ].join("\n"))
})

test("a file outside the project keeps the spelling the command printed", (t) => {
  const root = scratch(t)
  const cwd = path.join(root, "repo/cases/located")
  const work = path.join(root, "tmp/located/vip43-prove-x")
  const project = path.join(work, "checked")
  write(path.join(project, "main.vibe"))
  const outside = [
    // The case's own source: the same name as the project's file, in the runner's directory.
    write(path.join(cwd, "main.vibe")),
    // Beside the project, under the same temporary directory.
    write(path.join(work, "other/main.vibe")),
    // A directory whose name starts with the project's.
    write(path.join(work, "checked-2/main.vibe")),
    // The project directory's parent and a file that does not exist.
    path.join(work, "tsconfig.base.json"),
    path.join(root, "missing/main.vibe"),
  ]
  for (const file of outside) {
    const line = path.relative(cwd, file) + "(1,1): error EK4313: outside"
    assert.equal(projectPaths(line, cwd, project), line)
    assert.equal(projectPaths(file + "(1,1): error EK4313: outside", cwd, project), file + "(1,1): error EK4313: outside")
  }
  // A project that does not exist names no file.
  const line = "../../tmp/located/vip43-prove-x/checked/main.vibe(1,1): error EK4312: gone"
  assert.equal(projectPaths(line, cwd, path.join(root, "absent/checked")), line)
})

test("a project behind a symbolic link is the same project under either name", (t) => {
  const root = scratch(t)
  const cwd = path.join(root, "repo/cases/located")
  fs.mkdirSync(cwd, { recursive: true })
  const actual = path.join(root, "private/tmp/vip43-prove-x/checked")
  write(path.join(actual, "main.vibe"))
  write(path.join(root, "private/tmp/vip43-prove-x/other/main.vibe"))
  // As /var names /private/var on macOS.
  fs.symlinkSync(path.join(root, "private/tmp"), path.join(root, "tmp"))
  const named = path.join(root, "tmp/vip43-prove-x/checked")
  const message = "(14,20): error EK4315: total is not proved: a postcondition could not be proved on this return path"
  for (const [project, printedFrom] of [[named, actual], [actual, named], [named, named]]) {
    assert.equal(projectPaths(path.relative(cwd, path.join(printedFrom, "main.vibe")) + message, cwd, project),
      "<project>/main.vibe" + message)
    const beside = path.relative(cwd, path.join(printedFrom, "../other/main.vibe")) + message
    assert.equal(projectPaths(beside, cwd, project), beside)
  }
})

// Stands in for vibelang prove -p <project>. It prints one location in the
// project and one beside it, each relative to its working directory. Go's
// os.Getwd returns $PWD when that names the working directory and asks the
// system otherwise; this does the same.
const command = `#!${process.execPath}
const fs = require("node:fs"), path = require("node:path")
const project = process.argv[process.argv.indexOf("-p") + 1]
let cwd = process.cwd()
try {
  const named = process.env.PWD, a = fs.statSync(named), b = fs.statSync(".")
  if (path.isAbsolute(named) && a.dev === b.dev && a.ino === b.ino) cwd = named
} catch {}
console.log(path.relative(cwd, path.join(project, "main.vibe")) + "(5,27): error EK4312: in the project")
console.log(path.relative(cwd, path.join(project, "../outside/main.vibe")) + "(1,1): error EK4313: beside the project")
process.exit(1)
`
// What a case's run.mjs does with the helper, printing what prove returned.
const runner = `
import fs from "node:fs"
import path from "node:path"
import { proveWorkspace } from ${JSON.stringify(helper)}
const { project, prove, cleanup } = proveWorkspace(process.argv[2])
try {
  const dir = project("checked", { "main.vibe": "" }, { lemmascript: false, config: [] })
  fs.mkdirSync(path.join(dir, "../outside"))
  fs.writeFileSync(path.join(dir, "../outside/main.vibe"), "")
  console.log(JSON.stringify(prove(dir)))
} finally {
  cleanup()
}
`

// Runs the helper in cwd with TMPDIR set, as harness.mjs runs a case's run.mjs.
function proveUnder(root, cwd, temporary, env = {}) {
  const binary = write(path.join(root, "bin/vibelang"), command)
  fs.chmodSync(binary, 0o755)
  const script = write(path.join(root, "run.mjs"), runner)
  fs.mkdirSync(temporary, { recursive: true })
  const ran = spawnSync(process.execPath, [script, root], {
    cwd, encoding: "utf8", timeout: 60_000,
    env: { ...process.env, VIBELANG_BINARY: binary, TMPDIR: temporary, TMP: temporary, TEMP: temporary, ...env },
  })
  assert.equal(ran.status, 0, ran.stdout + ran.stderr)
  return JSON.parse(ran.stdout)
}
function assertProjectAndOutside(result) {
  assert.equal(result.status, 1)
  const [inside, outside, rest] = result.text.split("\n")
  assert.equal(inside, "<project>/main.vibe(5,27): error EK4312: in the project")
  assert.match(outside, /(^|\/)outside\/main\.vibe\(1,1\): error EK4313: beside the project$/)
  assert.doesNotMatch(outside, /<project>/)
  assert.equal(rest, "")
}

test("the helper names project files the same way under each runner layout", async (t) => {
  await t.test("runner and temporary directory in one scratch directory (harness.mjs --isolated)", (t) => {
    const root = scratch(t)
    const cwd = path.join(root, "work/repo/typescript/vibelang/cases/located")
    fs.mkdirSync(cwd, { recursive: true })
    assertProjectAndOutside(proveUnder(root, cwd, path.join(root, "work/tmp/located")))
  })
  await t.test("temporary directory inside the runner's directory", (t) => {
    const root = scratch(t)
    const cwd = path.join(root, "checkout/cases/located")
    fs.mkdirSync(cwd, { recursive: true })
    assertProjectAndOutside(proveUnder(root, cwd, path.join(cwd, ".tmp")))
  })
  await t.test("runner's directory away from the temporary directory (a plain checkout)", (t) => {
    const root = scratch(t)
    // This file's directory is read, never written: the helper writes under TMPDIR only.
    assertProjectAndOutside(proveUnder(root, path.dirname(fileURLToPath(import.meta.url)), path.join(root, "tmp")))
  })
  await t.test("temporary directory named through a symbolic link", (t) => {
    const root = scratch(t)
    const cwd = path.join(root, "repo/cases/located")
    fs.mkdirSync(cwd, { recursive: true })
    fs.mkdirSync(path.join(root, "private/tmp"), { recursive: true })
    fs.symlinkSync(path.join(root, "private/tmp"), path.join(root, "tmp"))
    assertProjectAndOutside(proveUnder(root, cwd, path.join(root, "tmp/located")))
  })
  await t.test("runner's directory entered through a symbolic link, with PWD naming the link", (t) => {
    const root = scratch(t)
    const cwd = path.join(root, "repo/typescript/vibelang/cases/located")
    fs.mkdirSync(cwd, { recursive: true })
    const link = path.join(root, "located")
    fs.symlinkSync(cwd, link)
    // From the link, the command's relative path would climb one directory, not five.
    assertProjectAndOutside(proveUnder(root, link, path.join(root, "tmp/located"), { PWD: link }))
  })
})
