#!/usr/bin/env node
// Regenerates a pack's parity fixtures from Go test sources: every `source`/`src`/`input` string literal (and
// concatenation, or raw string) in the named vibelangmapper or parser test files becomes
// test/fixtures/<pack>/app/src/NNN.vibe (.vibex when it holds JSX), and the Go mapper's projection of each becomes
// goldens/NNN.vibe.json (typescript/tsc/cmd/vibelang-goldens). Run once; the outputs are committed.
//
//   node test/fixtures/generate-go.mjs data internal/vibelangmapper/data_test.go internal/parser/vibelang_data_*_test.go
//
// VIBELANG_GOLDENS_BINARY names a built vibelang-goldens; otherwise it is built into .cache/bin.
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, "../../../..")
const args = process.argv.slice(2)
const grepAt = args.indexOf("--grep")
const grep = grepAt >= 0 ? new RegExp(args.splice(grepAt, 2)[1]) : undefined
const [pack, ...files] = args
if (!pack || !files.length) throw new Error("usage: generate-go.mjs <pack> <go test files under typescript/tsc>...")
const quoted = String.raw`"(?:[^"\\\n]|\\.)*"`, raw = "`[^`]*`"
const literal = `(?:${quoted}|${raw})`
// With --grep RE, every literal (or concatenation) matching RE is a source; else the ones named source, src, ...
const expr = grep ? new RegExp(String.raw`()(${literal}(?:\s*\+\s*${literal})*)(?!\s*\+)`, "g")
  : new RegExp(String.raw`\b(source|src|input|text|code)(?::|\s*:?=)\s*(${literal}(?:\s*\+\s*${literal})*)(?!\s*\+)`, "g")
const value = text => [...text.matchAll(new RegExp(literal, "g"))].map(m => m[0][0] === "`" ? m[0].slice(1, -1) : JSON.parse(m[0])).join("")
const seen = new Set(), sources = []
for (const file of files) {
  const go = readFileSync(join(root, "typescript/tsc", file), "utf8")
  for (const match of go.matchAll(expr)) {
    let text
    try { text = value(match[2]) } catch { continue }
    if (text.length < 4 || seen.has(text) || grep && (!grep.test(text) || /%[+#]?[vqsdwT]/.test(text) || /^[A-Z][a-z]+ [a-z]+ [a-z]+/.test(text) || !/[(){}=;]/.test(text))) continue
    seen.add(text)
    sources.push(text)
  }
}
const extra = join(here, pack, "extra.json")
if (existsSync(extra)) for (const text of JSON.parse(readFileSync(extra, "utf8"))) if (!seen.has(text)) { seen.add(text); sources.push(text) }
const dir = join(here, pack), src = join(dir, "app/src"), goldens = join(dir, "goldens")
rmSync(src, { recursive: true, force: true }); rmSync(goldens, { recursive: true, force: true })
mkdirSync(src, { recursive: true }); mkdirSync(goldens, { recursive: true })
writeFileSync(join(dir, "app/package.json"), `{ "name": "app", "private": true }\n`)
const requests = sources.map((text, i) => {
  const name = `${String(i).padStart(3, "0")}${/<[A-Za-z][\w.]*[\s/>]/.test(text) && /<\/|\/>/.test(text) ? ".vibex" : ".vibe"}`
  writeFileSync(join(src, name), text)
  return { path: join(src, name), name }
})
let binary = process.env.VIBELANG_GOLDENS_BINARY
if (!binary) {
  binary = join(root, ".cache/bin/vibelang-goldens")
  spawnSync("go", ["build", "-trimpath", "-o", binary, "./cmd/vibelang-goldens"], { cwd: join(root, "typescript/tsc"), stdio: "inherit" })
}
const out = spawnSync(binary, [], { input: requests.map(r => JSON.stringify({ path: r.path })).join("\n") + "\n", encoding: "utf8", maxBuffer: 1 << 28 })
const lines = out.stdout.trim().split("\n")
if (lines.length !== requests.length) throw new Error(`vibelang-goldens answered ${lines.length}/${requests.length}`)
lines.forEach((line, i) => {
  const { path: _path, ...golden } = JSON.parse(line)
  writeFileSync(join(goldens, `${requests[i].name}.json`), `${JSON.stringify(golden)}\n`)
})
console.log(`${pack} fixtures: ${requests.length} sources, goldens written`)
