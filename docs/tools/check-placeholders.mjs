// Fail when a page still holds an unfilled template token such as @@FUZZ_SUMMARY@@.
// Usage: node docs/tools/check-placeholders.mjs <dir-or-file>...
// The site's postbuild runs it on dist/public; docs:check runs it on the page sources.
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative } from "node:path"
import { fileURLToPath } from "node:url"

export const PLACEHOLDER = /@@[A-Z][A-Z0-9_]*@@/g
const PAGE = /\.(html|md|mdx)$/

/** Returns one "file:line: token" entry per placeholder in the text. */
export function findPlaceholders(text, name) {
  const found = []
  text.split("\n").forEach((line, i) => {
    for (const match of line.matchAll(PLACEHOLDER)) found.push(`${name}:${i + 1}: ${match[0]}`)
  })
  return found
}

function pages(path) {
  if (!statSync(path).isDirectory()) return [path]
  return readdirSync(path, { withFileTypes: true }).flatMap(entry =>
    entry.name === "node_modules" ? [] :
    entry.isDirectory() ? pages(join(path, entry.name)) :
    PAGE.test(entry.name) ? [join(path, entry.name)] : [])
}

/** Scans every page under the given roots and returns the placeholders found. */
export function checkPlaceholders(roots) {
  return roots.flatMap(root => pages(root).flatMap(file =>
    findPlaceholders(readFileSync(file, "utf8"), relative(process.cwd(), file) || file)))
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const roots = process.argv.slice(2)
  if (roots.length === 0) {
    console.error("usage: check-placeholders.mjs <dir-or-file>...")
    process.exit(2)
  }
  const found = checkPlaceholders(roots)
  for (const entry of found) console.error(`unfilled placeholder ${entry}`)
  if (found.length > 0) process.exit(1)
  console.log(`check-placeholders: no @@NAME@@ tokens in ${roots.join(", ")}`)
}
