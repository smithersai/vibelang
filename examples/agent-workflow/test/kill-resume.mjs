// Kills the workflow's process three times with SIGKILL and resumes it each
// time: inside the durable timer, on the signal wait, and inside the
// irreversible Publish task after its publication reached the destination.
// It asserts that the timer keeps the wake time it recorded, that Draft does
// not start before it, that no finished task runs again, that Publish
// delivers once, and that a second goal in the same directory gets its own
// retry. Run `bun run build` first.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const entry = fileURLToPath(new URL("../dist/entry.js", import.meta.url))
const directory = mkdtempSync(join(tmpdir(), "agent-workflow-"))
const goal = "write the release notes"
const other = "plan the launch"

// The lines the tasks of one goal left in effects.log: one per attempt.
const effects = (goal) =>
  readFileSync(join(directory, "effects.log"), "utf8").trim().split("\n").filter((line) => line.includes(goal))
// What Publish's destination holds: one file per idempotency key.
const published = () => {
  const destination = join(directory, "published")
  if (!existsSync(destination)) return []
  return readdirSync(destination).sort().map((name) => readFileSync(join(destination, name), "utf8"))
}

// Runs one process. With `killAt`, sends SIGKILL as soon as output matches
// it; otherwise waits for the process to exit by itself.
const run = (args, killAt, env = {}) =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [entry, ...args], {
      env: { ...process.env, AGENT_WORKFLOW_DIR: directory, AGENT_WORKFLOW_COOLDOWN_MS: "3000", ...env },
      stdio: ["ignore", "pipe", "pipe"]
    })
    let output = ""
    let errors = ""
    let killedAt
    const timer = setTimeout(() => {
      child.kill("SIGKILL")
      reject(new Error(`timed out: ${args.join(" ")}\n${output}${errors}`))
    }, 30_000)
    child.stdout.on("data", (chunk) => {
      output += chunk
      if (killAt !== undefined && killedAt === undefined && killAt.test(output)) {
        killedAt = Date.now()
        child.kill("SIGKILL")
      }
    })
    child.stderr.on("data", (chunk) => { errors += chunk })
    child.on("close", (code, signal) => {
      clearTimeout(timer)
      resolve({ output, errors, code, signal, killedAt })
    })
  })

// A refused command exits nonzero, says why and prints nothing else.
const refused = async (args, reason) => {
  const result = await run(args)
  assert.notEqual(result.code, 0, `${args.join(" ")} must fail\n${result.output}`)
  assert.equal(result.output, "")
  assert.match(result.errors, reason)
}

// The run's journal: `journal: <seq> <time> <event> [<step>] [until <wake time>]`.
const journal = async (goal) => {
  const result = await run(["journal", goal])
  assert.equal(result.code, 0, result.errors)
  return result.output.trim().split("\n").map((line) => {
    const [, seq, at, event, step, until] = /^journal: (\d+) (\S+) (\S+)(?: (.*?))??(?: until (\S+))?$/.exec(line) ?? assert.fail(line)
    return { seq: Number(seq), at: Date.parse(at), event, step, wakeAt: until === undefined ? undefined : Date.parse(until) }
  })
}

const notes = `${goal}: context, risks, next steps`
const beforeTimer = [`outline: ${goal}`, `research: rate limited: ${goal}`, `research: ${notes}`]
const result = `result: published "Report on ${notes}" (approved by grace)`

