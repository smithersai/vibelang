#!/usr/bin/env node
// Prints the AOT parity class of every compiler case. It needs no compiler and
// runs nothing: it is the list of what an AOT run would have to observe and
// what an AOT build would have to assert on the compile.
//
//   node typescript/vibelang/aot-parity/inventory.mjs [--json]
//
// Exit 1 when a case fits no class or no case is wired, 2 for a bad option.
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { casesDir, classifyAll, compileAssertions, describeInventory, inventory, kinds, observations } from "./classify.mjs"

// The parity runner is what runs wired fixtures under AOT. A tree without it
// observes no fixture under AOT, and the report says so.
const defaultRunner = path.join(path.dirname(fileURLToPath(import.meta.url)), "runner.mjs")

// inventoryReport returns the text to print and the exit code.
export function inventoryReport({ root = casesDir, json = false, runnerFile = defaultRunner } = {}) {
  const records = classifyAll(root)
  const counts = inventory(records)
  const parityRunner = fs.existsSync(runnerFile) ? "present" : "absent"
  const code = counts.unclassified > 0 || counts.wired === 0 ? 1 : 0
  if (json) return { code, text: JSON.stringify({ parityRunner, counts, records }, null, 2) + "\n" }
  const pending = Object.entries(counts.pendingByKind).map(([name, count]) => `${name} ${count}`).join(", ")
  const row = (count, text) => `${String(count).padStart(5)}  ${text}`
  const lines = [
    describeInventory(counts),
    parityRunner === "present"
      ? "aot: this inventory runs nothing; aot-parity/runner.mjs runs the wired fixtures"
      : "aot: no fixture runs under AOT from this tree: it has no aot-parity/runner.mjs, and this inventory runs nothing",
    `selection: ${counts.wired} of ${counts.full} executable or error-judged fixtures are wired for a parity runner`,
    ...Object.entries(kinds).map(([name, kind]) => row(counts.byKind[name] ?? 0,
      `${name} (${kind.status}): ${kind.why}` + (name === "normal-pending" && pending ? ` (${pending})` : ""))),
    "normal mode observes at run time, pending cases included:",
    ...Object.entries(observations).map(([name, observation]) => row(counts.byObservation[name] ?? 0,
      `${name} (runs ${observation.runs}): ${observation.what}`)),
    "normal mode asserts on the compile, runnable and pending cases included; an AOT build owes the same, and a run that compares stdout checks none of it:",
    ...Object.entries(compileAssertions).map(([name, what]) => row(counts.byCompile[name] ?? 0,
      `${name} (${counts.wiredCompile[name] ?? 0} wired): ${what}`)),
    ...records.filter((record) => record.kind === "unclassified").map((record) => `FAIL  ${record.name}: unclassified case: ${record.detail}`),
  ]
  if (counts.wired === 0) lines.push("FAIL  discovery found no wired fixture")
  return { code, text: lines.join("\n") + "\n" }
}

// printInventory writes the whole report before it returns. process.stdout is
// asynchronous on a pipe, so console.log followed by process.exit cut the JSON
// at the pipe buffer (131,072 bytes into `--json | jq`). A descriptor that is
// not ready (EAGAIN) is retried.
export function printInventory(options) {
  const { code, text } = inventoryReport(options)
  const bytes = Buffer.from(text)
  for (let at = 0; at < bytes.length;) {
    try { at += fs.writeSync(1, bytes, at) } catch (error) { if (error.code !== "EAGAIN") throw error }
  }
  return code
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const unknown = process.argv.slice(2).filter((arg) => arg !== "--json")
  if (unknown.length > 0) {
    console.error("aot-parity inventory: unknown option " + unknown[0])
    process.exitCode = 2
  } else process.exitCode = printInventory({ json: process.argv.includes("--json") })
}
