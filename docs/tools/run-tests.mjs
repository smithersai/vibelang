#!/usr/bin/env node
// Runs every documentation test except those in stale-tests.json.
//
//   node docs/tools/run-tests.mjs [path-prefix...]
//   node docs/tools/run-tests.mjs --stale    list the stale tests that pass again
//
// stale-tests.json lists tests that failed when this check was added, most of
// them because they read the native compiler that main no longer holds. Fix or
// delete a listed test, then remove its line. Do not add lines.
import { spawn } from "node:child_process"
import { availableParallelism } from "node:os"
import { globSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../../", import.meta.url))
const all = globSync(["docs/tools/*.test.{ts,mjs}", "docs/user/*.test.{ts,mjs}", "experiments/tests/**/*.test.ts"], { cwd: root })
  .map((path) => path.replaceAll("\\", "/")).sort()
const stale = new Set(JSON.parse(readFileSync(new URL("./stale-tests.json", import.meta.url), "utf8")))
const missing = [...stale].filter((path) => !all.includes(path))
const checkStale = process.argv[2] === "--stale"
const prefixes = process.argv.slice(checkStale ? 3 : 2)
const files = all.filter((path) => stale.has(path) === checkStale && (prefixes.length === 0 || prefixes.some((prefix) => path.startsWith(prefix))))

const run = (path) => new Promise((resolve) => {
  const [command, ...args] = path.endsWith(".mjs") ? [process.execPath, "--test", path] : ["bun", "test", "--timeout", "60000", `./${path}`]
  const child = spawn(command, args, { cwd: root, stdio: ["ignore", "pipe", "pipe"], detached: true })
  // The whole group, so a program that a test left running cannot hold the pipes open.
  const timer = setTimeout(() => process.kill(-child.pid, "SIGKILL"), 300_000)
  let output = ""
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (text) => { output += text })
  child.on("error", (error) => { clearTimeout(timer); resolve({ path, output: String(error), code: 1 }) })
  child.on("close", (code) => { clearTimeout(timer); resolve({ path, output, code }) })
})

const failed = []
const queue = files.values()
await Promise.all(Array.from({ length: availableParallelism() }, async () => {
  for (const path of queue) {
    const result = await run(path)
    if (result.code === 0) continue
    failed.push(path)
    if (!checkStale) console.error(`FAIL ${path}\n${result.output}`)
  }
}))
for (const path of missing) console.error(`stale-tests.json lists ${path}, which does not exist. Remove the line.`)
if (checkStale) {
  for (const path of files.filter((path) => !failed.includes(path))) console.log(`passes again: ${path}`)
  process.exit()
}
console.log(`${files.length - failed.length} of ${files.length} test files passed; ${stale.size} are listed as stale.`)
for (const path of failed.sort()) console.error(`failed: ${path}`)
if (files.length === 0 || failed.length + missing.length > 0) process.exitCode = 1
