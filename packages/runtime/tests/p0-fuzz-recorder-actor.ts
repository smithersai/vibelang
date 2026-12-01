// One recorder for p0-fuzz-recorder-lock.property.test.ts. The same code runs
// in the test's own thread, in a worker thread (same process ID, its own
// globals) and in a child process (its own process ID), so a generated
// schedule can put any two writers of one fixture in any of those relations.
//
// A command records one model call through `Test.record`. With `hold`, the
// writer stops at its temporary-file write, after it has read the fixture and
// while it holds the fixture's lock, says `held`, and goes on at `release`.
import { isMainThread, parentPort } from "node:worker_threads"
import { Effect, Exit, FileSystem, Layer, Stream } from "effect"
import { NodeFileSystem } from "@effect/platform-node"
import { LanguageModel } from "effect/ai"
import { Test } from "vibelang-runtime/experimental"

export type Command =
  | { readonly kind: "record"; readonly id: number; readonly fixture: string; readonly prompt: string; readonly hold: boolean }
  | { readonly kind: "release"; readonly id: number }
export type Reply =
  | { readonly kind: "held"; readonly id: number }
  | { readonly kind: "done"; readonly id: number; readonly ok: boolean; readonly error: string }

const echo = Layer.effect(LanguageModel.LanguageModel, LanguageModel.make({
  generateText: (options) => Effect.sync(() => [{ type: "text" as const, text: `seen ${options.prompt.content.length}` }]),
  streamText: () => Stream.die("unused")
}))

const holding = (held: () => void, released: Promise<void>) =>
  Layer.effect(FileSystem.FileSystem, Effect.map(Effect.service(FileSystem.FileSystem), (fs) => {
    let writes = 0
    return {
      ...fs,
      writeFileString: (path: string, data: string, options?: FileSystem.WriteFileStringOptions) =>
        path.endsWith(".tmp") && ++writes === 1
          ? Effect.sync(held).pipe(Effect.andThen(Effect.promise(() => released)), Effect.andThen(fs.writeFileString(path, data, options)))
          : fs.writeFileString(path, data, options)
    }
  })).pipe(Layer.provide(NodeFileSystem.layer))

/** Handles commands, answering through `send`. */
export const actor = (send: (reply: Reply) => void) => {
  const releases = new Map<number, () => void>()
  return (command: Command): void => {
    if (command.kind === "release") {
      releases.get(command.id)?.()
      return
    }
    const { id, fixture, prompt, hold } = command
    const released = new Promise<void>((resolve) => releases.set(id, resolve))
    const fs = hold ? holding(() => send({ kind: "held", id }), released) : NodeFileSystem.layer
    void Effect.runPromiseExit(Effect.provide(
      LanguageModel.generateText({ prompt }),
      Test.record(fixture, { live: echo }).pipe(Layer.provide(fs))
    )).then((exit) => {
      releases.delete(id)
      send({ kind: "done", id, ok: Exit.isSuccess(exit), error: Exit.isSuccess(exit) ? "" : String(exit) })
    })
  }
}

if (!isMainThread && parentPort !== null) {
  const port = parentPort
  port.on("message", actor((reply) => port.postMessage(reply)))
} else if (isMainThread && typeof process.send === "function" && process.env.P0_FUZZ_RECORDER_ACTOR === "1") {
  process.on("message", actor((reply) => void process.send?.(reply)))
}
