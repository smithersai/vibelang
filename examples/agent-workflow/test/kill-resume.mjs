// Kills the workflow's process with SIGKILL and resumes it: inside the durable
// timer, on the signal wait, and inside the irreversible Publish task after
// its publication reached the destination. Each kill waits for the journal
// line that records the wait, so no assertion depends on how fast a process
// starts or is scheduled. The timer of the primary run is an hour long, so
// it cannot fire in the process that is killed inside it; the process that
// recovers it, and every process after it, runs with its clock moved forward
// to just before the wake time. It asserts the persisted order of events and how often each task
// ran; exact wake-time arithmetic is held on a controlled clock in
// typescript/vibelang/cases. Run `bun run build` first.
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
const hour = 3_600_000
// The clock of every process from the recovery on, so that time in this
// directory never runs backwards past a timer that has ended.
const clock = {}

// What the tasks of one goal left in effects.log, as "<task> <outcome>": one
// per attempt. Each line is one JSON record, compared by its exact goal and,
// when two runs share the goal, by the cooldown that tells them apart.
const effects = (goal, cooldownMs) => {
  const file = join(directory, "effects.log")
  if (!existsSync(file)) return []
  return readFileSync(file, "utf8").split("\n").filter((line) => line !== "").map((line) => JSON.parse(line))
    .filter((attempt) => attempt.goal === goal && (cooldownMs === undefined || attempt.cooldownMs === cooldownMs))
    .map((attempt) => `${attempt.task} ${attempt.outcome}`)
}
// What Publish's destination holds: one receipt per idempotency key.
const published = () => {
  const destination = join(directory, "published")
  if (!existsSync(destination)) return []
  return readdirSync(destination).filter((name) => name.endsWith(".json")).sort()
    .map((name) => JSON.parse(readFileSync(join(destination, name), "utf8")))
}

// Runs one process. With `killAt`, sends SIGKILL as soon as output matches
// it; otherwise waits for the process to exit by itself.
const run = (args, killAt, env = {}) =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [entry, ...args], {
      env: { ...process.env, AGENT_WORKFLOW_DIR: directory, AGENT_WORKFLOW_COOLDOWN_MS: String(hour), ...clock, ...env },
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
      if (killAt !== undefined && killAt.test(output)) child.kill("SIGKILL")
    })
    child.stderr.on("data", (chunk) => { errors += chunk })
    child.on("close", (code, signal) => {
      clearTimeout(timer)
      resolve({ output, errors, code, signal })
    })
  })

// A refused command exits nonzero, says why and prints nothing else.
const refused = async (args, reason) => {
  const result = await run(args)
  assert.notEqual(result.code, 0, `${args.join(" ")} must fail\n${result.output}`)
  assert.equal(result.output, "")
  assert.match(result.errors, reason)
}

// Journal lines: `journal: <seq> <time> <event> [<step>] [until <wake time>]`.
const parse = (output) =>
  output.split("\n").filter((line) => line.startsWith("journal: ")).map((line) => {
    const [, seq, at, event, step, until] = /^journal: (\d+) (\S+) (\S+)(?: (.*?))??(?: until (\S+))?$/.exec(line) ?? assert.fail(line)
    return { seq: Number(seq), at: Date.parse(at), event, step, wakeAt: until === undefined ? undefined : Date.parse(until) }
  })
const journal = async (target) => {
  const result = await run(["journal", target])
  assert.equal(result.code, 0, result.errors)
  return parse(result.output)
}
// What `journal` says the runs it printed are parked on now.
const waiting = async (target) => {
  const result = await run(["journal", target])
  assert.equal(result.code, 0, result.errors)
  return result.output.split("\n").filter((line) => line.startsWith("waiting: "))
}
// How often the journal records that a task started.
const starts = (entries, task) => entries.filter((entry) => entry.event === "StepStarted" && entry.step?.startsWith(`${task}/`)).length
const idOf = (output) => (/^run (\S+)\n/.exec(output) ?? assert.fail(output))[1]

// The journal lines that record a wait and the suspension that follows it. A
// kill follows the suspension, so both entries are in the store when the
// process dies.
const timerRegistered = /journal: \d+ \S+ ClockScheduled Durable\.sleep#1 until \S+\n(?:.*\n)*?journal: \d+ \S+ RunSuspended\n/
const parkedOnReview = /StepStarted Durable\.signal\/reviewed\/wait\n(?:.*\n)*?journal: \d+ \S+ RunSuspended\n/

