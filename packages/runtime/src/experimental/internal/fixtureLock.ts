// The lock a recorder holds while it rereads, extends and replaces a fixture.
//
// Two recorders may name one file differently (`calls.json`, `./calls.json`)
// or run in different processes. The lock is keyed by the file's canonical
// path, its directory resolved by the file system, and held in two layers:
// a semaphore per canonical path within this process, and a lock file beside
// the fixture (`<file>.lock`) across processes.
//
// The lock file is owned by a process: it names the holder's process ID and
// a token of its own, and is made whole by linking a finished file into
// place, which fails when the lock exists. A lock is never broken for its
// age, only when its holder's process has exited, so a holder that stalls
// keeps it. A lock under this process's own ID is a live one: another thread
// of the process (a worker has the same ID and its own globals) may hold it.
// Breaking a dead holder's lock is itself exclusive: the breaker
// first creates `<file>.lock.<token>.break` for the dead token, then rereads
// the lock and removes it only if it still names that token. A lock path the
// recorder did not write (a directory, a file of another format) is reported
// and left as it is. Nothing here removes anything recursively.
//
// A waiter can be interrupted, and gives up after `waitMillis` under one
// unchanged holder, or one unchanged breaker of a dead holder's lock: a lock left by a killed recorder whose process ID now
// belongs to a live process is reported, with the holder named, not waited
// for forever.
//
// The lock is per host: a process ID means nothing on another machine, so
// recorders on two hosts sharing one directory are not serialized.
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import type * as FileSystem from "effect/FileSystem"
import type { PlatformError } from "effect/PlatformError"
import * as Semaphore from "effect/Semaphore"

const retryMillis = 5
const defaultWaitMillis = 30_000

/** A lock path the recorder cannot use: it did not write it, its breaker died while breaking it, or its holder kept it too long. */
export class FixtureLockError extends Data.TaggedError("FixtureLockError")<{
  readonly path: string
  readonly message: string
}> {}

interface Holder {
  readonly vibelangFixtureLock: 1
  readonly pid: number
  readonly token: string
}

interface Host {
  readonly pid: number | undefined
  readonly alive: (pid: number) => boolean
  readonly windows: boolean
  /** How long to wait under one unchanged holder before giving up. Thirty seconds when absent. */
  readonly waitMillis?: number
}

type Kill = (pid: number, signal: 0) => void
const nodeProcess = (globalThis as {
  readonly process?: { readonly pid?: number; readonly kill?: Kill; readonly platform?: string }
}).process

// Signal zero tests for a process without signalling it. `EPERM` means it
// exists under another user. A host without `process.kill` cannot tell, so
// every holder counts as alive.
const alive = (pid: number): boolean => {
  const kill = nodeProcess?.kill
  if (kill === undefined) return true
  try {
    kill.call(nodeProcess, pid, 0)
    return true
  } catch (error) {
    return (error as { readonly code?: string }).code !== "ESRCH"
  }
}

const defaultHost: Host = { pid: nodeProcess?.pid, alive, windows: nodeProcess?.platform === "win32" }

// Shared through the global object, so two copies of this module in one
// thread (a bundle and its source) serialize on one semaphore per path.
// Made at the first lock, so importing the runtime changes no global.
interface Shared {
  readonly semaphores: Map<string, Semaphore.Semaphore>
  waitMillis?: number | undefined
}
const sharedKey = Symbol.for("vibelang/Test/fixtureLock")
const shared = (): Shared =>
  ((globalThis as { [key: symbol]: unknown })[sharedKey] ??= { semaphores: new Map() }) as Shared

/** Sets how long this thread's recorders wait under one unchanged holder. For tests; thirty seconds when unset. */
export const configure = (options: { readonly waitMillis: number | undefined }): void => {
  shared().waitMillis = options.waitMillis
}

const semaphore = (path: string): Semaphore.Semaphore => {
  const { semaphores } = shared()
  let lock = semaphores.get(path)
  if (lock === undefined) {
    lock = Semaphore.makeUnsafe(1)
    semaphores.set(path, lock)
  }
  return lock
}

// Waits on the host's timer, not Effect's clock, so a test clock never
// stalls a recorder. Interrupted, it clears its timer.
const pause = Effect.callback<void>((resume) => {
  const timer = setTimeout(() => resume(Effect.void), retryMillis)
  return Effect.sync(() => clearTimeout(timer))
})

type Restore = <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>

