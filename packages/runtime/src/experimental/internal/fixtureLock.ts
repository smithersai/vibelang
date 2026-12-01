// The lock a recorder holds while it rereads, extends and replaces a fixture.
//
// Two recorders may name one file differently (`calls.json`, `./calls.json`)
// or run in different processes. The lock is keyed by the file's canonical
// path, its directory resolved by the file system, and held in two layers:
// a semaphore per canonical path within this process, and a lock directory
// beside the file (`<file>.lock`) across processes. Creating a directory is
// atomic, so exactly one writer holds it. A lock directory older than
// `staleAfterMillis` was left by a writer that died, and is broken.
import * as Effect from "effect/Effect"
import type * as FileSystem from "effect/FileSystem"
import type { PlatformError } from "effect/PlatformError"
import * as Semaphore from "effect/Semaphore"

const staleAfterMillis = 30_000
const retryMillis = 5

const locks = new Map<string, Semaphore.Semaphore>()
const semaphore = (path: string): Semaphore.Semaphore => {
  let lock = locks.get(path)
  if (lock === undefined) {
    lock = Semaphore.makeUnsafe(1)
    locks.set(path, lock)
  }
  return lock
}

// Waits on the host's timer, not Effect's clock, so a test clock never stalls a recorder.
const pause = Effect.promise(() => new Promise<void>((resolve) => setTimeout(resolve, retryMillis)))

/** The file's directory, created if missing, then its canonical path. */
export const canonicalPath = (fs: FileSystem.FileSystem, path: string): Effect.Effect<string, PlatformError> =>
  Effect.gen(function*() {
    const slash = path.lastIndexOf("/")
    const directory = slash > 0 ? path.slice(0, slash) : slash === 0 ? "/" : "."
    const name = path.slice(slash + 1)
    yield* fs.makeDirectory(directory, { recursive: true })
    const resolved = yield* fs.realPath(directory)
    return `${resolved.endsWith("/") ? resolved : `${resolved}/`}${name}`
  })

const isStale = (fs: FileSystem.FileSystem, lock: string) =>
  fs.stat(lock).pipe(
    Effect.map((info) => {
      const modified = info.mtime._tag === "Some" ? info.mtime.value.getTime() : Date.now()
      return Date.now() - modified > staleAfterMillis
    }),
    Effect.orElseSucceed(() => false)
  )

const acquire = (fs: FileSystem.FileSystem, lock: string): Effect.Effect<void, PlatformError> =>
  Effect.gen(function*() {
    while (true) {
      const made = yield* Effect.result(fs.makeDirectory(lock))
      if (made._tag === "Success") return
      // Another writer holds it, or the directory cannot be made at all.
      if (!(yield* fs.exists(lock))) return yield* Effect.fail(made.failure)
      if (yield* isStale(fs, lock)) yield* Effect.ignore(fs.remove(lock, { recursive: true }))
      else yield* pause
    }
  })

/**
 * Runs `effect` holding the lock on the file at `path`, and passes it the
 * file's canonical path.
 */
export const withFixtureLock = <A, E, R>(
  fs: FileSystem.FileSystem,
  path: string,
  effect: (canonical: string) => Effect.Effect<A, E, R>
): Effect.Effect<A, E | PlatformError, R> =>
  Effect.flatMap(canonicalPath(fs, path), (canonical) => {
    const lock = `${canonical}.lock`
    return semaphore(canonical).withPermits(1)(
      Effect.acquireUseRelease(
        acquire(fs, lock),
        () => effect(canonical),
        () => Effect.ignore(fs.remove(lock, { recursive: true }))
      )
    )
  })
