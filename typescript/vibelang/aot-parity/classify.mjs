// Sorts every compiler case into one AOT parity class. It reads case files
// only: it runs no compiler and no executable, so a class says what an
// ahead-of-time run would have to observe, never that one was observed.
//
// The classes follow the branches of check() in ../harness.mjs, so a case is
// wired, deferred or inapplicable for the reason the normal harness runs it
// the way it does.
//
//   wired         direct-stdout: the harness runs out/main.js and compares its
//                 stdout with expected/stdout.txt. These are the fixtures a
//                 parity runner (runner.mjs, where the tree has one) selects.
//   deferred      executable or error-observable in normal mode, with no AOT
//                 oracle yet. Each kind names what is missing.
//   inapplicable  normal mode executes nothing and asserts no error codes.
//
// Each record also says what normal mode observes (`observes`, below). That
// separates a case with nothing for an executable to show (`artifacts`) from
// one that still validates its source (`acceptance`, `refusal`), which an AOT
// build is still expected to do although nothing runs.
//
// A case that fits no class is `unclassified`, and every consumer fails on it.
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

export const casesDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "cases")

export const kinds = {
  "direct-stdout": {
    status: "wired",
    why: "the program prints its own result; normal mode compares stdout with expected/stdout.txt and requires exit 0, and an AOT executable can be held to the same file",
  },
  "expect-result": {
    status: "deferred",
    why: "the harness imports main() and runs its Effect with Effect.runPromiseExit; an AOT executable needs an entry that runs an exported main() and prints its value",
  },
  "custom-runner": {
    status: "deferred",
    why: "run.mjs drives the program, the compiler or an editor itself; each runner needs review before it can drive an AOT executable",
  },
  "expect-error": {
    status: "deferred",
    why: "normal mode asserts the checker's error codes and runs nothing; an AOT build must refuse the same source, and that refusal needs its own oracle",
  },
  "normal-pending": {
    status: "deferred",
    why: "the case has a pending file: normal mode itself does not hold yet",
  },
  "compile-only": {
    status: "inapplicable",
    why: "normal mode stops after compiling; `acceptance` cases still expect an AOT build to accept the source, `artifacts` cases compare declarations or emitted files only",
  },
}

// What normal mode observes for a case. `runs` is "program" when the case's own
// program executes, "nothing" when the compile is the whole check, and
// "runner" when run.mjs decides, which no reader of case files can tell.
export const observations = {
  stdout: { runs: "program", what: "the program's stdout and exit code" },
  result: { runs: "program", what: "the Exit of an exported main()" },
  runner: { runs: "runner", what: "whatever run.mjs prints; it may run the program, the compiler or an editor" },
  refusal: { runs: "nothing", what: "source validation: the compile must report the listed error codes" },
  acceptance: { runs: "nothing", what: "source validation: the compile must report no error" },
  artifacts: { runs: "nothing", what: "declaration identity or emitted files; no runtime observation and no stated verdict on the source" },
}

const sourceName = /\.(vibex?|ts|mts|cts)$/

// readHeaders mirrors readHeaders in ../harness.mjs for the fields that select
// a case's kind. An empty `// expect:` list stays an expect-error case here;
// the harness rejects it as written.
export function readHeaders(dir) {
  const headers = { codes: false, clean: false, entry: undefined }
  for (const name of fs.readdirSync(dir).sort()) {
    if (!sourceName.test(name) || name.endsWith(".d.ts")) continue
    const lines = fs.readFileSync(path.join(dir, name), "utf8").split("\n")
    if (/^\/\/ expect:\s*(.*)$/.test(lines[0])) headers.codes = true
    if (/^\/\/ expect-clean\s*$/.test(lines[0])) headers.clean = true
    if (lines.some((line) => line.startsWith("// expect-result:"))) headers.entry = name
  }
  return headers
}

// aotEntry names the source that compiles to out/main.js, which is what
// normal mode runs for a direct-stdout case. main.mts and main.cts are not
// entries: they compile to out/main.mjs and out/main.cjs.
export function aotEntry(dir) {
  return ["main.vibe", "main.vibex", "main.ts"].find((name) => fs.existsSync(path.join(dir, name)))
}

// shape classifies a case by what check() does with it, before its pending file.
function shape(dir, has, headers) {
  if (headers.codes) return { kind: "expect-error", observes: "refusal" }
  const runs = has("run.mjs") || headers.entry !== undefined || has("expected/stdout.txt")
  if (!runs) {
    // check() returns here for a clean case and for a declaration identity case.
    if (headers.clean) return { kind: "compile-only", observes: "acceptance" }
    if (has("typescript/tsconfig.json")) return { kind: "compile-only", observes: "artifacts" }
    return { kind: "unclassified", detail: "nothing to run and neither `// expect-clean` nor a typescript/ twin" }
  }
  if (has("run.mjs")) return { kind: "custom-runner", observes: "runner" }
  if (headers.entry !== undefined) return { kind: "expect-result", observes: "result" }
  const entry = aotEntry(dir)
  if (!entry) return { kind: "unclassified", detail: "direct-stdout case without a main source" }
  return { kind: "direct-stdout", observes: "stdout", entry }
}

// classifyCase returns { kind, observes } and, for a direct-stdout case, its
// entry. A pending file makes any wired or deferred case normal-pending, an
// expect-error case included: the harness reports its failed expectation as
// pending whatever the expectation is. `pendingKind` keeps the class the case
// returns to when the file is deleted.
export function classifyCase(dir) {
  const has = (file) => fs.existsSync(path.join(dir, file))
  const found = shape(dir, has, readHeaders(dir))
  if (!has("pending") || kinds[found.kind]?.status === "inapplicable" || found.kind === "unclassified") return found
  const { kind, entry, ...rest } = found
  return { kind: "normal-pending", pendingKind: kind, ...rest }
}

// classifyAll returns one record per case directory, in name order. A case is
// a directory with a tsconfig.json, as in ../harness.mjs.
export function classifyAll(root = casesDir) {
  return fs.readdirSync(root)
    .filter((name) => fs.existsSync(path.join(root, name, "tsconfig.json")))
    .sort()
    .map((name) => ({ name, ...classifyCase(path.join(root, name)) }))
}

const tally = (records, key) => {
  const counts = {}
  for (const record of records) if (record[key] !== undefined) counts[record[key]] = (counts[record[key]] ?? 0) + 1
  return counts
}

// inventory counts the classes. `full` is every fixture normal mode executes
// or judges by its errors; `wired` is the part a parity runner selects.
// `byObservation` counts the same cases by what normal mode observes, and
// `pendingByKind` says which classes the normal-pending cases come from.
export function inventory(records) {
  const byKind = tally(records, "kind")
  const count = (status) => Object.entries(kinds)
    .filter(([, kind]) => kind.status === status)
    .reduce((sum, [name]) => sum + (byKind[name] ?? 0), 0)
  const wired = count("wired"), deferred = count("deferred")
  return {
    cases: records.length, byKind, wired, deferred, inapplicable: count("inapplicable"),
    unclassified: byKind.unclassified ?? 0, full: wired + deferred,
    byObservation: tally(records, "observes"), pendingByKind: tally(records, "pendingKind"),
  }
}

export function describeInventory(counts) {
  const deferred = Object.entries(kinds).filter(([, kind]) => kind.status === "deferred")
    .map(([name]) => `${name} ${counts.byKind[name] ?? 0}`).join(", ")
  return `inventory: cases=${counts.cases} wired=${counts.wired} deferred=${counts.deferred} (${deferred}) ` +
    `inapplicable=${counts.inapplicable} unclassified=${counts.unclassified}`
}
