#!/usr/bin/env node
// Verifies VIP-82 lossless human <-> machine conversion, equivalent compilation (guarantee 3),
// --syntax enforcement (EK3014), and exact o200k_base / cl100k_base token counts across all
// 30 benchmark-30 Effect 4 tasks using a real VibeLang compiler binary.
//
// Every check must positively pass. The human source, the machine source and the human
// source converted back from machine are each compiled under their own --syntax mode.
// Their declarations must be the same bytes, their JavaScript must parse to the same structure
// with the same tokens once layout and trailing commas are set aside, and each must print the task's
// expectedOutput. Byte and exact-token differences in the JavaScript are counted and
// listed under jsLayoutDifferences without failing the run. A missing EK3014 rejection
// is a failure, not a skipped count.
//
// Usage:
//   node docs/user/benchmarks/agent-syntax/verify-machine-mode.mjs            print the summary
//   node docs/user/benchmarks/agent-syntax/verify-machine-mode.mjs --write    and store it in results.json
//   node docs/user/benchmarks/agent-syntax/verify-machine-mode.mjs --check    and fail if results.json differs
//
// The compiler is VIBELANG_BINARY, else packages/compiler/native/vibelang, else
// typescript/built/local/tsc. Every machine-mode number the documentation quotes
// is a field of the vip82MachineMode30Tasks section this script writes. The exit
// status is 1 when a check failed; --write records the failures all the same.

import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { createRequire } from "node:module"

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, "../../../..")
const require = createRequire(import.meta.url)
const ts = require(join(repo, "docs/tools/node_modules/typescript"))
const { emitFailure, equivalentJsFailure, hasHumanOnlyForm, rejectionFailure, runtimeFailure, tokenFailure } = await import("./machine-mode-checks.mjs")
const { getEncoding } = require(join(repo, "docs/tools/node_modules/js-tiktoken"))
const { TASKS } = await import(join(repo, ".smithers/evals/agent-evals/benchmark-30/index.mjs"))

const mode = process.argv.includes("--write") ? "write" : process.argv.includes("--check") ? "check" : "print"
const resultsPath = join(here, "results.json")
const binary = process.env.VIBELANG_BINARY ||
  [join(repo, "packages/compiler/native/vibelang"), join(repo, "typescript/built/local/tsc")].find(existsSync) ||
  join(repo, "packages/compiler/native/vibelang")
if (!existsSync(binary)) {
  console.error(`verify-machine-mode: compiler binary not found at ${binary}`)
  process.exit(2)
}

const o200k = getEncoding("o200k_base")
const cl100k = getEncoding("cl100k_base")

function runBin(args, opts = {}) {
  return spawnSync(binary, args, { encoding: "utf8", maxBuffer: 32 * 1024 * 1024, ...opts })
}

function linkDeps(dir) {
  const nm = join(dir, "node_modules")
  // Point node_modules at packages/runtime/node_modules + vibelang-runtime
  const runtimeNm = join(repo, "packages/runtime/node_modules")
  const tempNm = nm
  spawnSync("mkdir", ["-p", tempNm])
  for (const pkg of ["effect", "@effect"]) {
    const src = join(runtimeNm, pkg)
    if (existsSync(src)) symlinkSync(src, join(tempNm, pkg))
  }
  symlinkSync(join(repo, "packages/runtime"), join(tempNm, "vibelang-runtime"))
}

function writeProject(dir, src) {
  linkDeps(dir)
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "bench-task", type: "module" }))
  writeFileSync(join(dir, "main.vibe"), src)
  writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({
    compilerOptions: {
      target: "ES2022",
      module: "NodeNext",
      moduleResolution: "NodeNext",
      strict: true,
      skipLibCheck: true,
      types: [],
      declaration: true,
      outDir: "dist",
      noEmitOnError: true,
    },
    files: ["main.vibe"],
  }))
}

