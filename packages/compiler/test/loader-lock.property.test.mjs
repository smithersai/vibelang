// Property: whatever the interleaving of source edits, vibelang/register
// children started together or staggered, with a cache of their own or a
// shared one, and a lock holder killed mid-compile, every child that is not
// killed loads output that matches the sources as they are, and a round of
// children compiles the project at most once, plus once for each killed
// holder (loader-refresh.mjs). See loader-lock.test.mjs for the reproduction.
import { strict as assert } from "node:assert"
import { existsSync, mkdtempSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { setTimeout as sleep } from "node:timers/promises"
import fc from "fast-check"
import { refreshedRecordFile } from "../loader-refresh.mjs"
import { writeLoaderRecord } from "../project.mjs"
import { loaderProject, settle, startChild } from "./loader-lock-fixture.mjs"

const modules = 2
const round = fc.record({
  edits: fc.array(fc.record({ module: fc.nat(modules - 1), value: fc.nat(3) }), { maxLength: 2 }),
  children: fc.array(fc.record({ delay: fc.nat(80), shared: fc.boolean() }), { minLength: 1, maxLength: 4 }),
  compileMs: fc.nat(150),
  kill: fc.option(fc.nat(120), { nil: undefined })
})

// Kills the child holding the lock, once it appears after `after` ms; returns whether it did.
async function killHolder(app, children, after, settled) {
  await sleep(after)
  const lock = `${refreshedRecordFile(app.project)}.lock`
  while (!settled.done) {
    let owner
    try { owner = existsSync(lock) ? JSON.parse(readFileSync(lock, "utf8")) : undefined } catch { owner = undefined }
    const holder = children.find((started) => started.child.pid === owner?.pid && started.child.exitCode === null)
    if (holder !== undefined) {
      holder.child.kill("SIGKILL")
      holder.killed = true
      return true
    }
    await sleep(5)
  }
  return false
}

async function play(app, { edits, children, compileMs, kill }) {
  for (const { module, value } of edits) app.edit(module, value)
  if (edits.length) await settle()
  const shared = mkdtempSync(join(app.top, "tmp-"))
  const started = []
  const settled = { done: false }
  const launches = children.map(async ({ delay, shared: share }) => {
    await sleep(delay)
    const child = startChild(app, { tmp: share ? shared : undefined, compileMs })
    started.push(child)
    return child.done
  })
  const killing = kill === undefined ? Promise.resolve(false) : killHolder(app, started, kill, settled)
  await Promise.all(launches)
  settled.done = true
  const killed = await killing
  app.stopCompilers()
  const survivors = await Promise.all(started.filter((child) => !child.killed).map((child) => child.done))
  for (const run of survivors) assert.deepEqual([run.status, run.stdout], [0, app.expected()], run.stderr)
  // A killed child's compiler can still be starting; count each round's own.
  const compiled = app.compiles(started.map((child) => child.child.pid))
  assert.ok(compiled <= 1 + (killed ? 1 : 0), `${compiled} compiles in a round, ${killed ? "one holder killed" : "none killed"}\n${survivors.map((run) => run.stderr).join("\n")}`)
}

test("children load current output, and a round compiles at most once per holder", { timeout: 900_000 }, async () => {
  await fc.assert(fc.asyncProperty(fc.array(round, { minLength: 1, maxLength: 3 }), async (rounds) => {
    const app = loaderProject(modules)
    try {
      await settle()
      writeLoaderRecord({ project: app.project, compiler: app.compiler })
      for (const step of rounds) await play(app, step)
    } finally {
      app.cleanup()
    }
  }), { seed: 20261201, numRuns: Number(process.env.VIBELANG_LOADER_LOCK_RUNS || 200) })
})