/** `path`'s directory and file name, split at the platform's separators. */
export const splitPath = (path: string, windows: boolean): { readonly directory: string; readonly name: string } => {
  const slash = windows ? Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) : path.lastIndexOf("/")
  const name = path.slice(slash + 1)
  if (slash < 0) return { directory: windows && /^[A-Za-z]:/.test(path) ? path.slice(0, 2) : ".", name: windows ? name.replace(/^[A-Za-z]:/, "") : name }
  const head = path.slice(0, slash)
  // The root keeps its separator: `/`, `C:\`.
  const root = head === "" || (windows && /^[A-Za-z]:$/.test(head))
  return { directory: root ? path.slice(0, slash + 1) : head, name }
}

const joinPath = (directory: string, name: string, windows: boolean): string => {
  const separator = windows && !directory.includes("/") ? "\\" : "/"
  const ends = directory.endsWith("/") || (windows && directory.endsWith("\\"))
  return `${directory}${ends ? "" : separator}${name}`
}

const isAbsolute = (path: string, windows: boolean): boolean =>
  path.startsWith("/") || (windows && (path.startsWith("\\") || /^[A-Za-z]:[\\/]/.test(path)))

/**
 * `path` from the root, as the working directory stands now. A recorder
 * asks once, when it is built, and reads, locks and replaces that file from
 * then on: its fixture does not move when the working directory does. A
 * file system that cannot tell the working directory leaves the path as given.
 */
export const absolutePath = (
  fs: FileSystem.FileSystem,
  path: string,
  windows: boolean = defaultHost.windows
): Effect.Effect<string> =>
  isAbsolute(path, windows)
    ? Effect.succeed(path)
    : Effect.match(Effect.suspend(() => fs.realPath(".")), {
      onFailure: () => path,
      onSuccess: (directory) => joinPath(directory, path, windows)
    })

/** The file's directory, created if missing, then its canonical path. */
export const canonicalPath = (
  fs: FileSystem.FileSystem,
  path: string,
  windows: boolean = defaultHost.windows
): Effect.Effect<string, PlatformError> =>
  Effect.gen(function*() {
    const { directory, name } = splitPath(path, windows)
    yield* fs.makeDirectory(directory, { recursive: true })
    return joinPath(yield* fs.realPath(directory), name, windows)
  })

const isAlreadyExists = (error: PlatformError): boolean => error.reason._tag === "AlreadyExists"
const isNotFound = (error: PlatformError): boolean => error.reason._tag === "NotFound"

const parseHolder = (text: string): Holder | undefined => {
  try {
    const value = JSON.parse(text) as Partial<Holder> | null
    return value !== null && value.vibelangFixtureLock === 1 && Number.isSafeInteger(value.pid) &&
        typeof value.token === "string" && value.token !== ""
      ? value as Holder
      : undefined
  } catch {
    return undefined
  }
}

// Writes `holder` to a file of its own and links it to `path`: the link
// fails when `path` exists, and a reader never sees a partial holder.
const create = (fs: FileSystem.FileSystem, path: string, holder: Holder): Effect.Effect<boolean, PlatformError> =>
  Effect.gen(function*() {
    const draft = `${path}.${holder.token}.new`
    yield* fs.writeFileString(draft, JSON.stringify(holder))
    const linked = yield* Effect.result(fs.link(draft, path))
    yield* Effect.ignore(fs.remove(draft))
    if (linked._tag === "Success") return true
    if (isAlreadyExists(linked.failure)) return false
    return yield* Effect.fail(linked.failure)
  })

type Read = { readonly _tag: "Missing" } | { readonly _tag: "Holder"; readonly holder: Holder } | {
  readonly _tag: "Foreign"
}

// The holder named at `path`. A path that cannot be read as a file, or
// holds anything but a holder, is foreign.
const readHolder = (fs: FileSystem.FileSystem, path: string): Effect.Effect<Read> =>
  Effect.map(Effect.result(fs.readFileString(path)), (read): Read => {
    if (read._tag === "Failure") return isNotFound(read.failure) ? { _tag: "Missing" } : { _tag: "Foreign" }
    const holder = parseHolder(read.success)
    return holder === undefined ? { _tag: "Foreign" } : { _tag: "Holder", holder }
  })

const foreign = (path: string) =>
  new FixtureLockError({
    path,
    message: `${path} is not a lock this recorder wrote; it was left as it is. Remove it if no recorder is running.`
  })

// A holder under this process's own ID is alive: this thread or another of
// the process holds it, or a process that had the ID before left it, which
// nothing here can tell apart. The wait for it is bounded instead.
const holderAlive = (host: Host, holder: Holder): boolean => holder.pid === host.pid || host.alive(holder.pid)

