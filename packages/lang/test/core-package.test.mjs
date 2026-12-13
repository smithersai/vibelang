// The split of amendment 5: vibelang-lang keeps definition, registry, sha256 and sourcemap, and re-exports the
// scanner, parser, lowerer, position maps and diagnostic text of vibelang-lang-syntax, so every import path of
// design section 10 is unchanged. Still browser-safe: no node: imports, and the only package edge is that link.
import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"
import { test } from "node:test"
import * as core from "vibelang-lang"
import * as coreScan from "vibelang-lang/scan"
import * as syntax from "vibelang-lang-syntax"
import * as syntaxScan from "vibelang-lang-syntax/scan"
import { runs } from "../src/scan.mjs"

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"))

test("vibelang-lang depends only on vibelang-lang-syntax, through a link: edge", () => {
  assert.deepEqual(pkg.dependencies, { "vibelang-lang-syntax": "link:../lang-syntax" })
  assert.deepEqual(pkg.devDependencies, { "fast-check": "4.10.2", vibelang: "0.0.15" })
  assert.deepEqual(Object.keys(pkg.exports), [".", "./codes.json", "./metadata", "./scan", "./scan-gen", "./package.json"])
})

test("the entry re-exports the syntax half by identity and keeps every section-10 export", () => {
  for (const name of Object.keys(syntax)) assert.equal(core[name], syntax[name], name)
  assert.deepEqual(Object.keys(core).sort(), [
    "DefinitionError", "canonicalJson", "compileDefinition", "composeSourceMaps", "decodeMappings", "defineLanguage", "definitionJsonSchema",
    "encodeMappings", "formatDiagnostic", "lower", "offsetAt", "parse", "positionAt", "sha256", "sortDiagnostics", "sourceMap", "toLowered",
    "toSource", "validateDefinition", "validateRegistryField",
    // Additive (feature 2 audit): the definition-source locator that places LK03xx, LK0203 and LK0507.
    "codeOf", "locateKeys",
    // Additive (feature 5 audit): the semver range check moved here from vibelang-lang-skill to free its footprint.
    "satisfies", "declarationScopes", "remapDiagnostic",
  ].sort())
})

test("vibelang-lang/scan is the one scanner of vibelang-lang-syntax, function for function", () => {
  assert.deepEqual(Object.keys(coreScan).sort(), Object.keys(syntaxScan).sort())
  for (const name of Object.keys(syntaxScan)) assert.equal(coreScan[name], syntaxScan[name], name)
  assert.ok(Object.keys(coreScan).includes("runs"))
})

test("browser-safe: the core's modules import only siblings, their JSON tables and vibelang-lang-syntax", () => {
  const src = new URL("../src/", import.meta.url)
  let seen = 0
  for (const file of readdirSync(src).filter((f) => f.endsWith(".mjs"))) {
    const text = readFileSync(new URL(file, src), "utf8")
    for (const r of runs(text).filter((x) => x.kind === "string")) {
      if (!/(?:^|\n)\s*(?:import|export)\b[^\n;]*\bfrom\s*$/.test(text.slice(0, r.start))) continue
      const specifier = JSON.parse(text.slice(r.start, r.end))
      seen++
      assert.match(specifier, /^(\.\/[a-z0-9-]+\.(mjs|json)|vibelang-lang-syntax(\/scan)?)$/, `${file} imports ${specifier}`)
    }
    assert.doesNotMatch(text, /\bimport\s*\(/, `${file} has no dynamic import`)
  }
  assert.ok(seen >= 8, `found ${seen} import specifiers`)
})
