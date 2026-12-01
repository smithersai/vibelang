// A release parks on its staging approval, its process is killed with
// SIGKILL, and two later processes answer the questions: the run resumes from
// the SQLite file each time. Run `bun run build` first.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const entry = fileURLToPath(new URL("../dist/entry.js", import.meta.url))
const directory = mkdtempSync(join(tmpdir(), "approval-"))

// Runs one process. With `killAt`, sends SIGKILL as soon as that line is
// printed; otherwise waits for the process to exit by itself.
const run = (args, killAt) =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [entry, ...args], {
      env: { ...process.env, APPROVAL_DIR: directory },
      stdio: ["ignore", "pipe", "pipe"]
    })
    let output = ""
    let errors = ""
    const timer = setTimeout(() => {
      child.kill("SIGKILL")
      reject(new Error(`timed out: ${args.join(" ")}\n${output}${errors}`))
    }, 30_000)
    child.stdout.on("data", (chunk) => {
      output += chunk
      if (killAt !== undefined && output.includes(killAt)) child.kill("SIGKILL")
    })
    child.stderr.on("data", (chunk) => { errors += chunk })
    child.on("close", (code, signal) => {
      clearTimeout(timer)
      resolve({ output, errors, code, signal })
    })
  })

try {
  const parked = await run(["park", "v3"], "parked: deploy v3 to staging")
  assert.equal(parked.signal, "SIGKILL")
  console.log("ok parked on the staging approval, then killed")

  const staging = await run(["answer", "v3", "staging", "yes"])
  assert.equal(staging.code, 0, staging.errors)
  assert.equal(staging.output, "answered: staging yes\nparked: deploy v3 to production\n")
  console.log("ok a new process answered staging and the run parked on production")

  const again = await run(["park", "v3"], "parked: deploy v3 to production")
  assert.equal(again.signal, "SIGKILL")
  assert.equal(again.output, "parked: deploy v3 to production\n")
  console.log("ok a restart asks production, not staging, again")

  const production = await run(["answer", "v3", "production", "yes"])
  assert.equal(production.code, 0, production.errors)
  assert.equal(production.output, "answered: production yes\nresult: released v3\n")
  console.log("ok a new process answered production and the release ran")

  const late = await run(["answer", "v3", "production", "no"])
  assert.equal(late.code, 1)
  assert.match(late.output + late.errors, /HumanAnswerInvalid/)
  const finished = await run(["park", "v3"])
  assert.equal(finished.output, "result: released v3\n")
  console.log("ok a late answer is refused and the recorded result stands")
} finally {
  rmSync(directory, { recursive: true, force: true })
}
