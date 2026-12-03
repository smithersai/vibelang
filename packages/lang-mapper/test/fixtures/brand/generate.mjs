#!/usr/bin/env node
// Regenerates the brand parity fixtures: every source in vibelangmapper/brand_test.go becomes
// app/src/NN.vibe (or .vibex), and the Go mapper's projection of each becomes goldens/NN.vibe.json in the
// artifacts/plugin-arch/goldens format (typescript/tsc/cmd/vibelang-goldens). Run once; the outputs are committed.
import { spawnSync } from "node:child_process"
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, "../../../../..")
const go = readFileSync(join(root, "typescript/tsc/internal/vibelangmapper/brand_test.go"), "utf8")
const literal = String.raw`"(?:[^"\\]|\\.)*"`
const expr = new RegExp(String.raw`(source|snippet|header)(?::|\s*:=)\s*(${literal}(?:\s*\+\s*${literal})*)(?!\s*\+)`, "g")
const header = []
const sources = []
for (const match of go.matchAll(expr)) {
  const value = [...match[2].matchAll(new RegExp(literal, "g"))].map(m => JSON.parse(m[0])).join("")
  if (match[1] === "header") header.push(value)
  else if (match[1] === "snippet") sources.push(header.at(-1) + value)
  else sources.push(value)
}
for (const body of ["{ throw new Error() }", "try check(n)", "await check(n)"]) sources.push(`brand Bad = number where (n) => ${body}\n`)
// Non-ASCII text exercises the UTF-16 / UTF-8 offset conversion.
sources.push("brand Name = string where (s) => s !== \"é\" // ünïcode 🎉\nconst x = \"🎉\" is Name\n")
const src = join(here, "app/src"), goldens = join(here, "goldens")
rmSync(src, { recursive: true, force: true }); rmSync(goldens, { recursive: true, force: true })
mkdirSync(src, { recursive: true }); mkdirSync(goldens, { recursive: true })
writeFileSync(join(here, "app/package.json"), `{ "name": "app", "private": true }\n`)
const requests = sources.map((text, i) => {
  const name = `${String(i).padStart(2, "0")}${text.includes("<span") ? ".vibex" : ".vibe"}`
  writeFileSync(join(src, name), text)
  return { path: join(src, name), name }
})
const binary = process.env.VIBELANG_GOLDENS_BINARY ?? join(root, ".cache/bin/vibelang-goldens")
spawnSync("go", ["build", "-trimpath", "-o", binary, "./cmd/vibelang-goldens"], { cwd: join(root, "typescript/tsc"), stdio: "inherit" })
const out = spawnSync(binary, [], { input: requests.map(r => JSON.stringify({ path: r.path })).join("\n") + "\n", encoding: "utf8" })
const lines = out.stdout.trim().split("\n")
if (lines.length !== requests.length) throw new Error(`vibelang-goldens answered ${lines.length}/${requests.length}`)
lines.forEach((line, i) => {
  const { path: _path, ...golden } = JSON.parse(line)
  writeFileSync(join(goldens, `${requests[i].name}.json`), `${JSON.stringify(golden)}\n`)
})
console.log(`brand fixtures: ${requests.length} sources, goldens written`)
