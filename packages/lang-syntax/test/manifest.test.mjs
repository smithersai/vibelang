// The manifest of vibelang-lang-syntax (amendment 5: the syntax half of the kit core, split out of vibelang-lang to
// keep both under the 40 kB footprint limit). Private, zero dependencies, browser-safe.
import assert from "node:assert/strict"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { test } from "node:test"
import { runs } from "../src/scan.mjs"

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"))
const src = new URL("../src/", import.meta.url)
const modules = readdirSync(src).filter((f) => f.endsWith(".mjs")).sort()

test("the manifest is a private, version 0.0.1 ES module package with the repo's engines range", () => {
  assert.equal(pkg.name, "vibelang-lang-syntax")
  assert.equal(pkg.private, true)
  assert.equal(pkg.version, "0.0.1")
  assert.equal(pkg.type, "module")
  assert.equal(pkg.license, "Apache-2.0")
  assert.equal(pkg.engines?.node, "^22.22.3 || >=24.11.1")
})

test("exports are the entry and the scanner, and `files` covers them", () => {
  assert.deepEqual(Object.keys(pkg.exports), [".", "./scan", "./package.json"])
  assert.equal(pkg.exports["."], "./src/index.mjs")
  assert.deepEqual(pkg.exports["./scan"], { types: "./src/scan.d.mts", default: "./src/scan.mjs" })
  for (const target of ["src/index.mjs", "src/scan.mjs", "src/scan.d.mts"]) assert.ok(existsSync(new URL(`../${target}`, import.meta.url)), target)
  assert.deepEqual(pkg.files, ["src"])
})

test("zero dependencies of any kind", () => {
  for (const key of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) assert.equal(pkg[key], undefined, key)
})

test("the closed module set: scan, map, diagnostics, parse, lower and the entry", () => {
  assert.deepEqual(modules, ["diagnostics.mjs", "index.mjs", "lower.mjs", "map.mjs", "parse.mjs", "scan.mjs"])
})

test("browser-safe: every import is a sibling module or its JSON table, never node: or a package", () => {
  let seen = 0
  for (const file of modules) {
    const text = readFileSync(new URL(file, src), "utf8")
    const specifiers = []
    for (const r of runs(text).filter((x) => x.kind === "string")) {
      const lead = text.slice(0, r.start)
      if (/(?:^|\n)\s*(?:import|export)\b[^\n;]*\bfrom\s*$/.test(lead)) specifiers.push(JSON.parse(text.slice(r.start, r.end)))
    }
    seen += specifiers.length
    for (const s of specifiers) assert.match(s, /^\.\/[a-z]+\.(mjs|json)$/, `${file} imports ${s}`)
    assert.doesNotMatch(text, /\bimport\s*\(/, `${file} has no dynamic import`)
  }
  assert.ok(seen >= 12, `found ${seen} import specifiers`)
})

test("the entry exports exactly what vibelang-lang re-exports from it", async () => {
  const entry = await import("../src/index.mjs")
  assert.deepEqual(Object.keys(entry).sort(), ["formatDiagnostic", "lower", "offsetAt", "parse", "positionAt", "sortDiagnostics", "toLowered", "toSource"])
})
