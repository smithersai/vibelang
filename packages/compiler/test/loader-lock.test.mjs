// T3 Code's server suite (loader-stale-record.md in its onto work): after one
// source edit left the committed loader record stale, every child that tests
// spawned under vibelang/register, each with a TMPDIR of its own, compiled the
// whole project, and children started together all compiled at once. A stale
// record is now refreshed once, under a lock beside it, and every other child
// waits for that compile and loads its result.
import { strict as assert } from "node:assert"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { refreshedRecordFile } from "../loader-refresh.mjs"
import { checkLoaderRecord, writeLoaderRecord } from "../project.mjs"
import { loaderProject, settle, startChild } from "./loader-lock-fixture.mjs"

test("four children that find a stale loader record compile the project once", async (t) => {
  const app = loaderProject(3)
  t.after(app.cleanup)
  await settle()
  writeLoaderRecord({ project: app.project, compiler: app.compiler })
  const recorded = app.compiles()
  app.edit(1, 41)
  await settle()
  assert.match(checkLoaderRecord({ project: app.project, compiler: app.compiler }).miss, /m1\.vibe changed/)

  const runs = await Promise.all(Array.from({ length: 4 }, () => startChild(app, { compileMs: 400 }).done))
  for (const run of runs) assert.deepEqual([run.status, run.stdout], [0, app.expected()], run.stderr)
  assert.equal(app.compiles() - recorded, 1, runs.map((run) => run.stderr).join("\n"))
  assert.equal(runs.filter((run) => /from its refreshed loader record/.test(run.stderr)).length, 3)

  // A later child with a cold cache of its own reuses the refresh.
  const later = await startChild(app).done
  assert.deepEqual([later.status, later.stdout], [0, app.expected()], later.stderr)
  assert.equal(app.compiles() - recorded, 1)
  // The committed record is the user's: a stale one stays stale for --check-record.
  assert.match(checkLoaderRecord({ project: app.project, compiler: app.compiler }).miss, /m1\.vibe changed/)
  assert.equal(readFileSync(join(app.root, ".vibelang/loader/.gitignore"), "utf8"), "*\n")
})

test("a child never loads a refreshed record its sources no longer match", async (t) => {
  const app = loaderProject(2)
  t.after(app.cleanup)
  await settle()
  writeLoaderRecord({ project: app.project, compiler: app.compiler })
  app.edit(0, 7)
  await settle()
  assert.equal((await startChild(app).done).stdout, app.expected())
  assert.ok(existsSync(refreshedRecordFile(app.project)))
  const before = app.compiles()
  app.edit(0, 8)
  await settle()
  const run = await startChild(app).done
  assert.deepEqual([run.status, run.stdout], [0, "8,1"], run.stderr)
  assert.equal(app.compiles(), before + 1)
})

test("a lock whose owner died is taken over", async (t) => {
  const app = loaderProject(2)
  t.after(app.cleanup)
  await settle()
  writeLoaderRecord({ project: app.project, compiler: app.compiler })
  app.edit(1, 5)
  await settle()
  const dead = startChild(app, { compileMs: 60_000 })
  const lock = `${refreshedRecordFile(app.project)}.lock`
  while (!existsSync(lock)) await new Promise((accept) => setTimeout(accept, 10))
  dead.child.kill("SIGKILL")
  await dead.done
  app.stopCompilers()
  assert.ok(existsSync(lock), "the killed holder leaves its lock")
  const run = await startChild(app).done
  assert.deepEqual([run.status, run.stdout], [0, app.expected()], run.stderr)
  assert.equal(existsSync(lock), false)
})

test("a child already waiting when the lock's owner dies takes the lock over", { timeout: 60_000 }, async (t) => {
  const app = loaderProject(2)
  t.after(app.cleanup)
  await settle()
  writeLoaderRecord({ project: app.project, compiler: app.compiler })
  const recorded = app.compiles()
  app.edit(0, 9)
  await settle()
  const holder = startChild(app, { compileMs: 60_000 })
  const lock = `${refreshedRecordFile(app.project)}.lock`
  while (!existsSync(lock)) await new Promise((accept) => setTimeout(accept, 10))
  const waiter = startChild(app)
  await new Promise((accept) => setTimeout(accept, 300))
  holder.child.kill("SIGKILL")
  const run = await waiter.done
  app.stopCompilers()
  assert.deepEqual([run.status, run.stdout], [0, app.expected()], run.stderr)
  assert.equal(app.compiles() - recorded, 2, "the killed holder's compile and the waiter's")
})

test("children of a project that does not compile each report its error", async (t) => {
  const app = loaderProject(2)
  t.after(app.cleanup)
  await settle()
  writeLoaderRecord({ project: app.project, compiler: app.compiler })
  writeFileSync(join(app.root, "src/m1.vibe"), "export const v1 = BROKEN\n")
  await settle()
  const runs = await Promise.all(Array.from({ length: 3 }, () => startChild(app, { compileMs: 200 }).done))
  for (const run of runs) assert.match(run.stderr, /ERR_VIBELANG_COMPILE|did not compile[^]*BROKEN/)
})

test("a project whose directory cannot hold the lock loads as before", async (t) => {
  const app = loaderProject(2)
  t.after(app.cleanup)
  await settle()
  writeLoaderRecord({ project: app.project, compiler: app.compiler })
  app.edit(1, 3)
  await settle()
  // A file where the directory would be: no process can create the lock.
  writeFileSync(join(app.root, ".vibelang/loader"), "")
  const runs = await Promise.all(Array.from({ length: 2 }, () => startChild(app).done))
  for (const run of runs) assert.deepEqual([run.status, run.stdout], [0, app.expected()], run.stderr)
})
