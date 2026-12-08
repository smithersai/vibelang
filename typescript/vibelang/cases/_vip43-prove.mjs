// run-seconds: 120
// Shared by the VIP-43 vibelang prove cases: projects in a temporary
// directory, a stand-in LemmaScript 0.6.6 package and Dafny 4.11.0 on PATH,
// and a prove runner whose output names no temporary path: a file in the
// project prints as <project>/<its path there>, wherever the runner and the
// temporary directory are (projectPaths below). The stand-in
// answers lsc info --typed with the Dafny names, writes P.dfy.gen and P.dfy
// with one member per lowered function, and records each lsc regen run in
// .lemmascript/runs.jsonl as LemmaScript does. FAKE_STAGE picks the stage it
// records, FAKE_INFO=reject fails lsc info, FAKE_DROP=<function> loses one of
// that function's obligations and FAKE_FLIP=<function> emits it as the other
// kind of member, for the audit. The stand-in dafny audit reports each
// {:axiom} and assume. The real toolchain proves what the cases print as
// proved.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { isAbsolute, join, relative, resolve, sep } from "node:path"

const lsc = `
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
const args = process.argv.slice(2)
// The functions of a lowering file: the //@ ensures and //@ assert lines of
// each, and whether LemmaScript would emit a Dafny method for it: it has a
// let, a loop or an assert, or calls an impure extern or another method.
function functions(file) {
  const found = []
  const impure = new Set()
  let current
  let extern = false
  let pure = false
  for (const line of readFileSync(file, "utf8").split("\\n")) {
    const declared = /^declare function ([A-Za-z_$][\\w$]*)/.exec(line)
    const started = /^export function ([A-Za-z_$][\\w$]*)/.exec(line)
    if (line === "//@ extern") { extern = true; pure = false; current = undefined; continue }
    if (line === "//@ pure") { pure = true; continue }
    if (declared) { if (extern && !pure) impure.add(declared[1]); extern = false; continue }
    if (started) { current = { name: started[1], ensures: 0, asserts: 0, body: [] }; found.push(current); continue }
    if (!current) continue
    const text = line.trim()
    if (text.startsWith("//@ ensures ")) current.ensures++
    else if (text.startsWith("//@ assert ")) current.asserts++
    else if (!text.startsWith("//")) current.body.push(text)
  }
  const calls = (fn, name) => fn.body.some((text) => new RegExp("(^|[^\\\\w$.])" + name.replace("$", "\\\\$") + "\\\\(").test(text))
  for (const fn of found) fn.method = fn.asserts > 0 || fn.body.some((text) => /^(let |while\\b|for\\b)/.test(text)) || [...impure].some((name) => calls(fn, name))
  for (let changed = true; changed;) {
    changed = false
    for (const fn of found) {
      if (!fn.method && found.some((other) => other.method && other !== fn && calls(fn, other.name))) { fn.method = changed = true }
    }
  }
  return found
}
function dafny(file) {
  const lines = []
  for (const fn of functions(file)) {
    let { ensures, asserts } = fn
    if (process.env.FAKE_DROP === fn.name) ensures > 0 ? ensures-- : asserts--
    const method = process.env.FAKE_FLIP === fn.name ? !fn.method : fn.method
    if (method) {
      lines.push("method " + fn.name + "() returns (res: int)")
      for (let i = 0; i < ensures; i++) lines.push("  ensures true")
      lines.push("{")
      for (let i = 0; i < asserts; i++) lines.push("  assert true;")
      lines.push("}", "")
    } else {
      lines.push("function " + fn.name + "(): int", "{", "  0", "}", "")
      if (ensures > 0) {
        lines.push("lemma " + fn.name + "_ensures()")
        for (let i = 0; i < ensures; i++) lines.push("  ensures true")
        lines.push("{", "}", "")
      }
    }
  }
  return lines.join("\\n")
}
if (args[0] === "info" && args[1] === "--typed") {
  if (process.env.FAKE_INFO === "reject") { console.error("error: unsupported statement in " + args[2]); process.exit(1) }
  const fns = functions(args[2])
  console.log(JSON.stringify({ schema: 1, lemmascript: "0.6.6", file: args[2], functions: fns.map((fn) => ({ name: fn.name, isPure: !fn.method })), dafny: { emittedNames: Object.fromEntries(fns.map((fn) => [fn.name, fn.name])) } }, null, 2))
  process.exit(0)
}
const [command, backend, file] = args
if (command !== "regen" || backend !== "--backend=dafny") process.exit(2)
const stage = process.env.FAKE_STAGE ?? "ok"
const dfy = file.replace(/\\.ts$/, ".dfy")
const generated = dafny(file)
// As lsc regen does: the generation goes to P.dfy.gen, and to P.dfy unless
// P.dfy holds hand-written additions to the previous generation.
if (!existsSync(dfy) || !existsSync(dfy + ".gen") || readFileSync(dfy, "utf8") === readFileSync(dfy + ".gen", "utf8")) writeFileSync(dfy, generated)
writeFileSync(dfy + ".gen", generated)
const members = readFileSync(dfy, "utf8").split("\\n")
const failing = members.findIndex((line) => line.startsWith("method ")) + 2
// As Dafny 4 does: the error stands at the return path, here the line of the
// method's closing brace, and a Related location line names the ensures.
const returns = members.findIndex((line, i) => i >= failing && line === "}") + 1
if (stage === "verify") console.log(dfy + "(" + returns + ",0): Error: a postcondition could not be proved on this return path\\n" + dfy + "(" + failing + ",10): Related location: this is the postcondition that could not be proved")
if (stage === "resolve") console.log(dfy + "(2,3): Error: unresolved identifier: helper")
mkdirSync(".lemmascript", { recursive: true })
appendFileSync(".lemmascript/runs.jsonl", JSON.stringify({ v: 1, cmd: "regen", file, stage, partial: false, failed: stage === "verify" ? ["total"] : [] }) + "\\n")
process.exit(stage === "ok" ? 0 : 1)
`