try {
  await refused(["rnu", goal], /unknown command rnu/)
  await refused(["run"], /usage: run <goal>/)
  assert.equal(existsSync(join(directory, "effects.log")), false)
  console.log("ok an unknown or incomplete command exits nonzero and starts nothing")

  // Kill 1: inside the durable timer. The wake time comes from the journal.
  const first = await run(["run", goal], /waiting: timer until \S+\n/)
  assert.equal(first.signal, "SIGKILL")
  const [timerLine, wake] = /waiting: timer until (\S+)\n/.exec(first.output)
  const wakeAt = Date.parse(wake)
  assert.deepEqual(effects(goal), beforeTimer)
  assert.ok(Date.now() < wakeAt, "the process must die and restart inside the cooldown for this test to mean anything")
  console.log(`ok killed inside the durable timer due ${wake}, after one retry of Research`)

  // Kill 2: on the signal wait. The resumed process shows the same wake time.
  const second = await run(["run", goal], /waiting: event reviewed\n/)
  assert.equal(second.signal, "SIGKILL")
  assert.ok(second.output.includes(timerLine), `the resumed run must wait for the recorded wake time ${wake}\n${second.output}`)
  assert.deepEqual(effects(goal), [...beforeTimer, `draft: ${notes}`])
  const entries = await journal(goal)
  // The wait is recorded once with the wake time the first process printed,
  // and the engine's clock is scheduled once: recovery neither replaced nor
  // reset it. The clock is set a moment after the wait is recorded, never before.
  const waits = entries.filter((entry) => entry.event === "StepStarted" && entry.wakeAt !== undefined)
  assert.deepEqual(waits.map((entry) => entry.wakeAt), [wakeAt])
  const clocks = entries.filter((entry) => entry.event === "ClockScheduled")
  assert.equal(clocks.length, 1, JSON.stringify(clocks))
  assert.ok(clocks[0].wakeAt >= wakeAt && clocks[0].wakeAt - wakeAt < 250, `the clock is due at ${clocks[0].wakeAt}, the wait at ${wakeAt}`)
  assert.ok(clocks[0].at < first.killedAt, "the clock was scheduled by the process that was killed")
  const draft = entries.filter((entry) => entry.event === "StepStarted" && /Draft/.test(entry.step ?? ""))
  assert.equal(draft.length, 1, JSON.stringify(entries))
  assert.ok(draft[0].at >= wakeAt, `Draft started at ${draft[0].at}, before the timer was due at ${wakeAt}`)
  console.log("ok resumed with the recorded wake time, Draft started after it, no finished task ran again; killed on the signal wait")

  await refused(["aprove", goal, "grace"], /unknown command aprove/)
  await refused(["approve", goal], /usage: approve <goal> <reviewer>/)
  await refused(["approve", "write the release note", "grace"], /no run for "write the release note" is waiting for a review/)
  assert.deepEqual(published(), [])
  assert.deepEqual(effects("write the release note\n"), [])
  console.log("ok a misspelled command, a missing reviewer and an unknown goal publish nothing and start nothing")

  // Kill 3: inside Publish, after the publication reached its destination
  // and before the task returned, so the journal holds no result for it.
  const third = await run(["approve", goal, "grace"], /fault: stalled after publish\n/, { AGENT_WORKFLOW_FAULT: "after-publish" })
  assert.equal(third.signal, "SIGKILL")
  assert.ok(third.output.includes("  publish: approved by grace\n"), third.output)
  const publication = published()
  assert.equal(publication.length, 1)
  console.log("ok killed inside Publish, after its publication was delivered")

  // The engine runs the unfinished task again; its destination deduplicates.
  const fourth = await run(["run", goal])
  assert.equal(fourth.code, 0, fourth.errors)
  assert.ok(fourth.output.includes("  publish: already delivered, approved by grace\n"), fourth.output)
  assert.ok(fourth.output.includes(result), fourth.output)
  assert.deepEqual(published(), publication)
  console.log("ok Publish ran again after the restart and its destination kept one publication")

  const fifth = await run(["run", goal])
  assert.equal(fifth.code, 0, fifth.errors)
  assert.ok(fifth.output.includes(result), fifth.output)
  assert.ok(!fifth.output.includes("publish:"), fifth.output)
  assert.deepEqual(effects(goal), [...beforeTimer, `draft: ${notes}`])
  assert.deepEqual(published(), publication)
  console.log("ok the same input joins the finished run and runs no task")

  // A second goal in the same directory fails and retries by itself.
  const sixth = await run(["run", other], /waiting: event reviewed\n/, { AGENT_WORKFLOW_COOLDOWN_MS: "100" })
  assert.equal(sixth.signal, "SIGKILL")
  const otherNotes = `${other}: context, risks, next steps`
  assert.deepEqual(effects(other), [`outline: ${other}`, `research: rate limited: ${other}`, `research: ${otherNotes}`, `draft: ${otherNotes}`])
  const seventh = await run(["approve", other, "ada"])
  assert.equal(seventh.code, 0, seventh.errors)
  assert.ok(seventh.output.includes(`result: published "Report on ${otherNotes}" (approved by ada)`), seventh.output)
  assert.equal(published().length, 2)
  assert.deepEqual(effects(goal), [...beforeTimer, `draft: ${notes}`])
  console.log("ok a second goal in the same directory got its own failed attempt and retry")

  console.log("ok Research retried once per goal; no completed task repeated across the tested restarts; each goal was published once")
} finally {
  rmSync(directory, { recursive: true, force: true })
}
