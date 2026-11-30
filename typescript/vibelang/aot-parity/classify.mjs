// Sorts every compiler case into one AOT parity class. It reads case files
// only: it runs no compiler and no executable, so a class says what an
// ahead-of-time run would have to observe, never that one was observed.
//
// The classes follow the branches of check() in ../harness.mjs, so a case is
// wired, deferred or without a runtime for the reason the normal harness runs
// it the way it does.
//
//   wired         direct-stdout: the harness runs out/main.js and compares its
//                 stdout with expected/stdout.txt. These are the fixtures a
//                 parity runner (runner.mjs, where the tree has one) selects.
//   deferred      executable or error-observable in normal mode, with no AOT
//                 oracle yet. Each kind names what is missing.
//   no-runtime    normal mode executes nothing, so there is no runtime result
//                 to compare. The case is still a check: its compile-time
//                 assertions apply to an AOT build as they do to a normal one.
//
// Each record carries two separate answers:
//
//   observes  what normal mode observes at run time (`observations`): stdout,
//             a result, a runner's output, or `none` when nothing executes.
//   compile   every assertion normal mode makes on the compile, before and
//             whether or not anything runs (`compileAssertions`). A runnable
//             case has these too: check() fails it on a compile error, a
//             diagnostics or messages mismatch, an emitted file that differs
//             or a declaration API that differs before it starts the program.
//             A run that compares stdout alone observes none of them.
//
// A case that fits no class is `unclassified`, and every consumer fails on it.
// That includes a case the harness rejects as written and a shape check()
// cannot pass: the inventory never counts a case normal mode cannot hold.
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
    why: "the case has a pending file: normal mode itself does not hold yet, so neither its run nor its compile-time assertions are a reference",
  },
  "compile-only": {
    status: "no-runtime",
    why: "normal mode stops after compiling, so there is no runtime result to compare; an AOT build must still satisfy the case's compile-time assertions, counted below",
  },
}

// What normal mode observes at run time. `runs` is "program" when the case's
// own program executes, "nothing" when the compile is the whole check, and
// "runner" when run.mjs decides, which no reader of case files can tell.
export const observations = {
  stdout: { runs: "program", what: "the program's stdout and exit code" },
  result: { runs: "program", what: "the Exit of an exported main()" },
  runner: { runs: "runner", what: "whatever run.mjs prints; it may run the program, the compiler or an editor" },
  none: { runs: "nothing", what: "no runtime observation; the case's compile-time assertions are its whole check" },
}

// What normal mode asserts on the compile, in the order check() tests them.
// Every case has `refusal` or `acceptance`, never both.
export const compileAssertions = {
  diagnostics: "the compile reports exactly the diagnostics in expected/diagnostics.txt, in order",
  messages: "the compiler prints every line of expected/messages.txt",
  refusal: "the compile reports exactly the error codes of the `// expect:` lines",
  acceptance: "the compile reports no error",
  emitted: "each other file under expected/ equals the file at the same path under out/",
  declarations: "typescript/, the Effect TypeScript twin, compiles to the same declaration API",
}

// harnessReads is every source header and case file that readHeaders,
// uncheckedExpectations, readPending and check() in ../harness.mjs name. The
// classifier is written against exactly this list. classify.test.mjs reads the
// harness's text and fails when the lists differ, so a harness that starts to
// read something new stops this target until the classifier accounts for it.
export const harnessReads = {
  headers: ["// expect", "// expect-clean", "// expect-result"],
  files: [
    "expected", "expected/diagnostics.txt", "expected/messages.txt", "expected/stdout.txt",
    "out", "out/main.js", "out/run.mjs", "pending", "run.mjs", "typescript/tsconfig.json",
  ],
}

const sourceName = /\.(vibex?|ts|mts|cts)$/
// The files in expected/ that check() does not compare with out/.
const notEmitted = ["stdout.txt", "diagnostics.txt", "messages.txt"]

// readHeaders mirrors readHeaders in ../harness.mjs. `defect` is the reason
// the harness rejects the case before it compiles.
export function readHeaders(dir) {
  const headers = { codes: false, clean: false, entry: undefined, defect: undefined }
  for (const name of fs.readdirSync(dir).sort()) {
    if (!sourceName.test(name) || name.endsWith(".d.ts")) continue
    const lines = fs.readFileSync(path.join(dir, name), "utf8").split("\n")
    const codes = /^\/\/ expect:\s*(.*)$/.exec(lines[0])
    if (codes) {
      headers.codes = true
      if (!codes[1].trim()) headers.defect ??= `${name} has an empty \`// expect:\` line`
    }
    if (/^\/\/ expect-clean\s*$/.test(lines[0])) headers.clean = true
    const result = lines.find((line) => line.startsWith("// expect-result:"))
    if (result) {
      headers.entry = name
      try { JSON.parse(result.slice("// expect-result:".length)) } catch { headers.defect ??= `${name} has an \`// expect-result:\` line that is not JSON` }
    }
  }
  if (headers.clean && headers.codes) headers.defect ??= "both an `// expect-clean` and an `// expect:` first line"
  return headers
}

