#!/usr/bin/env node
// check-trust-page.mjs fails when a user page still holds a template placeholder such as `@@ACC_SUMMARY@@`, or when
// the body of the site copy of the trust page differs from docs/user/src/trust.md on any line.
// Both happened on November 30, 2026: the source shipped with 21 placeholders where its results belong, and
// site/src/pages/trust.mdx still showed an earlier revision's commit and counts.
//
//   node docs/tools/check-trust-page.mjs
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const placeholder = /@@[A-Z][A-Z0-9_]*@@/g

/** Every template placeholder in text, with its 1-based line. */
export function placeholders(text) {
  return text.split("\n").flatMap((line, index) => [...line.matchAll(placeholder)].map((match) => ({ line: index + 1, token: match[0] })))
}

/** A generated page without its front matter and the blank lines after it. */
export function body(copy) {
  const match = /^---\n[\s\S]*?\n---\n/.exec(copy)
  return (match ? copy.slice(match[0].length) : copy).replace(/^\n+/, "")
}

/**
 * The lines on which the site copy differs from its source, at most `limit` of them. The site generator writes front
 * matter and then the source unchanged, so every line of the copy's body must equal the same line of the source: a
 * changed result, a small count and two counts swapped between rows are all reported, as a changed title or commit is.
 */
export function staleLines(source, copy, limit = 5) {
  const [mine, theirs] = [source.replace(/^\n+/, "").split("\n"), body(copy).split("\n")]
  const found = []
  for (let index = 0; index < Math.max(mine.length, theirs.length) && found.length < limit; index++) {
    if (mine[index] === theirs[index]) continue
    const show = (line) => line === undefined ? "(no line)" : JSON.stringify(line.length > 90 ? line.slice(0, 90) + "..." : line)
    found.push(`line ${index + 1}: the source has ${show(mine[index])}, the copy has ${show(theirs[index])}`)
  }
  return found
}

function markdownFiles(directory) {
  return fs.readdirSync(directory, { recursive: true }).map(String)
    .filter((file) => /\.mdx?$/.test(file)).map((file) => path.join(directory, file))
}

/** Every problem under the repository root, one line each. */
export function problems(root) {
  const found = []
  for (const directory of ["docs/user/src", "site/src/pages"]) {
    for (const file of markdownFiles(path.join(root, directory))) {
      for (const hit of placeholders(fs.readFileSync(file, "utf8"))) {
        found.push(`${path.relative(root, file)}:${hit.line}: unfilled placeholder ${hit.token}`)
      }
    }
  }
  const source = fs.readFileSync(path.join(root, "docs/user/src/trust.md"), "utf8")
  const copy = fs.readFileSync(path.join(root, "site/src/pages/trust.mdx"), "utf8")
  for (const line of staleLines(source, copy)) found.push(`site/src/pages/trust.mdx: ${line} (regenerate it from docs/user/src/trust.md)`)
  return found
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const found = problems(fileURLToPath(new URL("../../", import.meta.url)))
  for (const line of found) console.error(line)
  if (found.length > 0) process.exit(1)
  console.log("check-trust-page: no placeholders; the site copy of the trust page matches its source")
}
