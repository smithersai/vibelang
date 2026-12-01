#!/usr/bin/env node
// Fails when the committed site pages differ from what docs/user/src,
// docs/design/src and docs/design/vips generate. It copies the generator's
// inputs into a temporary directory, runs
// `bun site/scripts/build-docs.ts --sources` there, and compares the generated
// files with the checkout's. The checkout is only read, never written, so a
// contributor's concurrent edits are never touched.
//
//   node docs/tools/check-site-sources.mjs
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, copyFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const repository = fileURLToPath(new URL("../../", import.meta.url))
const generated = ["site/src/pages", "site/sidebar.ts", "site/spec-sidebar.ts", "site/vips-sidebar.ts"]
// What the generator writes into, or runs in: the site, the docs it reads, the
// kernel suite (docs/tools/kernel-facts.ts) and the suite's cached receipts.
// These are copied; every other top-level entry is linked, since the
// generator only reads it (for example the files the specification links to).
const copied = ["site", "docs", "experiments", ".cache/kernel-facts"]
const skipped = new Set([".git", ".jj", "dist", ".vocs"])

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

/**
 * Copies the generator's inputs from root into a new temporary directory.
 * Installed node_modules directories and the read-only top-level entries are
 * linked, not copied.
 */
export function copyInputs(root = repository) {
  const copy = mkdtempSync(join(tmpdir(), "site-sources-"))
  const walk = path => {
    const from = join(root, path)
    const to = join(copy, path)
    const stat = statSync(from)
    if (!stat.isDirectory()) {
      mkdirSync(dirname(to), { recursive: true })
      copyFileSync(from, to)
      return
    }
    mkdirSync(to, { recursive: true })
    for (const name of readdirSync(from)) {
      if (skipped.has(name)) continue
      if (name === "node_modules") symlinkSync(realpathSync(join(from, name)), join(to, name))
      else walk(path + "/" + name)
    }
  }
  for (const path of copied) if (existsSync(join(root, path))) walk(path)
  const tops = new Set(copied.map(path => path.split("/")[0]))
  for (const name of readdirSync(root)) {
    if (!tops.has(name) && !skipped.has(name)) symlinkSync(realpathSync(join(root, name)), join(copy, name))
  }
  return copy
}

/** Regenerates the site sources in a temporary copy of root and returns the files in root that are stale. */
export function checkSiteSources(root = repository) {
  const copy = copyInputs(root)
  try {
    const run = spawnSync("bun", ["site/scripts/build-docs.ts", "--sources"], { cwd: copy, encoding: "utf8" })
    if (run.status !== 0) throw new Error("bun site/scripts/build-docs.ts --sources failed:\n" + run.stdout + run.stderr)
    return difference(snapshot(root), snapshot(copy))
  } finally {
    rmSync(copy, { recursive: true, force: true })
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const stale = checkSiteSources()
  for (const path of stale) console.error(`site sources: ${path} is stale`)
  if (stale.length) console.error("site sources: run `bun site/scripts/build-docs.ts --sources` (or `bun run docs:generate` in .smithers) and commit the result")
  process.exitCode = stale.length ? 1 : 0
}
