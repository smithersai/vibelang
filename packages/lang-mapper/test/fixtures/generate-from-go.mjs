#!/usr/bin/env node
// Regenerates a pack's parity fixtures from the Go tests: every Go string literal (with its `+` concatenations) in
// the named test files that matches the pack's pattern becomes app/src/NNN.vibe (.vibex when it holds JSX), and
// the Go mapper's projection of each becomes goldens/NNN.vibe.json in the artifacts/plugin-arch/goldens format
// (typescript/tsc/cmd/vibelang-goldens). Run once per pack; the outputs are committed. Usage:
//
//   node test/fixtures/generate-from-go.mjs <pack> [<regex> <test file glob relative to typescript/tsc/internal>...]
//
// With only <pack>, the pattern and globs come from test/fixtures/<pack>/generate.json { "pattern", "globs" }.
import { spawnSync } from "node:child_process"
import { existsSync, globSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, "../../../..")
const [pack, ...args] = process.argv.slice(2)
const saved = pack && !args.length && existsSync(join(here, pack, "generate.json")) ? JSON.parse(readFileSync(join(here, pack, "generate.json"), "utf8")) : undefined
const [pattern, ...globs] = saved ? [saved.pattern, ...saved.globs] : args
if (!pack || !pattern || !globs.length) throw new Error("usage: generate-from-go.mjs <pack> <regex> <glob>...")
const wanted = new RegExp(pattern, "m")
const internal = join(root, "typescript/tsc/internal")
const files = [...new Set(globs.flatMap(g => globSync(g, { cwd: internal })))].sort()

/** Go interpreted string literal text (without quotes) to its value; undefined for escapes JSON lacks. */
const unquote = body => { try { return JSON.parse(`"${body.replace(/\\'/g, "'").replace(/\\x([0-9a-fA-F]{2})/g, "\\u00$1")}"`) } catch { return undefined } }
const literal = String.raw`"((?:[^"\\\n]|\\.)*)"|` + "`([^`]*)`"
const chain = new RegExp(String.raw`(?:${literal})(?:\s*\+\s*(?:${literal}))*`, "g")
const sources = new Set()
for (const file of files) {
  const go = readFileSync(join(internal, file), "utf8")
  for (const match of go.matchAll(chain)) {
    let value = ""
    for (const part of match[0].matchAll(new RegExp(literal, "g"))) {
      const piece = part[2] ?? unquote(part[1])
      if (piece === undefined) { value = undefined; break }
      value += piece
    }
    if (value && wanted.test(value)) sources.add(value.endsWith("\n") ? value : value + "\n")
  }
}
// Hand-written sources for forms the Go tests do not spell: test/fixtures/<pack>/extra.txt, split at `// ----` lines.
const extra = join(here, pack, "extra.txt")
if (existsSync(extra)) for (const text of readFileSync(extra, "utf8").split(/^\/\/ ----.*\n/m)) if (text.trim()) sources.add(text)
const fixtures = join(here, pack), src = join(fixtures, "app/src"), goldens = join(fixtures, "goldens")
rmSync(src, { recursive: true, force: true }); rmSync(goldens, { recursive: true, force: true })
mkdirSync(src, { recursive: true }); mkdirSync(goldens, { recursive: true })
writeFileSync(join(fixtures, "app/package.json"), `{ "name": "app", "private": true }\n`)
const requests = [...sources].map((text, i) => {
  const name = `${String(i).padStart(3, "0")}${/<[A-Za-z][\w.]*[\s/>]/.test(text) && /<\/|\/>/.test(text) ? ".vibex" : ".vibe"}`
  writeFileSync(join(src, name), text)
  return { path: join(src, name), name }
})
const binary = process.env.VIBELANG_GOLDENS_BINARY ?? join(root, ".cache/bin/vibelang-goldens")
if (!existsSync(binary)) spawnSync("go", ["build", "-trimpath", "-o", binary, "./cmd/vibelang-goldens"], { cwd: join(root, "typescript/tsc"), stdio: "inherit" })
const out = spawnSync(binary, [], { input: requests.map(r => JSON.stringify({ path: r.path })).join("\n") + "\n", encoding: "utf8", maxBuffer: 1 << 28 })
const lines = out.stdout.trim().split("\n")
if (lines.length !== requests.length) throw new Error(`vibelang-goldens answered ${lines.length}/${requests.length}`)
lines.forEach((line, i) => {
  const { path: _path, ...golden } = JSON.parse(line)
  writeFileSync(join(goldens, `${requests[i].name}.json`), `${JSON.stringify(golden)}\n`)
})
console.log(`${pack} fixtures: ${requests.length} sources from ${files.length} test files, goldens written`)
