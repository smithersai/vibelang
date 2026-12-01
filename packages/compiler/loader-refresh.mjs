// One compile per stale loader record, across processes.
//
// A committed loader record (cache.mjs) misses once any input it names
// changes. Each process that then found its compile cache cold compiled the
// whole project: a child with a TMPDIR of its own has a cache of its own, and
// children started together all missed at once. The loader now keeps a
// refreshed record of the project's current compile beside the project, at
// <project dir>/.vibelang/loader/<tsconfig name>.json, outside .vibelang/js so
// no package ships it, and ignored by git. It is a loader record like the
// committed one, checked by content in the same way, so it serves a load only
// while every input it names holds.
//
// One process refreshes it: the one that takes <record>.lock, created with
// link() so it is whole when it appears, and naming its owner's pid and host.
// The others wait for the lock to go, then load the refreshed record. A lock
// whose owner died on this host, or that is older than the longest wait, is
// moved aside and taken over. When the owner's compile fails or cannot be
// recorded, it says so in <record>.failed, and its waiters compile on their
// own, as every process did before, so each reports the project's own errors.
import { randomBytes } from "node:crypto"
import { existsSync, linkSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { hostname } from "node:os"
import { basename, dirname, join } from "node:path"
import { loaderRecord } from "./cache.mjs"

/** The refreshed loader record of a project. */
export const refreshedRecordFile = (project) => join(dirname(project), ".vibelang", "loader", `${basename(project)}.json`)

// The longest a process waits for another's compile before compiling itself.
const longestWait = 10 * 60_000
const poll = 25
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
const host = hostname()

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"))
  } catch {
    return undefined
  }
}

// Whether a lock's owner is gone: dead on this host, or holding it too long.
function abandoned(lock, owner) {
  const stat = statSync(lock, { throwIfNoEntry: false })
  if (stat === undefined) return false
  if (Date.now() - stat.mtimeMs > longestWait) return true
  if (owner === undefined || owner.host !== host || !Number.isInteger(owner.pid)) return false
  try {
    process.kill(owner.pid, 0)
    return false
  } catch (error) {
    return error.code === "ESRCH"
  }
}

// Moves an abandoned lock aside. If another process took the lock over in the
// meantime, the moved file is that live lock, and it goes back.
function breakLock(lock, owner) {
  const aside = `${lock}.${randomBytes(6).toString("hex")}.stale`
  try {
    renameSync(lock, aside)
  } catch {
    return
  }
  if (readJson(aside)?.token !== owner?.token) {
    try { linkSync(aside, lock) } catch { /* a third process holds it now */ }
  }
  rmSync(aside, { force: true })
}

// Takes the lock: true, false when another process holds it, or undefined
// when this filesystem cannot hold one.
function tryLock(lock, token) {
  const temporary = `${lock}.${token}.tmp`
  try {
    writeFileSync(temporary, JSON.stringify({ pid: process.pid, host, token }))
    linkSync(temporary, lock)
    return true
  } catch (error) {
    return error?.code === "EEXIST" ? false : undefined
  } finally {
    rmSync(temporary, { force: true })
  }
}

// Writing or removing a lock file never fails a load: a lock left behind is
// taken over once its owner exits.
function quietly(work) {
  try { work() } catch { /* best effort */ }
}

function release(lock, token) {
  if (readJson(lock)?.token === token) quietly(() => rmSync(lock, { force: true }))
}

function prepare(directory) {
  mkdirSync(directory, { recursive: true })
  const ignore = join(directory, ".gitignore")
  if (!existsSync(ignore)) writeFileSync(ignore, "*\n")
}

/**
 * Serves a project whose committed loader record missed. Returns { found }
 * with the refreshed record's { result, files }, { compiled } with the result
 * of `compile()` that this process ran under the lock and recorded, or
 * undefined when the caller should compile on its own.
 */
export function refreshLoaderRecord({ project, root, compiler, debug = () => {}, compile }) {
  const file = refreshedRecordFile(project)
  const record = loaderRecord({ project, root, compiler, file })
  const fresh = () => {
    const found = record.lookup()
    return found.result === undefined ? undefined : found
  }
  const found = fresh()
  if (found !== undefined) return { found }
  try {
    prepare(dirname(file))
  } catch (error) {
    debug(`not refreshing the loader record of ${project}: ${error.message}`)
    return undefined
  }
  const lock = `${file}.lock`
  const token = randomBytes(9).toString("hex")
  const waited = wait({ lock, token, failed: `${file}.failed`, fresh })
  if (waited !== "locked") return waited
  try {
    return hold({ project, record, fresh, compile, debug, failed: `${file}.failed`, token })
  } finally {
    release(lock, token)
  }
}

// Waits for the lock: "locked" once this process holds it, { found } when
// another's compile refreshed the record, or undefined to compile alone.
function wait({ lock, token, failed, fresh }) {
  const deadline = Date.now() + longestWait
  let seen
  for (;;) {
    const taken = tryLock(lock, token)
    if (taken !== false) return taken ? "locked" : undefined
    const owner = readJson(lock)
    if (abandoned(lock, owner)) {
      breakLock(lock, owner)
      continue
    }
    if (owner?.token !== undefined) seen = owner.token
    const holding = () => existsSync(lock) && readJson(lock)?.token === owner?.token && !abandoned(lock, owner)
    while (holding() && Date.now() < deadline) pause(poll)
    if (Date.now() >= deadline) return undefined
    const found = fresh()
    if (found !== undefined) return { found }
    // The holder this process waited for could not refresh the record.
    if (seen !== undefined && readJson(failed)?.token === seen) return undefined
  }
}

function hold({ project, record, fresh, compile, debug, failed, token }) {
  const found = fresh()
  if (found !== undefined) return { found }
  let recorded = false
  try {
    let snapshot
    try {
      snapshot = record.begin()
    } catch (error) {
      debug(`not refreshing the loader record of ${project}: ${error.message}`)
    }
    const compiled = compile()
    if (snapshot !== undefined && compiled.result.errors.length === 0) {
      try {
        record.write(snapshot, compiled.result, compiled.files)
        recorded = true
      } catch (error) {
        debug(`not refreshing the loader record of ${project}: ${error.message}`)
      }
    }
    return { compiled }
  } finally {
    if (!recorded) quietly(() => writeFileSync(failed, JSON.stringify({ token })))
  }
}
