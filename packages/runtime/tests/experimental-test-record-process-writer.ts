// A separate process, or a worker thread given the same arguments as its
// `workerData`, that records one model call to a shared fixture, for
// experimental-test-record-overlap.test.ts. Arguments: fixture, prompt,
// marker directory, and `hold` (wait at the first temporary-file write until
// `release` exists) or `contend` (mark `contended` when it finds the lock held).
import { existsSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { isMainThread, workerData } from "node:worker_threads"
import { Effect, FileSystem, Layer, Stream } from "effect"
import { NodeFileSystem } from "@effect/platform-node"
import { LanguageModel } from "effect/ai"
import { Test } from "vibelang-runtime/experimental"

const [fixture, prompt, markers, mode] = (isMainThread ? process.argv.slice(2) : workerData) as [string, string, string, "hold" | "contend"]
const mark = (name: string) => Effect.sync(() => writeFileSync(join(markers, name), ""))
const released = Effect.promise(async () => {
  while (!existsSync(join(markers, "release"))) await Bun.sleep(5)
})
let writes = 0
const instrumented = Layer.effect(FileSystem.FileSystem, Effect.map(Effect.service(FileSystem.FileSystem), (fs) => ({
  ...fs,
  writeFileString: (path: string, data: string, options?: FileSystem.WriteFileStringOptions) =>
    mode === "hold" && path.endsWith(".tmp") && ++writes === 1
      ? mark("held").pipe(Effect.andThen(released), Effect.andThen(fs.writeFileString(path, data, options)))
      : fs.writeFileString(path, data, options),
  makeDirectory: (path: string, options?: FileSystem.MakeDirectoryOptions) =>
    fs.makeDirectory(path, options).pipe(Effect.tapError(() => mode === "contend" ? mark("contended") : Effect.void)),
  link: (from: string, to: string) =>
    fs.link(from, to).pipe(Effect.tapError(() => mode === "contend" ? mark("contended") : Effect.void))
}))).pipe(Layer.provide(NodeFileSystem.layer))

const echo = Layer.effect(LanguageModel.LanguageModel, LanguageModel.make({
  generateText: (options) => Effect.sync(() => [{ type: "text" as const, text: `seen ${options.prompt.content.length}` }]),
  streamText: () => Stream.die("unused")
}))

await Effect.runPromise(Effect.provide(
  LanguageModel.generateText({ prompt }),
  Test.record(fixture, { live: echo }).pipe(Layer.provide(instrumented))
))
