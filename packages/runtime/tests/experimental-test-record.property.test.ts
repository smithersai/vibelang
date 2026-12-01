import { afterAll, beforeAll, test } from "bun:test"
import { strict as assert } from "node:assert"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Worker } from "node:worker_threads"
import fc from "fast-check"
import * as fixtureLock from "../src/experimental/internal/fixtureLock.js"
import { checkProperty } from "../../../scripts/testing/property.mjs"
import { type Call, type FromWorker, type Outcome, recorder, type ToWorker } from "./support/record-fuzz.ts"

// VIP-71: whatever recorders write fixtures at once (this thread's, worker
// threads', each built under some working directory and given some spelling
// of its fixture's path), whatever the working directory becomes afterwards
// and whatever lock an earlier recorder left behind: every call that
// succeeded is in its own recorder's fixture exactly once and in no other,
// earlier calls stay, a leftover lock nobody will release is reported in
// bounded time and left as it is, and a waiting recorder can be interrupted.

const spellings = ["relative", "dot", "parent", "absolute", "link"] as const
const leftovers = ["none", "none", "none", "dead", "live", "own", "liveBreaker", "deadBreaker", "directory"] as const
type Leftover = typeof leftovers[number]
interface RecorderPlan {
  readonly directory: number
  readonly spelling: typeof spellings[number]
  readonly thread: "main" | "worker"
  readonly calls: ReadonlyArray<{ readonly interruptAfter: number | null }>
  readonly delays: ReadonlyArray<number>
}
interface Scenario {
  readonly directories: ReadonlyArray<{ readonly leftover: Leftover; readonly prior: number }>
  readonly recorders: ReadonlyArray<RecorderPlan>
  /** Where the working directory goes while the calls run: after `after` ms, to a directory (or the root, at -1). */
  readonly moves: ReadonlyArray<{ readonly after: number; readonly to: number }>
}

const scenario: fc.Arbitrary<Scenario> = fc.record({
  directories: fc.array(fc.record({ leftover: fc.constantFrom(...leftovers), prior: fc.integer({ min: 0, max: 2 }) }), { minLength: 3, maxLength: 3 }),
  recorders: fc.array(
    fc.record({
      directory: fc.integer({ min: 0, max: 2 }),
      spelling: fc.constantFrom(...spellings),
      thread: fc.constantFrom("main" as const, "main" as const, "worker" as const),
      calls: fc.array(fc.record({ interruptAfter: fc.option(fc.integer({ min: 0, max: 6 }), { nil: null, freq: 6 }) }), { minLength: 1, maxLength: 3 }),
      delays: fc.array(fc.integer({ min: 0, max: 3 }), { minLength: 0, maxLength: 4 })
    }),
    { minLength: 1, maxLength: 4 }
  ),
  moves: fc.array(fc.record({ after: fc.integer({ min: 0, max: 4 }), to: fc.integer({ min: -1, max: 2 }) }), { maxLength: 4 })
})

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "vibelang-record-fuzz-")))
const home = process.cwd()
const waitMillis = 40
const sleep = (millis: number) => new Promise<void>((resolve) => setTimeout(resolve, millis))

// A process ID nothing has, and one a live process other than this one has.
const deadPid = (() => {
  for (let pid = 4_100_000; pid > 4_000_000; pid--) {
    try {
      process.kill(pid, 0)
    } catch (error) {
      if ((error as { readonly code?: string }).code === "ESRCH") return pid
    }
  }
  throw new Error("no unused process ID found")
})()
const livePid = process.ppid
const holder = (pid: number, token: string) => JSON.stringify({ vibelangFixtureLock: 1, pid, token })

// Two worker threads serve every run.
const workers: Array<Worker> = []
const waiting = new Map<number, (message: FromWorker) => void>()
const ask = (worker: Worker, message: ToWorker) =>
  new Promise<FromWorker>((resolve) => {
    waiting.set(message.id, resolve)
    worker.postMessage(message)
  })
beforeAll(() => {
  for (let i = 0; i < 2; i++) {
    const worker = new Worker(join(import.meta.dir, "support/record-fuzz-worker.ts"))
    worker.on("message", (message: FromWorker) => {
      const resolve = waiting.get(message.id)
      waiting.delete(message.id)
      resolve?.(message)
    })
    workers.push(worker)
  }
})
afterAll(async () => {
  process.chdir(home)
  await Promise.all(workers.map((worker) => worker.terminate()))
  rmSync(scratch, { recursive: true, force: true })
})

// One recorded call, as `Test.record` writes it, to stand for earlier recordings.
let template: string | undefined
const priorFixture = async (count: number) => {
  if (template === undefined) {
    const file = join(scratch, "template.json")
    const made = recorder(file, [])
    await made.calls([{ prompt: "TEMPLATE" }])
    await made.dispose()
    template = JSON.stringify((JSON.parse(readFileSync(file, "utf8")) as { calls: ReadonlyArray<unknown> }).calls[0])
  }
  const calls = Array.from({ length: count }, (_, i) => JSON.parse(template!.replaceAll("TEMPLATE", `earlier-${i}`)) as unknown)
  return `${JSON.stringify({ calls }, null, 2)}\n`
}

