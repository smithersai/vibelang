/**
 * The conformance suite a host bundle passes (VIP-71 `conformance.host()`):
 * the `FileSystem`, `Path` and `ChildProcessSpawner` a program runs on.
 * Ported, reduced, from the reference engine's `HostSuite.hostSuite`.
 *
 * @internal
 */
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as FileSystem from "effect/FileSystem"
import type * as Layer from "effect/Layer"
import * as Path from "effect/Path"
import * as PlatformError from "effect/PlatformError"
import * as Stream from "effect/Stream"
import * as ChildProcess from "effect/process/ChildProcess"
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner"
import { ConformanceViolation } from "./engineConformance.js"

/** The services a host bundle provides. */
export type HostServices = FileSystem.FileSystem | Path.Path | ChildProcessSpawner

/**
 * A host under test: its layer, and an absolute directory the cases may
 * create and write under.
 */
export interface HostSubject {
  readonly layer: Layer.Layer<HostServices>
  readonly root: string
}

/** One black-box case over a host. */
export interface HostCase {
  readonly name: string
  readonly run: (host: HostSubject) => Effect.Effect<void, ConformanceViolation>
}

type Body = (root: string) => Effect.Effect<void, unknown, HostServices>

const check = (name: string, condition: boolean, message: string, expected?: unknown, actual?: unknown) =>
  condition ? Effect.void : Effect.fail(new ConformanceViolation({ case: name, message, expected, actual }))

const isNotFound = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isFailure(exit) && exit.cause.reasons.some((reason) =>
    reason._tag === "Fail" && PlatformError.isPlatformError(reason.error) && reason.error.reason._tag === "NotFound"
  )

const isPlatformFailure = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isFailure(exit) && exit.cause.reasons.some((reason) =>
    reason._tag === "Fail" && PlatformError.isPlatformError(reason.error)
  )

// Each run of a case makes a fresh directory under the root, which must
// not exist yet, and removes only that directory when it ends: the suite
// never deletes what it did not create, and runs sharing a root do not meet.
const make = (name: string, body: (dir: string, name: string) => Effect.Effect<void, unknown, HostServices>): HostCase => ({
  name,
  run: (host) => {
    const program: Body = (root) =>
      Effect.gen(function*() {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const dir = path.join(root, `${name.replace(/\//g, "-")}-${globalThis.crypto.randomUUID()}`)
        yield* fs.makeDirectory(root, { recursive: true })
        yield* fs.makeDirectory(dir)
        yield* body(dir, name).pipe(Effect.ensuring(Effect.ignore(fs.remove(dir, { recursive: true }))))
      })
    return program(host.root).pipe(
      Effect.provide(host.layer),
      Effect.catchCause((cause) =>
        Effect.fail(
          cause.reasons.some((reason) => reason._tag === "Fail" && reason.error instanceof ConformanceViolation)
            ? (cause.reasons.find((reason) => reason._tag === "Fail")! as { readonly error: ConformanceViolation }).error
            : new ConformanceViolation({ case: name, message: `the host failed: ${String(cause)}` })
        )
      )
    )
  }
})

const run = (command: string, args: ReadonlyArray<string>) =>
  Effect.scoped(Effect.gen(function*() {
    const spawner = yield* ChildProcessSpawner
    const handle = yield* spawner.spawn(ChildProcess.make(command, args))
    const [stdout, code] = yield* Effect.all([Stream.mkString(Stream.decodeText(handle.stdout)), handle.exitCode], {
      concurrency: "unbounded"
    })
    return { stdout, code: Number(code) }
  }))

const fileCases: ReadonlyArray<HostCase> = [
  make("filesystem/round-trip", (dir, name) =>
    Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      yield* fs.writeFileString(`${dir}/a.txt`, "hello")
      const read = yield* Effect.orElseSucceed(fs.readFileString(`${dir}/a.txt`), () => undefined)
      yield* check(name, read === "hello", "a written file reads back as written", "hello", read)
    })),
  make("filesystem/directories", (dir, name) =>
    Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      yield* fs.makeDirectory(`${dir}/d/e`, { recursive: true })
      yield* fs.writeFileString(`${dir}/d/f.txt`, "x")
      const entries = [...(yield* fs.readDirectory(`${dir}/d`))].sort()
      yield* check(name, entries.join(",") === "e,f.txt", "readDirectory lists what was made", ["e", "f.txt"], entries)
    })),
  make("filesystem/stat", (dir, name) =>
    Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      yield* fs.writeFileString(`${dir}/s.txt`, "12345")
      const file = yield* fs.stat(`${dir}/s.txt`)
      const folder = yield* fs.stat(dir)
      yield* check(name, file.type === "File" && Number(file.size) === 5, "stat gives a file's type and size", 5, file.size)
      yield* check(name, folder.type === "Directory", "stat gives a directory's type", "Directory", folder.type)
    })),
  make("filesystem/rename", (dir, name) =>
    Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      yield* fs.writeFileString(`${dir}/old.txt`, "moved")
      yield* fs.rename(`${dir}/old.txt`, `${dir}/new.txt`)
      const old = yield* fs.exists(`${dir}/old.txt`)
      const read = yield* fs.readFileString(`${dir}/new.txt`)
      yield* check(name, !old && read === "moved", "rename moves a file and leaves nothing behind", "moved", read)
    })),
  make("filesystem/remove", (dir, name) =>
    Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      yield* fs.makeDirectory(`${dir}/tree/leaf`, { recursive: true })
      yield* fs.writeFileString(`${dir}/tree/leaf/f.txt`, "x")
      yield* fs.remove(`${dir}/tree`, { recursive: true })
      yield* check(name, !(yield* fs.exists(`${dir}/tree`)), "a recursive remove removes the tree")
    })),
  make("filesystem/not-found", (dir, name) =>
    Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const exit = yield* Effect.exit(fs.readFileString(`${dir}/missing.txt`))
      yield* check(name, isNotFound(exit), "reading a missing file fails with a NotFound PlatformError", "NotFound", String(exit))
    }))
]

const otherCases: ReadonlyArray<HostCase> = [
  make("path/posix", (dir, name) =>
    Effect.gen(function*() {
      const path = yield* Path.Path
      const joined = path.join(dir, "x", "..", "y")
      yield* check(name, joined === `${dir}/y`, "join normalizes", `${dir}/y`, joined)
      yield* check(name, path.isAbsolute(dir) && !path.isAbsolute("y"), "isAbsolute tells an absolute path")
      yield* check(name, path.relative(dir, `${dir}/a/b`) === "a/b", "relative gives the path between two", "a/b")
    })),
  make("process/stdout", (_dir, name) =>
    Effect.gen(function*() {
      const out = yield* run("echo", ["hello"])
      yield* check(name, out.stdout === "hello\n" && out.code === 0, "`echo hello` prints hello and exits 0", "hello\n", out)
    })),
  make("process/exit-code", (_dir, name) =>
    Effect.gen(function*() {
      const out = yield* run("false", [])
      yield* check(name, out.code === 1, "`false` exits 1", 1, out.code)
    })),
  make("process/missing-binary", (_dir, name) =>
    Effect.gen(function*() {
      const exit = yield* Effect.exit(run("vibe-conformance-missing-binary", []))
      yield* check(name, isPlatformFailure(exit), "a missing binary fails with a PlatformError", "PlatformError", String(exit))
    }))
]

/** The cases, in order. */
export const hostCases: ReadonlyArray<HostCase> = Object.freeze([...fileCases, ...otherCases])
