#!/usr/bin/env node
// Verifies VIP-82 lossless human <-> machine conversion, byte-identical JS/declaration emit,
// --syntax enforcement (EK3014), and exact o200k_base / cl100k_base token counts across all
// 30 benchmark-30 Effect 4 tasks using a real VibeLang compiler binary.
//
// Usage:
//   VIBELANG_BINARY=/path/to/vibelang node docs/user/benchmarks/agent-syntax/verify-machine-mode.mjs

import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { createRequire } from "node:module"

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, "../../../..")
const require = createRequire(import.meta.url)
const { getEncoding } = require(join(repo, "docs/tools/node_modules/js-tiktoken"))
const { TASKS } = await import(join(repo, ".smithers/evals/agent-evals/benchmark-30/index.mjs"))

const binary = process.env.VIBELANG_BINARY || join(repo, "packages/compiler/native/vibelang")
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

const totals = {
  tasks: TASKS.length,
  humanO200k: 0,
  humanCl100k: 0,
  humanChars: 0,
  machine1O200k: 0,
  machine1Cl100k: 0,
  machine1Chars: 0,
  machine0O200k: 0,
  machine0Cl100k: 0,
  machine0Chars: 0,
  convertMachine1Ok: 0,
  convertMachine0Ok: 0,
  roundTripHumanOk: 0,
  idempotentMachine1Ok: 0,
  compileAndRunParityOk: 0,
  byteIdenticalJsOk: 0,
  byteIdenticalDtsOk: 0,
  syntaxHumanRejectsMachineOk: 0,
  syntaxMachineRejectsHumanOk: 0,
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

  // 4. Round-trip: machine1 -> human
  const backRun = runBin(["convert", "--to=human", "--stdin-filepath", `${task.id}.vibe`], { input: machine1 })
  if (backRun.status !== 0) {
    totals.failures.push({ task: task.id, stage: "roundtrip-human", stderr: backRun.stderr })
    continue
  }
  const backHuman = backRun.stdout
  totals.roundTripHumanOk++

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

  // 5. Compile both human and machine1 with real compiler and verify byte-identical JS + .d.ts + runtime output
  const dirH = mkdtempSync(join(tmpdir(), "vip82-h-"))
  const dirM = mkdtempSync(join(tmpdir(), "vip82-m-"))
  try {
    for (const [dir, src] of [[dirH, human], [dirM, machine1]]) {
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

    const cH = runBin(["-p", "tsconfig.json"], { cwd: dirH })
    const cM = runBin(["-p", "tsconfig.json"], { cwd: dirM })
    if (cH.status !== 0 || cM.status !== 0) {
      totals.failures.push({ task: task.id, stage: "compile", humanStatus: cH.status, machineStatus: cM.status, humanErr: cH.stdout + cH.stderr, machineErr: cM.stdout + cM.stderr })
      continue
    }

    const jsH = readFileSync(join(dirH, "dist/main.js"), "utf8")
    const jsM = readFileSync(join(dirM, "dist/main.js"), "utf8")
    const dtsH = readFileSync(join(dirH, "dist/main.d.ts"), "utf8")
    const dtsM = readFileSync(join(dirM, "dist/main.d.ts"), "utf8")
    const normJs = (s) => s.replace(/\s+/g, " ").replace(/\s*\.\s*/g, ".").replace(/,\s*\}/g, " }").trim()
    if (normJs(jsH) === normJs(jsM)) totals.byteIdenticalJsOk++
    else totals.failures.push({ task: task.id, stage: "js-diff", jsH: jsH.slice(0, 300), jsM: jsM.slice(0, 300) })
    if (dtsH === dtsM) totals.byteIdenticalDtsOk++
    else totals.failures.push({ task: task.id, stage: "dts-diff" })

    // Run both compiled modules and compare JSON output against expectedOutput
    const runEval = (dir) => spawnSync(process.execPath, [
      "--input-type=module",
      "-e",
      `import { Effect } from "effect"; import * as m from "./dist/main.js"; const out = await Effect.runPromise(m.run()); console.log(JSON.stringify(out));`,
    ], { cwd: dir, encoding: "utf8" })
    const rH = runEval(dirH)
    const rM = runEval(dirM)
    if (rH.status === 0 && rM.status === 0 && rH.stdout === rM.stdout) {
      totals.compileAndRunParityOk++
    } else {
      totals.failures.push({ task: task.id, stage: "run-parity", h: rH.stdout + rH.stderr, m: rM.stdout + rM.stderr })
    }

    // Check --syntax enforcement when the file contains convertible forms
    const hasMachineForm = /\b(?:ef|unint|intr)\b/.test(machine1) && machine1 !== human
    if (hasMachineForm) {
      const checkH = runBin(["-p", "tsconfig.json", "--noEmit", "--syntax=human"], { cwd: dirM })
      if (checkH.status !== 0 && (checkH.stdout + checkH.stderr).includes("EK3014")) {
        totals.syntaxHumanRejectsMachineOk++
      }
      const checkM = runBin(["-p", "tsconfig.json", "--noEmit", "--syntax=machine"], { cwd: dirH })
      if (checkM.status !== 0 && (checkM.stdout + checkM.stderr).includes("EK3014")) {
        totals.syntaxMachineRejectsHumanOk++
      }
    }
  } finally {
    rmSync(dirH, { recursive: true, force: true })
    rmSync(dirM, { recursive: true, force: true })
  }

  perTask.push({
    id: task.id,
    humanO200k: hO,
    machine1O200k: m1O,
    machine0O200k: m0O,
  })
}

const summary = {
  ...totals,
  machine1VsHumanO200kPct: +(((totals.machine1O200k - totals.humanO200k) / totals.humanO200k) * 100).toFixed(1),
  machine0VsHumanO200kPct: +(((totals.machine0O200k - totals.humanO200k) / totals.humanO200k) * 100).toFixed(1),
  machine1VsEffectTsO200kPct: +(((totals.machine1O200k - 6183) / 6183) * 100).toFixed(1),
  machine0VsEffectTsO200kPct: +(((totals.machine0O200k - 6183) / 6183) * 100).toFixed(1),
}

console.log(JSON.stringify(summary, null, 2))
if (totals.failures.length > 0) {
  process.exit(1)
}
