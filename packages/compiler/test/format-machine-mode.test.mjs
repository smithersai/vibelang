import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { test } from "node:test"

// VIP-82 section 4, guarantee 5: vibe format --mode=machine and --mode=human
// convert through the compiler's converter, and the formatter accepts a file
// in either form without changing its spelling.
const built = fileURLToPath(new URL("../../../typescript/built/local/tsc", import.meta.url))
const binary = process.env.VIBELANG_BINARY || [fileURLToPath(new URL("../native/vibelang", import.meta.url)), built].find(existsSync)
const skip = binary ? false : "needs the native compiler: set VIBELANG_BINARY or build typescript/built/local/tsc"
const packageDir = fileURLToPath(new URL("..", import.meta.url)).replace(/[/\\]$/, "")
const launcher = join(packageDir, "bin", "vibelang")

const human = `export effect function greet(id: string) {
  uninterruptible {
    return id
  }
}

export effect function* ticks(n: number) {
  for (let i = 0; i < n; i++) {
    yield i
  }
}
`
const machine = `export ef greet(id:string){
 unint{
  return id
 }
}

export ef* ticks(n:number){
 for(let i=0;i < n;i++){
  yield i
 }
}
`

function project(action) {
  const dir = mkdtempSync(join(tmpdir(), "vibe-format-machine-"))
  mkdirSync(join(dir, ".jj"))
  try { action(dir) } finally { rmSync(dir, { recursive: true, force: true }) }
}
const format = (dir, args) => spawnSync(process.execPath, [launcher, "format", ...args], {
  cwd: dir, encoding: "utf8", env: { ...process.env, VIBELANG_BINARY: binary, VIBELANG_DISABLE_CACHE: "1" },
})

test("format --mode=machine writes the machine form and --check accepts only it", { skip }, () => project(dir => {
  writeFileSync(join(dir, "main.vibe"), human)
  const stale = format(dir, ["--mode=machine", "--check", "main.vibe"])
  assert.equal(stale.status, 1, stale.stderr)
  assert.match(stale.stderr, /main\.vibe: needs formatting/)
  assert.equal(readFileSync(join(dir, "main.vibe"), "utf8"), human)
  const written = format(dir, ["--mode=machine", "--write", "main.vibe"])
  assert.equal(written.status, 0, written.stderr)
  assert.equal(readFileSync(join(dir, "main.vibe"), "utf8"), machine)
  const clean = format(dir, ["--mode=machine", "--check", "main.vibe"])
  assert.equal(clean.status, 0, clean.stderr)
}))

test("format --mode=human restores the long forms of a machine file", { skip }, () => project(dir => {
  writeFileSync(join(dir, "main.vibe"), machine)
  const written = format(dir, ["--mode=human", "--write", "main.vibe"])
  assert.equal(written.status, 0, written.stderr)
  const text = readFileSync(join(dir, "main.vibe"), "utf8")
  for (const form of ["export effect function greet(", "export effect function* ticks(", "uninterruptible {"]) assert.ok(text.includes(form), text)
  assert.doesNotMatch(text, /\b(?:ef|unint)\b/)
  // dprint owns the human layout here: it may drop the braces of a
  // one-statement body and move line breaks, so the machine form of its
  // output is the same program, not always the same bytes. vibe convert,
  // whose human layout keeps every line, returns the same bytes.
  const back = format(dir, ["--mode=machine", "--write", "main.vibe"])
  assert.equal(back.status, 0, back.stderr)
  const again = readFileSync(join(dir, "main.vibe"), "utf8")
  for (const form of ["export ef greet(", "export ef* ticks(", "unint{"]) assert.ok(again.includes(form), again)
  assert.doesNotMatch(again, /effect function|uninterruptible/)
  assert.equal(format(dir, ["--mode=machine", "--check", "main.vibe"]).status, 0)
}))

test("vibe convert returns the machine file byte for byte through the human form", { skip }, () => {
  const convert = (to, input) => {
    const run = spawnSync(binary, ["convert", "--to=" + to, "--stdin-filepath", "main.vibe"], { input, encoding: "utf8" })
    assert.equal(run.status, 0, run.stderr)
    return run.stdout
  }
  assert.equal(convert("machine", human), machine)
  // The machine form keeps every line, so the formatted human file comes back too.
  assert.equal(convert("human", machine), human)
  const expanded = convert("human", machine)
  assert.equal(convert("machine", expanded), machine)
  assert.equal(convert("human", expanded), expanded)
})

test("format without a mode keeps the spelling of a machine file", { skip }, () => project(dir => {
  writeFileSync(join(dir, "main.vibe"), machine)
  const written = format(dir, ["--write", "main.vibe"])
  assert.equal(written.status, 0, written.stderr)
  const text = readFileSync(join(dir, "main.vibe"), "utf8")
  for (const form of ["export ef greet(", "export ef* ticks(", "unint {"]) assert.ok(text.includes(form), text)
  assert.doesNotMatch(text, /effect function|uninterruptible/)
  const clean = format(dir, ["--check", "main.vibe"])
  assert.equal(clean.status, 0, clean.stderr)
}))

test("format rejects an unknown mode", () => project(dir => {
  writeFileSync(join(dir, "main.vibe"), human)
  const result = format(dir, ["--mode=compact", "main.vibe"])
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /invalid --mode "compact"; use human or machine/)
}))

// Without the native compiler --mode=human cannot convert, and must say so
// rather than run dprint over a machine file and report success. The package
// is copied beside a node_modules that lacks the platform compiler, so no
// binary resolves whatever this checkout has installed.
test("format --mode=human fails without the native compiler", () => project(dir => {
  const pkg = join(dir, "pkg")
  mkdirSync(join(pkg, "node_modules"), { recursive: true })
  cpSync(packageDir, pkg, { recursive: true, filter: source => !/[/\\](?:node_modules|native|test)(?:[/\\]|$)/.test(source.slice(packageDir.length)) })
  // The dependencies are in the package's node_modules or, hoisted, in an
  // ancestor's: link each from the nearest directory that has it.
  for (let at = packageDir; ; at = dirname(at)) {
    const modules = join(at, "node_modules")
    for (const entry of existsSync(modules) ? readdirSync(modules) : []) {
      if (/^(?:vibelang-|@smthrs$|\.)/.test(entry) || existsSync(join(pkg, "node_modules", entry))) continue
      symlinkSync(join(modules, entry), join(pkg, "node_modules", entry))
    }
    if (dirname(at) === at) break
  }
  writeFileSync(join(dir, "main.vibe"), machine)
  const env = { ...process.env, VIBELANG_DISABLE_CACHE: "1" }
  delete env.VIBELANG_BINARY
  for (const flag of ["--write", "--check"]) {
    const result = spawnSync(process.execPath, [join(pkg, "bin", "vibelang"), "format", "--mode=human", flag, "main.vibe"], { cwd: dir, encoding: "utf8", env })
    assert.notEqual(result.status, 0, result.stdout)
    assert.match(result.stderr, /cannot find vibelang native binary for --mode=human/)
    assert.equal(readFileSync(join(dir, "main.vibe"), "utf8"), machine)
  }
}))