const leave = (fixture: string, leftover: Leftover) => {
  const lock = `${fixture}.lock`
  if (leftover === "dead") writeFileSync(lock, holder(deadPid, "left"))
  else if (leftover === "live") writeFileSync(lock, holder(livePid, "left"))
  else if (leftover === "own") writeFileSync(lock, holder(process.pid, "left"))
  else if (leftover === "liveBreaker" || leftover === "deadBreaker") {
    writeFileSync(lock, holder(deadPid, "left"))
    writeFileSync(`${lock}.left.break`, holder(leftover === "liveBreaker" ? livePid : deadPid, "breaker"))
  } else if (leftover === "directory") {
    mkdirSync(lock)
    writeFileSync(join(lock, "keep.txt"), "the caller's")
  }
}
// Nobody will release these: every recorder on the fixture is refused.
const refuses = (leftover: Leftover) => leftover !== "none" && leftover !== "dead"

const snapshot = (directory: string): { readonly [name: string]: string } => {
  const out: { [name: string]: string } = {}
  for (const name of readdirSync(directory, { recursive: true }) as Array<string>) {
    const path = join(directory, name)
    try {
      out[name] = readFileSync(path, "utf8")
    } catch {
      out[name] = "<directory>"
    }
  }
  return out
}

let runs = 0
const check = async (input: Scenario) => {
  const run = ++runs
  const root = join(scratch, `run-${run}`)
  const directories = input.directories.map((_, i) => join(root, `d${i}`))
  const fixtures = directories.map((directory) => join(directory, "calls.json"))
  for (const [i, directory] of directories.entries()) {
    mkdirSync(directory, { recursive: true })
    symlinkSync(directory, `${directory}-link`)
    if (input.directories[i]!.prior > 0) writeFileSync(fixtures[i]!, await priorFixture(input.directories[i]!.prior))
    leave(fixtures[i]!, input.directories[i]!.leftover)
  }
  const before = directories.map(snapshot)
  const place = (to: number) => process.chdir(to < 0 ? root : directories[to]!)
  fixtureLock.configure({ waitMillis })
  try {
    // Each recorder is built under a working directory of its own.
    const started: Array<{ readonly plan: RecorderPlan; readonly calls: ReadonlyArray<Call>; readonly go: () => Promise<ReadonlyArray<Outcome>> }> = []
    for (const [at, plan] of input.recorders.entries()) {
      const other = (plan.directory + 1) % directories.length
      const [cwd, path] = plan.spelling === "relative" ? [plan.directory, "calls.json"] as const
        : plan.spelling === "dot" ? [plan.directory, "./calls.json"] as const
        : plan.spelling === "parent" ? [-1, `d${plan.directory}/calls.json`] as const
        : plan.spelling === "absolute" ? [other, fixtures[plan.directory]!] as const
        : [other, join(`${directories[plan.directory]!}-link`, "calls.json")] as const
      place(cwd)
      const calls = plan.calls.map((call, n) => ({
        prompt: `call-${run}-${at}-${n}`,
        interruptAfter: plan.thread === "main" && call.interruptAfter !== null ? call.interruptAfter : undefined
      }))
      const id = run * 16 + at
      if (plan.thread === "worker") {
        const worker = workers[at % workers.length]!
        const built = await ask(worker, { type: "build", id, path, delays: plan.delays, waitMillis })
        assert.equal(built.type === "built" ? built.error : "no answer", undefined)
        started.push({ plan, calls, go: async () => {
          const done = await ask(worker, { type: "calls", id, calls })
          return done.type === "done" ? done.outcomes : []
        } })
      } else {
        const made = recorder(path, plan.delays)
        await made.build()
        started.push({ plan, calls, go: () => made.calls(calls).finally(() => made.dispose()) })
      }
    }
    // The calls run at once, while the working directory moves under them.
    place(input.moves[0]?.to ?? -1)
    const pending = Promise.all(started.map((recorder) => recorder.go()))
    for (const move of input.moves) {
      await sleep(move.after)
      place(move.to)
    }
    const limit = sleep(20_000).then(() => "unbounded" as const)
    const outcomes = await Promise.race([pending, limit])
    assert.notEqual(outcomes, "unbounded", "a recorder was still waiting after 20 s")
    if (outcomes === "unbounded") return

    for (const [i, directory] of directories.entries()) {
      const mine = started.flatMap((recorder, at) => recorder.plan.directory === i ? outcomes[at]! : [])
      const leftover = input.directories[i]!.leftover
      if (mine.length === 0) {
        // No recorder was given this fixture: nothing in its directory changed.
        assert.deepEqual(snapshot(directory), before[i], "a directory no recorder was given was changed")
        continue
      }
      if (refuses(leftover)) {
        // Refused, with the lock named, and nothing in the directory touched.
        for (const outcome of mine) {
          if (outcome.result === "interrupted") continue
          assert.match(outcome.result, /FixtureLockError/, `${leftover}: ${outcome.prompt}`)
          assert.ok(outcome.result.includes("calls.json.lock"), outcome.result)
        }
        assert.deepEqual(snapshot(directory), before[i], `${leftover}: the directory was changed`)
        continue
      }
      for (const outcome of mine) assert.ok(outcome.result === "ok" || outcome.result === "interrupted", `${leftover}: ${outcome.prompt}: ${outcome.result}`)
      const attempted = started.flatMap((recorder) => recorder.plan.directory === i ? recorder.calls.map((call) => call.prompt) : [])
      const written = existsSync(fixtures[i]!)
        ? (JSON.parse(readFileSync(fixtures[i]!, "utf8")) as { calls: ReadonlyArray<unknown> }).calls.map((call) => JSON.stringify(call))
        : []
      const count = (prompt: string) => written.filter((call) => call.includes(`"${prompt}"`)).length
      for (let n = 0; n < input.directories[i]!.prior; n++) assert.equal(count(`earlier-${n}`), 1, `earlier-${n} was lost`)
      for (const outcome of mine) {
        if (outcome.result === "ok") assert.equal(count(outcome.prompt), 1, `${outcome.prompt} succeeded and is recorded ${count(outcome.prompt)} times`)
        else assert.ok(count(outcome.prompt) <= 1, outcome.prompt)
      }
      // Nothing but this directory's earlier calls and its own recorders' calls.
      assert.equal(written.length, input.directories[i]!.prior + attempted.filter((prompt) => count(prompt) === 1).length, "a call from elsewhere")
      // No lock, draft or temporary file stays behind. A dead holder's lock
      // is broken only by a recorder that takes the lock, so when every call
      // here was interrupted, maybe before it got that far, the leftover may
      // still be there, exactly as it was left.
      const left = readdirSync(directory).filter((name) => name !== "calls.json")
      const untaken = leftover === "dead" && mine.every((outcome) => outcome.result === "interrupted")
      if (untaken && left.length > 0) {
        assert.deepEqual(left, ["calls.json.lock"])
        assert.equal(readFileSync(`${fixtures[i]!}.lock`, "utf8"), before[i]!["calls.json.lock"], "the dead holder's lock was changed")
      } else {
        assert.deepEqual(left, [])
      }
    }
    // Nothing was written outside the fixture directories.
    assert.deepEqual(readdirSync(root).sort(), directories.flatMap((_, i) => [`d${i}`, `d${i}-link`]).sort())
  } finally {
    process.chdir(home)
    rmSync(root, { recursive: true, force: true })
  }
}