const stuck = (lock: string, blocker: Blocker, waited: number) =>
  new FixtureLockError({
    path: lock,
    message: blocker.marker === undefined
      ? `${lock} has been held by process ${blocker.holder.pid} for over ${waited} ms. ` +
        `If no recorder is running, a killed one left it: remove ${lock}.`
      : `${lock}, left by a process that exited, has been under removal by process ${blocker.holder.pid} for over ${waited} ms. ` +
        `If no recorder is running, a killed one left both: remove ${lock} and ${blocker.marker}.`
  })

// What a waiter waits for: the lock's live holder, or the live process
// that is breaking a dead holder's lock, named by its marker.
interface Blocker {
  readonly holder: Holder
  readonly marker?: string | undefined
}

// Breaks `dead`'s lock at `lock` if no other breaker has started to.
// Returns the live breaker to wait for when one has.
const breakLock = (fs: FileSystem.FileSystem, host: Host, lock: string, dead: Holder, me: Holder) =>
  Effect.gen(function*() {
    const marker = `${lock}.${dead.token}.break`
    if (yield* create(fs, marker, me)) {
      const now = yield* readHolder(fs, lock)
      if (now._tag === "Holder" && now.holder.token === dead.token) yield* fs.remove(lock)
      yield* Effect.ignore(fs.remove(marker))
      return undefined
    }
    const breaker = yield* readHolder(fs, marker)
    if (breaker._tag === "Missing") return undefined
    if (breaker._tag === "Foreign") return yield* Effect.fail(foreign(marker))
    if (!holderAlive(host, breaker.holder)) {
      return yield* Effect.fail(
        new FixtureLockError({
          path: lock,
          message: `the process that was breaking ${lock} exited; remove ${lock} and ${marker} if no recorder is running`
        })
      )
    }
    const blocker: Blocker = { holder: breaker.holder, marker }
    return blocker
  })

// Runs uninterruptibly but for its pauses, wrapped in `restore`: a waiter
// can be interrupted between attempts, never between making the lock and
// returning with it. Every pause counts toward the wait's limit.
const acquire = (fs: FileSystem.FileSystem, host: Host, lock: string, me: Holder, restore: Restore) =>
  Effect.gen(function*() {
    const limit = host.waitMillis ?? shared().waitMillis ?? defaultWaitMillis
    let seen: string | undefined
    let since = 0
    while (true) {
      if (yield* create(fs, lock, me)) return
      const current = yield* readHolder(fs, lock)
      if (current._tag === "Missing") continue
      if (current._tag === "Foreign") return yield* Effect.fail(foreign(lock))
      const blocker: Blocker | undefined = holderAlive(host, current.holder)
        ? { holder: current.holder }
        : yield* breakLock(fs, host, lock, current.holder, me)
      if (blocker === undefined) continue
      // The wait is counted under one holder or breaker: a line of recorders taking turns is progress.
      const key = `${blocker.marker ?? ""}:${blocker.holder.token}`
      if (key !== seen) {
        seen = key
        since = Date.now()
      } else if (Date.now() - since >= limit) {
        return yield* Effect.fail(stuck(lock, blocker, limit))
      }
      yield* restore(pause)
    }
  })

// Removes the lock only while it still names this holder.
const release = (fs: FileSystem.FileSystem, lock: string, me: Holder) =>
  Effect.gen(function*() {
    const current = yield* readHolder(fs, lock)
    if (current._tag === "Holder" && current.holder.token === me.token) yield* Effect.ignore(fs.remove(lock))
  })

/**
 * Runs `effect` holding the lock on the file at `path`, and passes it the
 * file's canonical path. `host` stands in for this process in tests.
 */
export const withFixtureLock = <A, E, R>(
  fs: FileSystem.FileSystem,
  path: string,
  effect: (canonical: string) => Effect.Effect<A, E, R>,
  host: Host = defaultHost
): Effect.Effect<A, E | PlatformError | FixtureLockError, R> =>
  Effect.flatMap(canonicalPath(fs, path, host.windows), (canonical) => {
    const lock = `${canonical}.lock`
    const me: Holder = { vibelangFixtureLock: 1, pid: host.pid ?? 0, token: globalThis.crypto.randomUUID() }
    return semaphore(canonical).withPermits(1)(
      Effect.uninterruptibleMask((restore) =>
        Effect.andThen(
          acquire(fs, host, lock, me, restore),
          Effect.ensuring(restore(effect(canonical)), release(fs, lock, me))
        )
      )
    )
  })
