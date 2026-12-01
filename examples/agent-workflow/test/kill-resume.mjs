// Kills the workflow's process twice, with SIGKILL, and resumes it each time:
// once while it is parked on the durable timer and once while it is parked on
// the signal. A third process delivers the signal. Every task must have run
// exactly once across the four processes. Run `bun run build` first.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const entry = fileURLToPath(new URL("../dist/entry.js", import.meta.url))
const directory = mkdtempSync(join(tmpdir(), "agent-workflow-"))
const goal = "write the release notes"
const effects = () => readFileSync(join(directory, "effects.log"), "utf8").trim().split("\n")

// Runs one process. With `killAt`, sends SIGKILL as soon as that line is
// printed; otherwise waits for the process to exit by itself.
const run = (args, killAt) =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [entry, ...args], {
      env: { ...process.env, AGENT_WORKFLOW_DIR: directory },
      stdio: ["ignore", "pipe", "inherit"]
    })
    let output = ""
    const timer = setTimeout(() => {
      child.kill("SIGKILL")
      reject(new Error(`timed out: ${args.join(" ")}\n${output}`))
    }, 30_000)
    child.stdout.on("data", (chunk) => {
      output += chunk
      if (killAt !== undefined && output.includes(killAt)) child.kill("SIGKILL")
    })
    child.on("close", (code, signal) => {
      clearTimeout(timer)
      resolve({ output, code, signal })
    })
  })

const published = `result: published "Report on ${goal}: context, risks, next steps" (approved by grace)`

try {
  const first = await run(["run", goal], "waiting: timer")
  assert.equal(first.signal, "SIGKILL")
  assert.deepEqual(effects(), [`outline: ${goal}`, "research: rate limited", "research: 3 sections"])
  console.log("ok killed on the durable timer, after one retry of Research")

  const second = await run(["run", goal], "waiting: event reviewed")
  assert.equal(second.signal, "SIGKILL")
  assert.deepEqual(effects(), [`outline: ${goal}`, "research: rate limited", "research: 3 sections", "draft: written"])
  console.log("ok resumed without repeating a finished task, then killed on the signal wait")

  const third = await run(["approve", goal, "grace"])
  assert.equal(third.code, 0)
  assert.ok(third.output.includes(published), third.output)
  console.log("ok a third process delivered the signal and the run finished")

  const fourth = await run(["run", goal])
  assert.equal(fourth.code, 0)
  assert.ok(fourth.output.includes(published), fourth.output)
  assert.deepEqual(effects(), [
    `outline: ${goal}`,
    "research: rate limited",
    "research: 3 sections",
    "draft: written",
    "publish: approved by grace"
  ])
  console.log("ok the same input joins the finished run: every task ran exactly once")
} finally {
  rmSync(directory, { recursive: true, force: true })
}
