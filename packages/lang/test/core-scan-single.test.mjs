// D26: no kit source other than scan.mjs classifies characters as code or not code.
import assert from "node:assert/strict"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const packages = fileURLToPath(new URL("../../", import.meta.url))
const kit = ["lang", "lang-syntax", "lang-code", "lang-ontology", "lang-cli", "lang-dev", "lang-grammar", "lang-editor", "lang-skill", "lang-agent", "lang-pages", "lang-quality"]
function sources(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (["node_modules", "test", "tests", "dist", "fixtures", "cases", "corpus"].includes(name) || name.startsWith(".")) continue
    const path = join(dir, name)
    if (statSync(path).isDirectory()) sources(path, out)
    else if (/\.(mjs|js|ts|mts)$/.test(name) && !name.endsWith(".d.mts")) out.push(path)
  }
  return out
}
// Comment delimiters written as string literals, and regular expressions that match comment or string syntax.
const CLASSIFIERS = [/(["'`])\/\*\1/, /(["'`])\*\/\1/, /\/[^/\n]*\\\/\\\/[^/\n]*\//, /\/[^/\n]*\\\/\\\*[^/\n]*\//, /\/"\(\?:\\\\\.\|\[\^"/, /\[\^"\\\\\]\*"/]

test("no kit source file other than scan.mjs contains a comment or string classifier", () => {
  const files = kit.flatMap((p) => sources(join(packages, p)))
  assert.ok(files.length >= 10, "kit sources were found")
  const offenders = []
  for (const file of files) {
    if (file.endsWith(join("lang-syntax", "src", "scan.mjs"))) continue
    const text = readFileSync(file, "utf8")
    for (const re of CLASSIFIERS) if (re.test(text)) offenders.push(`${file.slice(packages.length)} matches ${re}`)
  }
  assert.deepEqual(offenders, [])
})

test("the check itself recognises a classifier", () => {
  assert.ok(CLASSIFIERS.some((re) => re.test(`if (text.startsWith("/*", i)) skip()`)))
  assert.ok(CLASSIFIERS.some((re) => re.test(String.raw`const lineComment = /\/\/.*$/`)))
})
