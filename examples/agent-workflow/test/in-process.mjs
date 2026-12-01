// What the property tests share: the compiled command line run inside this
// process. Each call is one process's worth of the program: `main` with its
// own services, arguments, environment and engine over the workspace's SQLite
// file. Interrupting a call is its kill: nothing it had not stored survives.
// Two hundred generated cases start thousands of commands, which is why they
// are not child processes; test/kill-resume.mjs holds the real SIGKILL.
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as NodeServices from "@effect/platform-node/NodeServices"
import * as ConfigProvider from "effect/ConfigProvider"
import * as Console from "effect/Console"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Stdio from "effect/Stdio"
import { main } from "../dist/main.js"

export const seed = 20261201
export const numRuns = 200

// Runs one generated case in a workspace of its own and removes it.
export const inWorkspace = async (check) => {
  const directory = mkdtempSync(join(tmpdir(), "agent-workflow-property-"))
  try {
    return await check(directory)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

// Runs one command line. With `killAt`, interrupts it as soon as its output
// matches; otherwise waits for it to end. `code` is the exit status.
export const run = async (directory, args, { killAt, env = {} } = {}) => {
  let output = ""
  let errors = ""
  let matched = () => {}
  const reached = new Promise((resolve) => { matched = resolve })
  const console_ = {
    ...globalThis.console,
    log: (...words) => {
      output += `${words.join(" ")}\n`
      if (killAt?.test(output)) matched("killed")
    },
    error: (...words) => { errors += `${words.join(" ")}\n` }
  }
  const config = ConfigProvider.fromEnvRecord({ AGENT_WORKFLOW_DIR: directory, AGENT_WORKFLOW_COOLDOWN_MS: "1", ...env })
  const program = Effect.map(Effect.exit(main()), (exit) => exit._tag === "Success" ? 0 : 1)
  const fiber = Effect.runFork(program.pipe(
    Effect.provide(Stdio.layerTest({ args: Effect.succeed(args) })),
    Effect.provide(NodeServices.layer),
    Effect.provideService(Console.Console, console_),
    Effect.provideService(ConfigProvider.ConfigProvider, config)
  ))
  const done = Effect.runPromise(Fiber.join(fiber))
  const first = await Promise.race([done, reached])
  if (first !== "killed") return { output, errors, code: first, killed: false }
  done.catch(() => {})
  await Effect.runPromise(Fiber.interrupt(fiber))
  return { output, errors, code: undefined, killed: true }
}

const parkedOnReview = /StepStarted Durable\.signal\/reviewed\/wait\n(?:.*\n)*?journal: \d+ \S+ RunSuspended\n/
export const idOf = (output) => (/^run (\S+)\n/.exec(output) ?? assert.fail(output))[1]
export const report = (goal) => `Report on ${goal}: context, risks, next steps`

// Research fails its first attempt and backs off 100 ms, which kill-resume.mjs
// tests. These properties are about what happens after the review, so the
// workspace already holds that failed attempt for the run.
export const skipRateLimit = (directory, goal, cooldownMs) => {
  const attempt = { task: "Research", goal, outcome: "rate limited" }
  const lines = [attempt, { task: "Research", goal, cooldownMs, outcome: "rate limited" }].map((attempt) => `${JSON.stringify(attempt)}\n`)
  appendFileSync(join(directory, "effects.log"), lines.join(""))
}

// Runs `goal` until it is parked on the review, kills it and returns its id.
export const park = async (directory, goal, cooldownMs) => {
  skipRateLimit(directory, goal, cooldownMs)
  const result = await run(directory, ["run", goal], { killAt: parkedOnReview, env: { AGENT_WORKFLOW_COOLDOWN_MS: String(cooldownMs) } })
  assert.ok(result.killed, `run ${JSON.stringify(goal)} did not park on its review\n${result.output}${result.errors}`)
  return idOf(result.output)
}

// The attempts of Publish in effects.log, one per time the task really ran.
export const publishes = (directory) => {
  const file = join(directory, "effects.log")
  if (!existsSync(file)) return []
  return readFileSync(file, "utf8").split("\n").filter((line) => line !== "").map((line) => JSON.parse(line))
    .filter((attempt) => attempt.task === "Publish")
}

// What Publish's destination holds: one receipt per publication.
export const published = (directory) => {
  const destination = join(directory, "published")
  if (!existsSync(destination)) return []
  return readdirSync(destination).filter((name) => name.endsWith(".json")).sort()
    .map((name) => JSON.parse(readFileSync(join(destination, name), "utf8")))
}

// The receipt an earlier build left for `goal`: keyed by the report alone,
// in the file named by the SHA-256 of that key.
export const legacyKey = (goal) => `publish:${report(goal)}`
export const writeLegacyReceipt = (directory, goal, reviewer) => {
  const destination = join(directory, "published")
  mkdirSync(destination, { recursive: true })
  const key = legacyKey(goal)
  writeFileSync(join(destination, `${createHash("sha256").update(key).digest("hex")}.json`), JSON.stringify({ key, reviewer }))
}

// Brings a workspace to a generated state. Each spec is one run: its goal (a
// string, or `{ idOf: n }` for the printed id of the n-th run), its cooldown
// and whether it is still parked on its review or was held or approved by its
// id. A run is finished before any later run can take its id as a goal.
export const prepare = async (directory, specs) => {
  const runs = []
  for (const spec of specs) {
    const goal = typeof spec.goal === "string" ? spec.goal : runs[spec.goal.idOf % runs.length].id
    const id = await park(directory, goal, spec.cooldownMs)
    if (spec.state !== "parked") {
      const finished = await run(directory, [spec.state === "held" ? "hold" : "approve", id, "setup"])
      assert.equal(finished.code, 0, finished.errors)
    }
    runs.push({ id, goal, cooldownMs: spec.cooldownMs, state: spec.state })
  }
  return runs
}

// The parked runs a review of `target` may reach: the run with that id and
// no other, whatever state it is in; only when no run has that id, the runs
// whose goal it is.
export const namedBy = (runs, target) => {
  const byId = runs.filter((run) => run.id === target)
  return (byId.length > 0 ? byId : runs.filter((run) => run.goal === target)).filter((run) => run.state === "parked")
}

const reviewLines = (output) => output.split("\n").filter((line) => line.startsWith("review: "))

// Sends one review and holds it to the model: it reaches the one parked run
// the target names, or it is refused, prints nothing and publishes nothing.
// Returns the run it reached.
export const review = async (directory, runs, { verb, target, reviewer }) => {
  const named = namedBy(runs, target)
  const before = { publishes: publishes(directory), published: published(directory) }
  const result = await run(directory, [verb, target, reviewer])
  const said = `${verb} ${JSON.stringify(target)} with ${JSON.stringify(runs)}`
  if (named.length !== 1) {
    assert.equal(result.code, 1, `${said} must be refused\n${result.output}`)
    assert.equal(result.output, "", `${said} is refused and must print nothing`)
    assert.match(result.errors, named.length === 0 ? /^no run for ".*" is waiting for a review\n$/s : new RegExp(`^${named.length} runs for ".*" are waiting for a review; name one by its run id: `, "s"))
    for (const run of named) assert.ok(result.errors.includes(run.id), `${said} must list ${run.id}`)
    assert.deepEqual({ publishes: publishes(directory), published: published(directory) }, before, `${said} is refused and must publish nothing`)
    return undefined
  }
  const [reached] = named
  assert.deepEqual(reviewLines(result.output), [`review: ${reviewer} ${verb === "approve" ? "approved" : "held"} run ${reached.id}`], `${said} must reach run ${reached.id}`)
  assert.equal(result.code, 0, result.errors)
  const delivered = publishes(directory).slice(before.publishes.length)
  assert.deepEqual(delivered.map((attempt) => attempt.goal), verb === "approve" ? [reached.goal] : [], `${said} must publish for run ${reached.id} alone`)
  reached.state = verb === "approve" ? "approved" : "held"
  return reached
}

// Every run the model holds parked is still parked: it takes a hold by its id.
export const stillParked = async (directory, runs) => {
  for (const parked of runs.filter((run) => run.state === "parked")) {
    const reached = await review(directory, runs, { verb: "hold", target: parked.id, reviewer: "audit" })
    assert.equal(reached, parked, `run ${parked.id} was parked and must still answer to its id`)
  }
}

// Forgets what Publish left: its attempts in effects.log, its receipts, or both.
export const forgetPublishAttempts = (directory) => {
  const file = join(directory, "effects.log")
  const kept = readFileSync(file, "utf8").split("\n").filter((line) => line !== "" && JSON.parse(line).task !== "Publish")
  writeFileSync(file, kept.map((line) => `${line}\n`).join(""))
}
export const forgetReceipts = (directory) => rmSync(join(directory, "published"), { recursive: true, force: true })