test("VIP-71: every successful call is in its own recorder's fixture exactly once, across threads, working directories and leftover locks", async () => {
  await checkProperty(fc, {
    name: "test-record-fixtures",
    rule: "std-test: two recorders on one file keep both their calls; a fixture is the one its recorder was given; a leftover lock is reported, never waited for forever",
    command: "bun test tests/experimental-test-record.property.test.ts",
    arbitrary: scenario,
    numRuns: 500,
    env: { ...process.env, FC_SEED: process.env.FC_SEED ?? "20261201" },
    check
  })
}, 900_000)

// A recorder waiting under a lock nobody releases gives up at once when its caller does.
const stuck: fc.Arbitrary<{ readonly leftover: Leftover; readonly waiters: ReadonlyArray<number> }> = fc.record({
  leftover: fc.constantFrom("live" as const, "own" as const, "liveBreaker" as const),
  waiters: fc.array(fc.integer({ min: 0, max: 25 }), { minLength: 1, maxLength: 3 })
})

test("VIP-71: no wait for a fixture lock is uninterruptible", async () => {
  await checkProperty(fc, {
    name: "test-record-interruptible-wait",
    rule: "std-test: a recorder waiting for the fixture lock can be interrupted",
    command: "bun test tests/experimental-test-record.property.test.ts",
    arbitrary: stuck,
    numRuns: 500,
    env: { ...process.env, FC_SEED: process.env.FC_SEED ?? "20261201" },
    check: async (input) => {
      const directory = join(scratch, `stuck-${++runs}`)
      mkdirSync(directory)
      const fixture = join(directory, "calls.json")
      leave(fixture, input.leftover)
      const before = snapshot(directory)
      // Long enough that only an interrupt ends the wait.
      fixtureLock.configure({ waitMillis: 60_000 })
      try {
        const outcomes = await Promise.all(input.waiters.map(async (interruptAfter, at) => {
          const made = recorder(fixture, [])
          await made.build()
          return made.calls([{ prompt: `stuck-${at}`, interruptAfter }]).finally(() => made.dispose())
        }))
        for (const [outcome] of outcomes) {
          assert.equal(outcome!.result, "interrupted")
          assert.ok(outcome!.millis < 5_000, `the interrupt took ${outcome!.millis} ms`)
        }
        assert.deepEqual(snapshot(directory), before)
      } finally {
        fixtureLock.configure({ waitMillis })
        rmSync(directory, { recursive: true, force: true })
      }
    }
  })
}, 300_000)