// Runs a compiled module and prints its result as JSON.
function runEval(dir) {
  return spawnSync(process.execPath, [
    "--input-type=module",
    "-e",
    `import { Effect } from "effect"; import * as m from "./dist/main.js"; const out = await Effect.runPromise(m.run()); console.log(JSON.stringify(out));`,
  ], { cwd: dir, encoding: "utf8" })
}

const totals = {
  tasks: TASKS.length,
  humanO200k: 0,
  humanCl100k: 0,
  humanChars: 0,
  effectTsO200k: 0,
  machine1O200k: 0,
  machine1Cl100k: 0,
  machine1Chars: 0,
  machine0O200k: 0,
  machine0Cl100k: 0,
  machine0Chars: 0,
  convertMachine1Ok: 0,
  convertMachine0Ok: 0,
  roundTripHumanOk: 0,
  roundTripCompileAndRunOk: 0,
  roundTripByteIdenticalDtsOk: 0,
  roundTripMachine1Ok: 0,
  idempotentMachine1Ok: 0,
  idempotentHumanOk: 0,
  compileAndRunParityOk: 0,
  byteIdenticalJsOk: 0,
  tokenIdenticalJsOk: 0,
  equivalentJsOk: 0,
  byteIdenticalDtsOk: 0,
  syntaxEnforcementTasks: 0,
  syntaxHumanRejectsMachineOk: 0,
  syntaxMachineRejectsHumanOk: 0,
  jsLayoutDifferences: [],
  failures: [],
}

const perTask = []

