#!/usr/bin/env node
// Run: node count.mjs [--write]
// Counts the tokens of the 30 reference pairs and prints the docs table and
// sentences. Without --write it exits 1 when results.json differs from the
// fresh count; --write rewrites results.json.
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { measure, statements, tableHeader, tableRows, tokenizer } from "./pairs.mjs"

const args = process.argv.slice(2)
if (args.some((arg) => arg !== "--write")) {
  console.error("usage: node count.mjs [--write]")
  process.exit(2)
}

const file = new URL("results.json", import.meta.url)
const results = measure(tokenizer(import.meta.url))
const text = JSON.stringify(results, null, 2) + "\n"

console.log([...tableHeader, ...tableRows(results), "", ...statements(results)].join("\n"))

if (args.includes("--write")) {
  writeFileSync(file, text)
  console.error("reference-tokens: wrote results.json")
} else if (!existsSync(file) || readFileSync(file, "utf8") !== text) {
  console.error("reference-tokens: results.json differs from the fresh count; run node count.mjs --write")
  process.exit(1)
} else {
  console.error("reference-tokens: results.json matches the fresh count")
}
