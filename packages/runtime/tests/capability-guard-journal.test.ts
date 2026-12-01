import { afterEach, beforeEach, expect, test } from "bun:test"
import * as NodeServices from "@effect/platform-node/NodeServices"
import { Effect, Fiber, FileSystem, Layer, Path } from "effect"
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Capability } from "vibelang-runtime/experimental"

// VIP-58: a guard keeps the grants a person remembers in the GrantJournal
// around it, and passes `Path` through untouched.

let root = ""
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "vibelang-guard-journal-")))
})
afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

const journal = () => {
  const grants: Array<unknown> = []
  const layer = Layer.succeed(Capability.GrantJournal, {
    remembered: Effect.sync(() => [...grants]),
    remember: (grant) => Effect.sync(() => void grants.push(grant))
  })
  return { grants, layer }
}

const underGuard = <A, E>(
  options: Capability.GuardOptions,
  program: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>,
  grants: Layer.Layer<Capability.GrantJournal>
) =>
  Effect.runPromise(Effect.scoped(Effect.provide(
    Effect.provide(program, Capability.guard(options)),
    Layer.merge(NodeServices.layer, grants)
  )) as Effect.Effect<A, E>)

test("VIP-58: a guard writes a remembered grant to the GrantJournal, and a later guard over it does not ask again", async () => {
  const kept = journal()
  const target = join(root, "notes.txt")
  const asked = await underGuard({ allow: [], workspace: root, attended: true }, Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const writing = yield* Effect.forkChild(fs.writeFileString(target, "first"))
    let requests = yield* Capability.pending
    while (requests.length === 0) {
      yield* Effect.yieldNow
      requests = yield* Capability.pending
    }
    yield* Capability.reply(requests[0]!.requestId, "remembered")
    yield* Fiber.join(writing)
    return requests.length
  }), kept.layer)
  expect(asked).toBe(1)
  expect(readFileSync(target, "utf8")).toBe("first")
  expect(kept.grants).toEqual([{ requestId: "permission-1", capability: Capability.make("fs:write", target), tier: "compensable" }])

  // A new guard, nobody to ask: the remembered grant answers.
  await underGuard({ allow: [], workspace: root, attended: false }, Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    yield* fs.writeFileString(target, "second")
  }), kept.layer)
  expect(readFileSync(target, "utf8")).toBe("second")

  // What was not remembered is still refused.
  const other = join(root, "other.txt")
  const refused = await underGuard({ allow: [], workspace: root, attended: false }, Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    return yield* Effect.flip(fs.writeFileString(other, "no"))
  }), kept.layer)
  expect(refused._tag).toBe("PlatformError")
  expect(existsSync(other)).toBe(false)
})

test("VIP-58: Path passes through a guard as the same service", async () => {
  const outside = await Effect.runPromise(Effect.provide(Effect.service(Path.Path), NodeServices.layer))
  const inside = await underGuard({ allow: [] }, Effect.service(Path.Path), journal().layer)
  expect(inside).toBe(outside)
  expect(inside.join(root, "a", "..", "b")).toBe(join(root, "b"))
})