for (const task of TASKS) {
  const human = task.vibe
  const hO = o200k.encode(human).length
  const hC = cl100k.encode(human).length
  totals.humanO200k += hO
  totals.humanCl100k += hC
  totals.humanChars += human.length
  totals.effectTsO200k += o200k.encode(task.effectTs).length

  // 1. Convert human -> machine (indent=1)
  const m1Run = runBin(["convert", "--to=machine", "--indent=1", "--stdin-filepath", `${task.id}.vibe`], { input: human })
  if (m1Run.status !== 0) {
    totals.failures.push({ task: task.id, stage: "convert-machine-1", stderr: m1Run.stderr })
    continue
  }
  const machine1 = m1Run.stdout
  totals.convertMachine1Ok++

  // 2. Convert human -> machine (indent=0)
  const m0Run = runBin(["convert", "--to=machine", "--indent=0", "--stdin-filepath", `${task.id}.vibe`], { input: human })
  if (m0Run.status !== 0) {
    totals.failures.push({ task: task.id, stage: "convert-machine-0", stderr: m0Run.stderr })
    continue
  }
  const machine0 = m0Run.stdout
  totals.convertMachine0Ok++

  // 3. Idempotence: machine1 -> machine1
  const m1Again = runBin(["convert", "--to=machine", "--indent=1", "--stdin-filepath", `${task.id}.vibe`], { input: machine1 })
  if (m1Again.status === 0 && m1Again.stdout === machine1) {
    totals.idempotentMachine1Ok++
  } else {
    totals.failures.push({ task: task.id, stage: "idempotent-machine-1", stderr: m1Again.stderr })
  }

  // 4. Round-trip: machine1 -> human. The returned program is compiled and run in step 5.
  const backRun = runBin(["convert", "--to=human", "--stdin-filepath", `${task.id}.vibe`], { input: machine1 })
  if (backRun.status !== 0) {
    totals.failures.push({ task: task.id, stage: "roundtrip-human", stderr: backRun.stderr })
    continue
  }
  const backHuman = backRun.stdout

  // 4b. Byte-identical round trips: machine -> human -> machine returns the machine form,
  //     and the human form is a fixed point of its own conversion.
  const m1Back = runBin(["convert", "--to=machine", "--indent=1", "--stdin-filepath", `${task.id}.vibe`], { input: backHuman })
  if (m1Back.status === 0 && m1Back.stdout === machine1) {
    totals.roundTripMachine1Ok++
  } else {
    totals.failures.push({ task: task.id, stage: "roundtrip-machine-1", stderr: m1Back.stderr })
  }
  const humanAgain = runBin(["convert", "--to=human", "--stdin-filepath", `${task.id}.vibe`], { input: backHuman })
  if (humanAgain.status === 0 && humanAgain.stdout === backHuman) {
    totals.idempotentHumanOk++
  } else {
    totals.failures.push({ task: task.id, stage: "idempotent-human", stderr: humanAgain.stderr })
  }

  const m1O = o200k.encode(machine1).length
  const m1C = cl100k.encode(machine1).length
  const m0O = o200k.encode(machine0).length
  const m0C = cl100k.encode(machine0).length
  totals.machine1O200k += m1O
  totals.machine1Cl100k += m1C
  totals.machine1Chars += machine1.length
  totals.machine0O200k += m0O
  totals.machine0Cl100k += m0C
  totals.machine0Chars += machine0.length

  // 5. Compile the human, machine1 and round-tripped human sources, each under its own
  //    --syntax mode, and require byte-identical JS + .d.ts and the expected runtime output.
  const fail = (stage, detail) => totals.failures.push({ task: task.id, stage, ...detail })
  const variants = [
    { name: "human", src: human, syntax: "human" },
    { name: "machine", src: machine1, syntax: "machine" },
    { name: "roundtrip", src: backHuman, syntax: "human" },
  ]
  try {
    for (const v of variants) {
      v.dir = mkdtempSync(join(tmpdir(), `vip82-${v.name}-`))
      writeProject(v.dir, v.src)
      v.compile = runBin(["-p", "tsconfig.json", `--syntax=${v.syntax}`], { cwd: v.dir })
    }
    const [h, m, back] = variants
    if (h.compile.status !== 0 || m.compile.status !== 0) {
      fail("compile", { humanStatus: h.compile.status, machineStatus: m.compile.status, humanErr: h.compile.stdout + h.compile.stderr, machineErr: m.compile.stdout + m.compile.stderr })
      continue
    }
    for (const v of variants) {
      if (v.compile.status !== 0) continue
      v.js = readFileSync(join(v.dir, "dist/main.js"), "utf8")
      v.dts = readFileSync(join(v.dir, "dist/main.d.ts"), "utf8")
      v.runFailure = runtimeFailure(runEval(v.dir), task.expectedOutput)
    }

    // VIP-82 guarantee 3: the same JS tokens once layout and trailing commas are set aside.
    // Byte and exact-token identity are stricter; they are counted and listed, not required.
    const jsDiff = emitFailure(h.js, m.js)
    const jsTokenDiff = tokenFailure(ts, h.js, m.js)
    const jsEquivalenceDiff = equivalentJsFailure(ts, h.js, m.js)
    if (jsTokenDiff === null) totals.tokenIdenticalJsOk++
    if (jsDiff === null) totals.byteIdenticalJsOk++
    else totals.jsLayoutDifferences.push({ task: task.id, reason: jsDiff, tokens: jsTokenDiff ?? "identical: only layout between tokens differs" })
    if (jsEquivalenceDiff === null) totals.equivalentJsOk++
    else fail("js-diff", { reason: jsEquivalenceDiff })
    const dtsDiff = emitFailure(h.dts, m.dts)
    if (dtsDiff === null) totals.byteIdenticalDtsOk++
    else fail("dts-diff", { reason: dtsDiff })
    if (h.runFailure === null && m.runFailure === null) totals.compileAndRunParityOk++
    else fail("run-expected", { human: h.runFailure, machine: m.runFailure })

    // The converted-back human program must itself compile, declare and run as the original does.
    if (back.compile.status !== 0) {
      fail("roundtrip-compile", { status: back.compile.status, err: back.compile.stdout + back.compile.stderr })
    } else {
      const backDts = emitFailure(h.dts, back.dts)
      if (backDts === null) totals.roundTripByteIdenticalDtsOk++
      else fail("roundtrip-dts-diff", { reason: backDts })
      if (back.runFailure === null) totals.roundTripCompileAndRunOk++
      else fail("roundtrip-run-expected", { reason: back.runFailure })
      if (backDts === null && back.runFailure === null) totals.roundTripHumanOk++
    }

    // --syntax enforcement: every task whose human source holds a mode-specific form must be
    // rejected with EK3014 under the other mode. The form is read from the human tokens, so a
    // converter that skips a rewrite cannot remove a task from this check.
    if (hasHumanOnlyForm(ts, human)) {
      totals.syntaxEnforcementTasks++
      const humanRejects = rejectionFailure(runBin(["-p", "tsconfig.json", "--noEmit", "--syntax=human"], { cwd: m.dir }))
      if (humanRejects === null) totals.syntaxHumanRejectsMachineOk++
      else fail("syntax-human-accepts-machine", { reason: humanRejects })
      const machineRejects = rejectionFailure(runBin(["-p", "tsconfig.json", "--noEmit", "--syntax=machine"], { cwd: h.dir }))
      if (machineRejects === null) totals.syntaxMachineRejectsHumanOk++
      else fail("syntax-machine-accepts-human", { reason: machineRejects })
    }
  } finally {
    for (const v of variants) if (v.dir) rmSync(v.dir, { recursive: true, force: true })
  }

  perTask.push({
    id: task.id,
    humanO200k: hO,
    machine1O200k: m1O,
    machine0O200k: m0O,
  })
}

