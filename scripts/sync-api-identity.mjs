#!/usr/bin/env node
// The standalone migrate flow carries generated copies of the shared checker.
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const mode = process.argv[2]
if (!["--check", "--write"].includes(mode)) {
  console.error("usage: node scripts/sync-api-identity.mjs --check|--write")
  process.exit(2)
}
if (!existsSync(join(root, ".smithers/flows/migrate"))) {
  console.error("sync-api-identity: the migrate flow is available only in the maintenance checkout")
  process.exit(mode === "--check" ? 0 : 2)
}
for (const name of ["api-identity.mjs", "api-identity-nominal.mjs", "api-identity-diagnostics-cache.mjs", "api-identity-ambient.mjs", "api-identity-ownership.mjs"]) {
  const source = readFileSync(join(root, "scripts", name), "utf8").replace(/^#![^\n]*\n/, "")
  const expected = "// Generated from scripts/" + name + "; run node scripts/sync-api-identity.mjs --write.\n" + source
  const target = join(root, ".smithers/flows/migrate/lib", name)
  const current = existsSync(target) ? readFileSync(target, "utf8") : undefined
  if (current === expected) continue
  if (mode === "--check") {
    console.error("stale migrate checker: " + name + "; run node scripts/sync-api-identity.mjs --write")
    process.exitCode = 1
  } else {
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, expected)
  }
}

// The copy must anchor its fallback paths on the repository, not on its own
// directory: compare the root each copy resolves with the source's.
if (mode === "--check" && !process.exitCode) {
  const source = await import(pathToFileURL(join(root, "scripts/api-identity.mjs")).href)
  const copy = await import(pathToFileURL(join(root, ".smithers/flows/migrate/lib/api-identity.mjs")).href)
  if (source.repoRoot !== root || copy.repoRoot !== root) {
    console.error("api-identity root: source " + source.repoRoot + ", copy " + copy.repoRoot + "; expected " + root)
    process.exitCode = 1
  }
}
