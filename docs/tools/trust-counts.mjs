#!/usr/bin/env node
// trust-counts.mjs prints the counts that docs/user/src/trust.md quotes and that no one-line shell command produces.
//
//   node docs/tools/trust-counts.mjs cases [cases-dir]
//   node docs/tools/trust-counts.mjs fork <clone-dir> --base-files <file>
//
// `cases` reads each acceptance case the way readHeaders and check in typescript/vibelang/harness.mjs do and counts
// each case once, under the first kind that applies (caseKind states the order).
//
// `fork` counts a checked-out migration branch. <file> lists the paths of the upstream base revision, one per line:
//   git ls-tree -r --name-only "$(git merge-base origin/main HEAD)" > base.txt
// Both commands print JSON.
import fs from "node:fs"
import path from "node:path"
import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"

const sourceName = /\.(vibex?|ts|mts|cts)$/

// readHeaders mirrors readHeaders in harness.mjs: the expected codes, the clean marker and the expected result.
export function readHeaders(dir) {
  const headers = { failing: false, clean: false, result: false }
  for (const name of fs.readdirSync(dir).sort()) {
    if (!sourceName.test(name) || name.endsWith(".d.ts")) continue
    const lines = fs.readFileSync(path.join(dir, name), "utf8").split("\n")
    if (/^\/\/ expect:\s*\S/.test(lines[0])) headers.failing = true
    if (/^\/\/ expect-clean\s*$/.test(lines[0])) headers.clean = true
    if (lines.some((line) => line.startsWith("// expect-result:"))) headers.result = true
  }
  return headers
}

// caseKind names the check that decides a case, in the order in which check in harness.mjs reaches it:
// failing (an `// expect:` first line; nothing runs), runner (run.mjs, which the harness runs even when a source also
// has an `// expect-result` line), runnable (`// expect-result` and no run.mjs), output (expected/stdout.txt compared
// with what out/main.js prints), twin (a typescript/ twin and nothing to run), clean (`// expect-clean` and nothing
// to run), and none (the harness fails the case with "nothing to compare").
export function caseKind(dir) {
  const headers = readHeaders(dir)
  const has = (...parts) => fs.existsSync(path.join(dir, ...parts))
  if (headers.failing) return "failing"
  if (has("run.mjs")) return "runner"
  if (headers.result) return "runnable"
  if (has("expected", "stdout.txt")) return "output"
  if (has("typescript", "tsconfig.json")) return "twin"
  if (headers.clean) return "clean"
  return "none"
}

const reserved = new Set(["stdout.txt", "diagnostics.txt", "messages.txt"])

// emittedFiles lists the files under expected/ that the harness compares with the same path under out/.
export function emittedFiles(dir) {
  const expected = path.join(dir, "expected")
  if (!fs.existsSync(expected)) return []
  return fs.readdirSync(expected, { recursive: true }).map(String)
    .filter((file) => !reserved.has(file) && !fs.statSync(path.join(expected, file)).isDirectory())
}

// countCases counts the cases under casesDir by kind and by the extra assertions that a case of any kind can add.
export function countCases(casesDir) {
  const kinds = { failing: 0, runner: 0, runnable: 0, output: 0, twin: 0, clean: 0, none: 0 }
  const counts = {
    cases: 0, kinds, runMjs: 0, runnerWithExpectResult: 0, diagnostics: 0, messages: 0, emitted: 0, twins: 0,
    pending: 0, failNamed: 0, failNamedByKind: {}, failingNotFailNamed: 0, vipNamed: 0, none: [],
  }
  for (const name of fs.readdirSync(casesDir).sort()) {
    const dir = path.join(casesDir, name)
    if (!fs.existsSync(path.join(dir, "tsconfig.json"))) continue
    const kind = caseKind(dir)
    const has = (...parts) => fs.existsSync(path.join(dir, ...parts))
    counts.cases++
    kinds[kind]++
    if (kind === "none") counts.none.push(name)
    if (has("run.mjs")) counts.runMjs++
    if (kind === "runner" && readHeaders(dir).result) counts.runnerWithExpectResult++
    if (has("expected", "diagnostics.txt")) counts.diagnostics++
    if (has("expected", "messages.txt")) counts.messages++
    if (emittedFiles(dir).length > 0) counts.emitted++
    if (has("typescript", "tsconfig.json")) counts.twins++
    if (has("pending")) counts.pending++
    if (/^vip[0-9]+/.test(name)) counts.vipNamed++
    if (name.endsWith(".fail")) {
      counts.failNamed++
      counts.failNamedByKind[kind] = (counts.failNamedByKind[kind] ?? 0) + 1
    } else if (kind === "failing") {
      counts.failingNotFailNamed++
    }
  }
  return counts
}

const pruned = new Set(["node_modules", ".git", ".jj", ".repos", "repos", "submodules", ".vibelang-toolchain"])

