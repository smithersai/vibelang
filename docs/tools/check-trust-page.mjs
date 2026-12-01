#!/usr/bin/env node
// check-trust-page.mjs fails when a user page still holds a template placeholder such as `@@ACC_SUMMARY@@`, or when
// the site copy of the trust page states a different title, measured commit or count than docs/user/src/trust.md.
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

/**
 * The facts a copy of the page must repeat besides its title: each 12-digit commit it names, and each number that has a
 * thousands separator. Smaller numbers are left out because a copy can hold them by accident.
 */
export function facts(source) {
  const commits = source.match(/`[0-9a-f]{12}`/g) ?? []
  const counts = source.match(/\b\d{1,3}(?:,\d{3})+\b/g) ?? []
  return [...new Set([...commits, ...counts])]
}

const titleOf = (text) => /^# (.+)$/m.exec(text)?.[1] ?? ""

/** The facts of source that copy does not hold, and the copy's facts that source does not hold. */
export function staleFacts(source, copy) {
  const [mine, theirs] = [facts(source), facts(copy)]
  const [title, copied] = [titleOf(source), titleOf(copy)]
  return [...(title === copied ? [] : [`missing # ${title}`, `stale # ${copied}`]), ...mine.filter((fact) => !copy.includes(fact)).map((fact) => `missing ${fact}`),
    ...theirs.filter((fact) => !source.includes(fact)).map((fact) => `stale ${fact}`)]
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
  for (const fact of staleFacts(source, copy)) found.push(`site/src/pages/trust.mdx: ${fact} (regenerate it from docs/user/src/trust.md)`)
  return found
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const found = problems(fileURLToPath(new URL("../../", import.meta.url)))
  for (const line of found) console.error(line)
  if (found.length > 0) process.exit(1)
  console.log("check-trust-page: no placeholders; the site copy of the trust page matches its source")
}
