import { expect, test } from "bun:test"
import { mkdtempSync, readdirSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Exit, FileSystem, Layer, Stream } from "effect"
import { NodeFileSystem } from "@effect/platform-node"
import { LanguageModel } from "effect/ai"
import { Test } from "vibelang-runtime/experimental"

// VIP-71: `Test.record` writes each finished call once, whoever else
// records to the same file, and never a call whose own write failed.

const echo = Layer.effect(LanguageModel.LanguageModel, LanguageModel.make({
  generateText: (options) => Effect.sync(() => [{ type: "text" as const, text: `seen ${options.prompt.content.length}` }]),
  streamText: () => Stream.die("unused")
}))

const ask = (prompt: string) => LanguageModel.generateText({ prompt })
const scratch = () => join(mkdtempSync(join(tmpdir(), "vibelang-record-writers-")), "model.json")
const prompts = (path: string) =>
  (JSON.parse(readFileSync(path, "utf8")) as { calls: Array<{ request: unknown }> }).calls.map((call) => JSON.stringify(call.request))

test("VIP-71: two model recorders on one path keep both recordings", async () => {
  const path = scratch()
  const layer = Test.record(path, { live: echo }).pipe(Layer.provide(NodeFileSystem.layer))
  const exit = await Effect.runPromiseExit(Effect.scoped(Effect.gen(function*() {
    const a = yield* Layer.build(layer)
    const b = yield* Layer.build(layer)
    yield* Effect.provideContext(ask("first prompt"), a)
    yield* Effect.provideContext(ask("second prompt"), b)
  })))
  expect(Exit.isSuccess(exit) || String(exit)).toBe(true)
  const written = prompts(path)
  expect(written).toHaveLength(2)
  expect(written[0]).toContain("first prompt")
  expect(written[1]).toContain("second prompt")
})

test("VIP-71: a model call whose write failed is not written by a later call that succeeds", async () => {
  const path = scratch()
  let renames = 0
  const flaky = Layer.effect(FileSystem.FileSystem, Effect.map(Effect.service(FileSystem.FileSystem), (fs) => ({
    ...fs,
    rename: (from: string, to: string) => (++renames === 1 ? Effect.die(new Error("rename lost")) : fs.rename(from, to))
  }))).pipe(Layer.provide(NodeFileSystem.layer))
  const layer = Test.record(path, { live: echo }).pipe(Layer.provide(flaky))
  const exit = await Effect.runPromiseExit(Effect.provide(Effect.gen(function*() {
    const first = yield* Effect.exit(ask("first prompt"))
    const second = yield* Effect.exit(ask("second prompt"))
    return [Exit.isSuccess(first), Exit.isSuccess(second)]
  }), layer))
  expect(Exit.isSuccess(exit) && exit.value).toEqual([false, true])
  const written = prompts(path)
  expect(written).toHaveLength(1)
  expect(written[0]).toContain("second prompt")
  // The failed write's temporary file is gone too.
  expect(readdirSync(join(path, "..")).sort()).toEqual(["model.json"])
})