// The stand-in Dafny: its release, and for dafny audit one warning per
// {:axiom} attribute and assume statement of the file, as Dafny reports them.
const dafny = `#!/bin/sh
if [ "$1" = "audit" ]; then
  grep -n -E '\\{:axiom\\}|^[[:space:]]*assume ' "$2" | while IFS=: read -r line text; do
    echo "$2($line,1): Warning: this declaration or statement is an assumption: $(echo "$text" | sed 's/^ *//')"
  done
  exit 0
fi
echo 4.11.0+0000000
`

// vibelang prove prints a diagnostic's file as tsc does, relative to the
// directory the command runs in. That spelling depends on the machine: it is
// ../../../../../tmp/<case>/vip43-prove-x/checked/main.vibe when the runner
// and the temporary directory share a parent, as under harness.mjs
// --isolated, and a climb to the root when they share none. projectPaths
// resolves each printed file against cwd, the directory the command ran in,
// and prints one inside the project as <project>/<its path there>. It asks
// the file system when the names alone do not place the file, so a temporary
// directory behind a symbolic link (/var on macOS) is the same project. A
// file outside the project keeps the spelling the command printed: a
// diagnostic never moves into the project by its name. Line, column,
// category, code and message are untouched.
const located = /^(.+?)(?=\(\d+,\d+\): (?:error|warning|message|suggestion) )/
function within(directory, file) {
  const path = relative(directory, file)
  return path === "" || path === ".." || path.startsWith(".." + sep) || isAbsolute(path) ? undefined : path
}
function physical(file) {
  try { return realpathSync(file) } catch { return undefined }
}
export function projectPaths(text, cwd, project) {
  const actualProject = physical(project)
  return text.split("\n").map((line) => {
    const printed = located.exec(line)?.[1]
    if (printed === undefined) return line
    const file = resolve(cwd, printed)
    let path = within(project, file)
    if (path === undefined && actualProject !== undefined) {
      const actual = physical(file)
      if (actual !== undefined) path = within(actualProject, actual)
    }
    return path === undefined ? line : "<project>/" + path.split(sep).join("/") + line.slice(printed.length)
  }).join("\n")
}

export function proveWorkspace(here) {
  const work = mkdtempSync(join(tmpdir(), "vip43-prove-"))
  const tools = join(work, "bin")
  mkdirSync(tools)
  writeFileSync(join(tools, "dafny"), dafny)
  chmodSync(join(tools, "dafny"), 0o755)
  function project(name, sources, { lemmascript = true, config = ["tsconfig.json", "package.json"] } = {}) {
    const dir = join(work, name)
    mkdirSync(dir)
    for (const file of config) cpSync(join(here, file), join(dir, file))
    mkdirSync(join(dir, "node_modules"))
    for (const pkg of ["effect", "vibelang-runtime"]) symlinkSync(join(here, "node_modules", pkg), join(dir, "node_modules", pkg))
    for (const [file, text] of Object.entries(sources)) writeFileSync(join(dir, file), text)
    if (lemmascript) {
      const pkg = join(dir, "node_modules", "lemmascript")
      mkdirSync(pkg)
      writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "lemmascript", version: "0.6.6", bin: { lsc: "lsc.mjs" } }))
      writeFileSync(join(pkg, "lsc.mjs"), lsc)
    }
    return dir
  }
  function prove(dir, args = [], env = {}) {
    // The command runs in the runner's directory. PWD names it as cwd does,
    // so the command, which trusts a PWD that names its directory, computes
    // its relative paths from the directory projectPaths resolves them in.
    const cwd = process.cwd()
    const r = spawnSync(process.env.VIBELANG_BINARY, ["prove", "-p", dir, ...args], {
      encoding: "utf8", timeout: 60000, cwd,
      env: { ...process.env, PWD: cwd, PATH: tools + ":" + process.env.PATH, ...env },
    })
    assert.ifError(r.error)
    return { status: r.status, text: projectPaths(r.stdout + r.stderr, cwd, dir).split(dir).join("<project>").split(work).join("<work>") }
  }
  return { project, prove, cleanup: () => rmSync(work, { recursive: true, force: true }) }
}

// The cases of rules 4312 and 4313. Step 1 of vibelang prove reports those
// two rules and the ordinary compile does not, so the harness first compiles
// the case's sources without an error, and this then prints each error that
// vibelang prove reports for the same sources, as file(line,column): error
// code. No toolchain is installed: the command must stop at step 1.
export function proveStepOne(here) {
  const { project, prove, cleanup } = proveWorkspace(here)
  try {
    const sources = {}
    for (const file of readdirSync(here)) {
      if (/\.(vibe|vibex|ts)$/.test(file) && !file.endsWith(".d.ts")) sources[file] = readFileSync(join(here, file), "utf8")
    }
    const r = prove(project("checked", sources, { lemmascript: false }))
    assert.equal(r.status, 1, r.text)
    assert.doesNotMatch(r.text, /EK4316/, "vibelang prove went past step 1:\n" + r.text)
    const errors = []
    for (const line of r.text.split("\n")) {
      const found = /^(?:<project>\/)?([^\s(]+)\((\d+),(\d+)\): error ([A-Z]+\d+):/.exec(line)
      if (found) errors.push(found[1] + "(" + found[2] + "," + found[3] + "): error " + found[4])
    }
    assert.notEqual(errors.length, 0, r.text)
    console.log(errors.join("\n"))
  } finally {
    cleanup()
  }
}