// emittedFiles lists the files in expected/ that check() compares with out/.
function emittedFiles(dir) {
  const expected = path.join(dir, "expected")
  if (!fs.existsSync(expected)) return []
  return fs.readdirSync(expected, { recursive: true }).map(String).sort()
    .filter((file) => !notEmitted.includes(file) && !fs.statSync(path.join(expected, file)).isDirectory())
}

// aotEntry names the source that compiles to out/main.js, which is what
// normal mode runs for a direct-stdout case. main.mts and main.cts are not
// entries: they compile to out/main.mjs and out/main.cjs.
export function aotEntry(dir) {
  return ["main.vibe", "main.vibex", "main.ts"].find((name) => fs.existsSync(path.join(dir, name)))
}

const unclassified = (detail) => ({ kind: "unclassified", detail })

// shape classifies a case by what check() does with it, before its pending file.
function shape(dir, has, headers) {
  if (headers.defect) return unclassified("the harness rejects the case: " + headers.defect)
  const emitted = emittedFiles(dir).length > 0, twin = has("typescript/tsconfig.json")
  const pinned = [has("expected/diagnostics.txt") && "diagnostics", has("expected/messages.txt") && "messages"]
  const flags = (...rest) => [...pinned, ...rest].filter(Boolean)
  if (headers.codes) {
    // check() returns once the codes match, so nothing else here would be read.
    const unchecked = [headers.entry !== undefined && "an `// expect-result:` line", has("run.mjs") && "run.mjs",
      (emitted || has("expected/stdout.txt")) && "a file in expected/ other than diagnostics.txt and messages.txt",
      twin && "a typescript/ twin"].filter(Boolean)
    if (unchecked.length > 0) return unclassified("the harness rejects the case: `// expect:` beside " + unchecked.join(", "))
    return { kind: "expect-error", observes: "none", compile: flags("refusal") }
  }
  const compile = flags("acceptance", emitted && "emitted", twin && "declarations")
  const stdout = has("expected/stdout.txt")
  if (!has("run.mjs") && headers.entry === undefined && !stdout) {
    // check() returns here for a clean case and for a declaration identity case.
    if (headers.clean || twin) return { kind: "compile-only", observes: "none", compile }
    return unclassified("nothing to run and neither `// expect-clean` nor a typescript/ twin")
  }
  // check() runs this and then has nothing to compare what it printed with.
  if (!stdout && headers.entry === undefined) return unclassified("run.mjs with neither expected/stdout.txt nor an `// expect-result:` line")
  if (has("run.mjs")) return { kind: "custom-runner", observes: "runner", compile }
  if (headers.entry !== undefined) return { kind: "expect-result", observes: "result", compile }
  const entry = aotEntry(dir)
  if (!entry) return unclassified("direct-stdout case without a main source")
  return { kind: "direct-stdout", observes: "stdout", compile, entry }
}

// classifyCase returns { kind, observes, compile } and, for a direct-stdout
// case, its entry. A pending file makes any case normal-pending, a compile-only
// or expect-error case included: the harness reports its failed expectation as
// pending whatever the expectation is. `pendingKind` keeps the class the case
// returns to when the file is deleted, and `observes` and `compile` keep what
// it would then assert.
export function classifyCase(dir) {
  const has = (file) => fs.existsSync(path.join(dir, file))
  const found = shape(dir, has, readHeaders(dir))
  if (!has("pending") || found.kind === "unclassified") return found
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

// tally counts a field's values; a list field counts each of its members.
const tally = (records, key) => {
  const counts = {}
  for (const record of records) for (const value of [record[key] ?? []].flat()) counts[value] = (counts[value] ?? 0) + 1
  return counts
}

// inventory counts the classes. `full` is every fixture normal mode executes
// or judges by its errors; `wired` is the part a parity runner selects.
// `byObservation` counts the same cases by what normal mode observes at run
// time, `byCompile` counts each compile-time assertion over every case, and
// `wiredCompile` over the wired cases alone: what a parity runner that
// compares stdout would leave unchecked. `pendingByKind` says which classes
// the normal-pending cases come from.
export function inventory(records) {
  const byKind = tally(records, "kind")
  const count = (status) => Object.entries(kinds)
    .filter(([, kind]) => kind.status === status)
    .reduce((sum, [name]) => sum + (byKind[name] ?? 0), 0)
  const wired = count("wired"), deferred = count("deferred")
  return {
    cases: records.length, byKind, wired, deferred, noRuntime: count("no-runtime"),
    unclassified: byKind.unclassified ?? 0, full: wired + deferred,
    byObservation: tally(records, "observes"), byCompile: tally(records, "compile"),
    wiredCompile: tally(records.filter((record) => kinds[record.kind]?.status === "wired"), "compile"),
    pendingByKind: tally(records, "pendingKind"),
  }
}

export function describeInventory(counts) {
  const deferred = Object.entries(kinds).filter(([, kind]) => kind.status === "deferred")
    .map(([name]) => `${name} ${counts.byKind[name] ?? 0}`).join(", ")
  return `inventory: cases=${counts.cases} wired=${counts.wired} deferred=${counts.deferred} (${deferred}) ` +
    `no-runtime=${counts.noRuntime} unclassified=${counts.unclassified}`
}