// Runs `goal` until it is parked on the review, kills it and returns its id.
const park = async (goal, cooldownMs = "50") => {
  const result = await run(["run", goal], parkedOnReview, { AGENT_WORKFLOW_COOLDOWN_MS: cooldownMs })
  assert.equal(result.signal, "SIGKILL", result.output + result.errors)
  return idOf(result.output)
}

const beforeTimer = ["Outline done", "Research rate limited", "Research done"]
const beforeReview = [...beforeTimer, "Draft done"]
const report = (goal) => `Report on ${goal}: context, risks, next steps`
// Publish's idempotency key: the run's whole input and its report.
const key = (goal, cooldownMs) => `publish:${goal.length}:${goal}:${cooldownMs}:${report(goal)}`
const result = `result: published "${report(goal)}" (approved by grace)`

try {
  await refused(["rnu", goal], /unknown command rnu/)
  await refused(["run"], /usage: run <goal>/)
  // A name that every object inherits is not a command either.
  for (const inherited of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
    await refused([inherited, "alpha"], new RegExp(`unknown command ${inherited}`))
  }
  assert.deepEqual(readdirSync(directory), [], "a refused command opens no store")
  console.log("ok an unknown, inherited or incomplete command exits nonzero and starts nothing")

  // Kill 1: inside the durable timer, once the journal holds its wake time.
  // The timer is an hour long and the process is killed within the 30 s the
  // helper allows, so it cannot have fired there however late the kill lands.
  const first = await run(["run", goal], timerRegistered)
  assert.equal(first.signal, "SIGKILL")
  const timer = parse(first.output).find((entry) => entry.event === "StepStarted" && entry.step === "Durable.sleep#1")
  assert.ok(Number.isFinite(timer?.wakeAt), first.output)
  // The store the dead process left: the timer is open and Draft has not run.
  const pending = await journal(goal)
  assert.deepEqual(await waiting(goal), [`waiting: timer Durable.sleep#1 until ${new Date(timer.wakeAt).toISOString()}`])
  assert.equal(pending.at(-1).event, "RunSuspended", JSON.stringify(pending))
  assert.equal(pending.filter((entry) => entry.step?.startsWith("DurableClock/") || entry.step?.endsWith("/elapsed")).length, 0, "the timer must still be pending")
  assert.equal(starts(pending, "Draft"), 0)
  assert.deepEqual(effects(goal), beforeTimer)
  console.log(`ok killed inside the durable timer: it is open in the store, due ${new Date(timer.wakeAt).toISOString()}, and Draft has not started`)

  // Kill 2: on the signal wait. The recovering process has its clock moved
  // forward to one second before the wake time. Whether it reaches the timer
  // before or after that moment, the journal must hold the one timer the
  // first process recorded, then its firing, then Draft, and no finished
  // task twice.
  clock.AGENT_WORKFLOW_CLOCK_SKEW_MS = String(timer.wakeAt - Date.now() - 1000)
  const second = await run(["run", goal], parkedOnReview)
  assert.equal(second.signal, "SIGKILL")
  assert.equal(idOf(second.output), idOf(first.output))
  const entries = await journal(goal)
  assert.deepEqual(entries.map((entry) => entry.seq), entries.map((_, index) => index + 1))
  const timers = entries.filter((entry) => entry.event === "StepStarted" && entry.step === "Durable.sleep#1")
  assert.deepEqual(timers, [timer], "recovery must keep the recorded timer, not record another")
  // The timer ends by its clock firing, or, in a process that starts after
  // the wake time, by the engine finding it elapsed.
  const fired = entries.filter((entry) =>
    (entry.event === "DeferredDone" && entry.step === "DurableClock/Durable.sleep#1") ||
    (entry.event === "StepStarted" && entry.step === "Durable.sleep#1/elapsed"))
  assert.ok(fired.length >= 1, JSON.stringify(entries))
  const draft = entries.filter((entry) => entry.event === "StepStarted" && entry.step?.startsWith("Draft/"))
  assert.equal(draft.length, 1, JSON.stringify(entries))
  // One-sided bounds, so they hold however late anything ran: nothing is early.
  for (const end of fired) {
    assert.ok(timer.seq < end.seq && end.seq < draft[0].seq, "the timer ends between its start and Draft")
    assert.ok(end.at >= timer.wakeAt, `the timer ended at ${end.at}, before it was due at ${timer.wakeAt}`)
  }
  assert.ok(draft[0].at >= timer.wakeAt, `Draft started at ${draft[0].at}, before the timer was due at ${timer.wakeAt}`)
  assert.deepEqual([starts(entries, "Outline"), starts(entries, "Research"), starts(entries, "Publish")], [1, 2, 0])
  assert.deepEqual(effects(goal), beforeReview)
  console.log("ok resumed with the recorded timer, Draft started after it fired, no finished task ran again; killed on the signal wait")

  const typo = "write the release note"
  await refused(["aprove", goal, "grace"], /unknown command aprove/)
  await refused(["approve", goal], /usage: approve <goal\|run id> <reviewer>/)
  await refused(["approve", typo, "grace"], /no run for "write the release note" is waiting for a review/)
  await refused(["journal", typo], /no run for "write the release note"/)
  assert.deepEqual(effects(typo), [])
  assert.deepEqual(published(), [])
  assert.equal(starts(await journal(goal), "Publish"), 0)
  console.log("ok a misspelled command, a missing reviewer and an unknown goal publish nothing and create no run")

  // Kill 3: inside Publish, after the publication reached its destination
  // and before the task returned, so the journal holds no result for it.
  const third = await run(["approve", goal, "grace"], /fault: stalled after publish\n/, { AGENT_WORKFLOW_FAULT: "after-publish" })
  assert.equal(third.signal, "SIGKILL")
  assert.deepEqual(effects(goal), [...beforeReview, "Publish delivered"])
  const publication = published()
  assert.deepEqual(publication, [{ key: key(goal, hour), reviewer: "grace" }])
  console.log("ok killed inside Publish, after its publication was delivered")

  // The engine runs the unfinished task again; its destination deduplicates.
  const fourth = await run(["run", goal])
  assert.equal(fourth.code, 0, fourth.errors)
  assert.ok(fourth.output.includes(result), fourth.output)
  assert.deepEqual(effects(goal), [...beforeReview, "Publish delivered", "Publish already delivered"])
  assert.deepEqual(published(), publication)
  console.log("ok Publish ran a second time after the restart and its destination kept the one publication")

  const fifth = await run(["run", goal])
  assert.equal(fifth.code, 0, fifth.errors)
  assert.ok(fifth.output.includes(result), fifth.output)
  assert.deepEqual(effects(goal), [...beforeReview, "Publish delivered", "Publish already delivered"])
  assert.deepEqual(published(), publication)
  const finished = parse(fifth.output)
  assert.deepEqual([starts(finished, "Outline"), starts(finished, "Research"), starts(finished, "Draft"), starts(finished, "Publish")], [1, 2, 1, 2])
  console.log("ok the same input joins the finished run and runs no task")

  // A second goal in the same directory fails and retries by itself.
  await park(other)
  assert.deepEqual(effects(other), beforeReview)
  const sixth = await run(["approve", other, "ada"])
  assert.equal(sixth.code, 0, sixth.errors)
  assert.ok(sixth.output.includes(`result: published "${report(other)}" (approved by ada)`), sixth.output)
  assert.deepEqual(effects(other), [...beforeReview, "Publish delivered"])
  assert.equal(published().length, 2)
  console.log("ok a second goal in the same directory got its own failed attempt and retry")

  // Two runs share a goal: the cooldown is part of the input. A review by
  // goal cannot say which one it means, so it is refused; a run id can.
  const twins = [await park("alpha", "50"), await park("alpha", "60")]
  assert.notEqual(twins[0], twins[1])
  await refused(["approve", "alpha", "grace"], new RegExp(`2 runs for "alpha" are waiting for a review; name one by its run id: (${twins[0]}, ${twins[1]}|${twins[1]}, ${twins[0]})`))
  assert.equal(published().length, 2)
  assert.deepEqual(effects("alpha").filter((attempt) => attempt.startsWith("Publish")), [])
  const held = await run(["hold", twins[0], "ada"])
  assert.equal(held.code, 0, held.errors)
  assert.ok(held.output.includes(`review: ada held run ${twins[0]}\n`) && held.output.includes("result: held by ada\n"), held.output)
  assert.equal(published().length, 2)
  // The held run is finished and takes no second answer. One run is left
  // parked, so the goal names it again.
  await refused(["approve", twins[0], "grace"], /no run for "\S+" is waiting for a review/)
  // Each of the two runs failed its own first attempt of Research.
  for (const [twin, cooldownMs] of [[twins[0], 50], [twins[1], 60]]) {
    assert.equal(starts(await journal(twin), "Research"), 2, `run ${twin} must retry Research itself`)
    assert.deepEqual(effects("alpha", cooldownMs).slice(0, 4), beforeReview)
  }

  // A run takes the id of the finished run as its goal and parks. The id
  // still names the finished run alone, so a late approval of it is refused
  // and the parked run stays parked and unpublished.
  const impostor = await park(twins[0])
  assert.notEqual(impostor, twins[0])
  await refused(["approve", twins[0], "grace"], /no run for "\S+" is waiting for a review/)
  await refused(["hold", twins[0], "grace"], /no run for "\S+" is waiting for a review/)
  assert.deepEqual(await waiting(impostor), ["waiting: event reviewed"])
  assert.equal(starts(await journal(impostor), "Publish"), 0)
  assert.equal(published().length, 2)
  const byId = await run(["journal", twins[0]])
  assert.deepEqual(byId.output.split("\n").filter((line) => line.startsWith("run ")), [`run ${twins[0]}`])
  const late = await run(["hold", impostor, "ada"])
  assert.equal(late.code, 0, late.errors)
  assert.ok(late.output.includes(`review: ada held run ${impostor}\n`), late.output)
  console.log("ok the id of a finished run never answers for a parked run that took it as its goal")

  const approved = await run(["approve", "alpha", "grace"])
  assert.equal(approved.code, 0, approved.errors)
  assert.ok(approved.output.includes(`review: grace approved run ${twins[1]}\n`), approved.output)
  assert.ok(approved.output.includes(`result: published "${report("alpha")}" (approved by grace)`), approved.output)
  assert.equal(starts(await journal(twins[0]), "Publish"), 0)
  assert.equal(starts(await journal(twins[1]), "Publish"), 1)
  assert.equal(published().length, 3)
  console.log("ok a goal that two parked runs share is refused, and each run is answered by its id")

  // Two keys that differ only in punctuation are two publications.
  for (const [similar, reviewer] of [["ship-it", "ada"], ["ship it", "grace"]]) {
    await park(similar)
    const shipped = await run(["approve", similar, reviewer])
    assert.equal(shipped.code, 0, shipped.errors)
    assert.ok(shipped.output.includes(`result: published "${report(similar)}" (approved by ${reviewer})`), shipped.output)
  }
  assert.equal(published().length, 5)
  assert.ok(published().some((receipt) => receipt.key === key("ship it", 50) && receipt.reviewer === "grace"))
  console.log("ok two goals whose keys differ only in punctuation were each published")

  // A goal and a reviewer that hold a newline are one record each.
  const lines = "summarise\nthe incident"
  await park(lines)
  assert.deepEqual(effects(lines), beforeReview)
  const multi = await run(["approve", lines, "grace\nhopper"])
  assert.equal(multi.code, 0, multi.errors)
  assert.ok(multi.output.includes(`result: published "${report(lines)}" (approved by grace\nhopper)\n`), multi.output)
  assert.deepEqual(effects(lines), [...beforeReview, "Publish delivered"])
  assert.ok(published().some((receipt) => receipt.key === key(lines, 50) && receipt.reviewer === "grace\nhopper"))
  assert.equal(published().length, 6)
  console.log("ok a goal and a reviewer with a newline retried once and were published unchanged")

  // Two runs share a goal and so a report, and each is approved by its id by
  // a different reviewer. Each publishes under its own key: the second must
  // not read back the first one's receipt and report the wrong reviewer.
  const pair = [[await park("beta", "50"), 50, "ada"], [await park("beta", "60"), 60, "grace"]]
  for (const [id, cooldownMs, reviewer] of pair) {
    const each = await run(["approve", id, reviewer])
    assert.equal(each.code, 0, each.errors)
    assert.ok(each.output.includes(`review: ${reviewer} approved run ${id}\n`), each.output)
    assert.ok(each.output.includes(`result: published "${report("beta")}" (approved by ${reviewer})\n`), each.output)
    assert.deepEqual(effects("beta", cooldownMs), [...beforeReview, "Publish delivered"])
    assert.deepEqual(published().filter((receipt) => receipt.key === key("beta", cooldownMs)), [{ key: key("beta", cooldownMs), reviewer }])
  }
  assert.equal(published().length, 8)
  console.log("ok two approved runs of one goal each published under its own key and kept its own reviewer")

  assert.deepEqual(effects(goal), [...beforeReview, "Publish delivered", "Publish already delivered"])
  console.log("ok Research retried once in every run; no completed task repeated across the tested restarts; Publish ran twice for the run killed inside it and each key was published once")
} finally {
  rmSync(directory, { recursive: true, force: true })
}