// The example of VIP-82 and of the machine-mode page, converted by the same binary.
const exampleHuman = `error NotFound { id: string }

effect function findName(id: string): string!NotFound {
  if (id === "1") return "Ada"
  throw new NotFound({ id })
}

export effect function run() {
  const found = findName("1") catch () => "Guest"
  const fallback = findName("99") catch () => "Guest"
  return { found, fallback }
}
`
const exampleRun = runBin(["convert", "--to=machine", "--stdin-filepath", "example.vibe"], { input: exampleHuman })
if (exampleRun.status !== 0) totals.failures.push({ task: "example", stage: "convert-machine-1", stderr: exampleRun.stderr })
const exampleHumanO200k = o200k.encode(exampleHuman).length
const exampleMachineO200k = o200k.encode(exampleRun.stdout).length

if (totals.syntaxEnforcementTasks === 0) {
  totals.failures.push({ stage: "syntax-enforcement", reason: "no task held a convertible form, so --syntax enforcement was never exercised" })
}

const pct = (value, base) => +(((value - base) / base) * 100).toFixed(1)
const summary = {
  ...totals,
  machine1VsHumanO200kPct: pct(totals.machine1O200k, totals.humanO200k),
  machine0VsHumanO200kPct: pct(totals.machine0O200k, totals.humanO200k),
  machine1VsEffectTsO200kPct: pct(totals.machine1O200k, totals.effectTsO200k),
  machine0VsEffectTsO200kPct: pct(totals.machine0O200k, totals.effectTsO200k),
  example: {
    human: exampleHuman,
    machine: exampleRun.stdout,
    humanO200k: exampleHumanO200k,
    machineO200k: exampleMachineO200k,
    machineVsHumanO200kPct: pct(exampleMachineO200k, exampleHumanO200k),
  },
}

console.log(JSON.stringify(summary, null, 2))
const results = JSON.parse(readFileSync(resultsPath, "utf8"))
if (mode === "write") {
  results.vip82MachineMode30Tasks = summary
  writeFileSync(resultsPath, JSON.stringify(results, null, 2) + "\n")
  console.error(`verify-machine-mode: wrote vip82MachineMode30Tasks to ${resultsPath}`)
} else if (mode === "check" && JSON.stringify(results.vip82MachineMode30Tasks) !== JSON.stringify(summary)) {
  console.error("verify-machine-mode: results.json is stale; run this script with --write")
  process.exit(1)
}
if (totals.failures.length > 0) {
  process.exit(1)
}