// walk lists the files under root as paths relative to it, skipping dependencies, vendored checkouts and VCS data.
export function walk(root, prefix = "") {
  const files = []
  for (const entry of fs.readdirSync(path.join(root, prefix), { withFileTypes: true })) {
    const relative = prefix ? prefix + "/" + entry.name : entry.name
    if (entry.isDirectory()) {
      if (!pruned.has(entry.name)) files.push(...walk(root, relative))
    } else if (entry.isFile()) {
      files.push(relative)
    }
  }
  return files
}

let typescript
function loadTypeScript() {
  if (typescript) return typescript
  try {
    typescript = createRequire(import.meta.url)("typescript")
  } catch {
    throw new Error("trust-counts.mjs: the TypeScript parser is missing; run `bun install --frozen-lockfile` in docs/tools")
  }
  return typescript
}

// importsEffect reports whether a TypeScript source imports, re-exports or requires the module `effect`, a subpath
// `effect/...`, or a package in the `@effect/` scope. It reads the module specifiers that the TypeScript parser
// finds, so `effective-config` does not count and an import that spans several lines does.
export function importsEffect(text) {
  const info = loadTypeScript().preProcessFile(text, true, true)
  return info.importedFiles.some(({ fileName }) =>
    fileName === "effect" || fileName.startsWith("effect/") || fileName.startsWith("@effect/"))
}

const testPath = /(\.test\.|\.spec\.|(^|\/)tests?\/|(^|\/)__tests__\/)/
const isTypeScript = (file) => /\.tsx?$/.test(file) && !file.endsWith(".d.ts")
const isVibe = (file) => /\.vibex?$/.test(file)
const stem = (file) => file.replace(/\.(tsx?|vibex?)$/, "")

// countConversions pairs the TypeScript files of the upstream base with the Vibe files that the migration branch
// added. A file is converted when the base holds `<path>.ts` or `<path>.tsx`, the branch no longer holds it, and the
// branch holds `<path>.vibe` or `<path>.vibex` that the base did not hold. Each added Vibe file pairs with at most
// one deleted TypeScript file, so deleting both `a.ts` and `a.tsx` beside one new `a.vibe` is one conversion. A
// Vibe file that the base already held is not a conversion. A TypeScript file that the branch deleted with no added
// Vibe file left to pair with is counted apart, and so is an added Vibe file with no deleted TypeScript file at its
// path: neither is evidence of a conversion.
export function countConversions(baseFiles, headFiles) {
  const head = new Set(headFiles)
  const base = new Set(baseFiles)
  // Added Vibe files that are still unpaired, per path without its extension.
  const added = new Map()
  for (const file of headFiles) {
    if (isVibe(file) && !base.has(file)) added.set(stem(file), (added.get(stem(file)) ?? 0) + 1)
  }
  let converted = 0, deletedWithoutVibe = 0
  for (const file of [...new Set(baseFiles)].filter(isTypeScript).sort()) {
    if (head.has(file)) continue
    const left = added.get(stem(file)) ?? 0
    if (left > 0) {
      added.set(stem(file), left - 1)
      converted++
    } else deletedWithoutVibe++
  }
  const vibeWithoutBase = [...added.values()].reduce((sum, left) => sum + left, 0)
  return { converted, deletedWithoutVibe, vibeWithoutBase }
}

// countFork counts the migration branch checked out at root against the file list of its upstream base.
export function countFork(root, baseFiles) {
  const files = walk(root)
  const vibe = files.filter(isVibe)
  const lines = (file) => fs.readFileSync(path.join(root, file), "utf8").split("\n").length - 1
  const effectSources = files.filter((file) => isTypeScript(file) && !testPath.test(file) &&
    importsEffect(fs.readFileSync(path.join(root, file), "utf8")))
  const base = baseFiles.filter((file) => !file.split("/").some((part) => pruned.has(part)))
  return {
    vibeFiles: vibe.length,
    vibeLines: vibe.reduce((sum, file) => sum + lines(file), 0),
    ...countConversions(base, files),
    effectTypeScriptSources: effectSources.length,
    testFiles: files.filter((file) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(file)).length,
    testFilesImportingVibe: files.filter((file) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(file) &&
      /from\s*["'][^"']+\.vibex?["']/.test(fs.readFileSync(path.join(root, file), "utf8"))).length,
  }
}

function main(argv) {
  const [command, ...rest] = argv
  if (command === "cases") {
    const here = path.dirname(fileURLToPath(import.meta.url))
    const counts = countCases(rest[0] ?? path.join(here, "../../typescript/vibelang/cases"))
    console.log(JSON.stringify(counts, null, 2))
    return 0
  }
  const at = rest.indexOf("--base-files")
  if (command === "fork" && rest[0] && at > 0 && rest[at + 1]) {
    const baseFiles = fs.readFileSync(rest[at + 1], "utf8").split("\n").filter(Boolean)
    console.log(JSON.stringify(countFork(rest[0], baseFiles), null, 2))
    return 0
  }
  console.error("usage: trust-counts.mjs cases [cases-dir] | fork <clone-dir> --base-files <file>")
  return 2
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2))
}
