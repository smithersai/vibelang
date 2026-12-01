#!/usr/bin/env node
// Fails when the committed site pages differ from what docs/user/src,
// docs/design/src and docs/design/vips generate. It regenerates them with
// `bun site/scripts/build-docs.ts --sources`, compares every generated file,
// and puts the committed files back, so a check never edits the tree.
//
//   node docs/tools/check-site-sources.mjs
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const repository = fileURLToPath(new URL("../../", import.meta.url))
const generated = ["site/src/pages", "site/sidebar.ts", "site/spec-sidebar.ts", "site/vips-sidebar.ts"]

/** Every generated file under root, by repository path, with its bytes. */
export function snapshot(root = repository) {
  const files = new Map()
  const walk = path => {
    const absolute = join(root, path)
    if (!existsSync(absolute)) return
    if (statSync(absolute).isDirectory()) for (const name of readdirSync(absolute)) walk(path + "/" + name)
    else files.set(path, readFileSync(absolute))
  }
  for (const path of generated) walk(path)
  return files
}

/** The paths whose bytes differ between two snapshots. */
export function difference(before, after) {
  const paths = new Set([...before.keys(), ...after.keys()])
  return [...paths].filter(path => !before.has(path) || !after.has(path) || !before.get(path).equals(after.get(path))).sort()
}

function restore(root, before, after) {
  for (const path of after.keys()) if (!before.has(path)) rmSync(join(root, path))
  for (const [path, bytes] of before) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), bytes)
  }
}

/** Regenerates the site sources and returns the files that were stale. */
export function checkSiteSources(root = repository) {
  const before = snapshot(root)
  const run = spawnSync("bun", ["site/scripts/build-docs.ts", "--sources"], { cwd: root, encoding: "utf8" })
  const after = snapshot(root)
  const stale = difference(before, after)
  if (stale.length) restore(root, before, after)
  if (run.status !== 0) throw new Error("bun site/scripts/build-docs.ts --sources failed:\n" + run.stdout + run.stderr)
  return stale
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const stale = checkSiteSources()
  for (const path of stale) console.error(`site sources: ${path} is stale`)
  if (stale.length) console.error("site sources: run `bun site/scripts/build-docs.ts --sources` (or `bun run docs:generate` in .smithers) and commit the result")
  process.exitCode = stale.length ? 1 : 0
}
