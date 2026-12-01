// Recorders for experimental-test-record.property.test.ts, shared by the
// test's own thread and its worker threads (record-fuzz-worker.ts).
import { Cause, Effect, Exit, Fiber, FileSystem, Layer, ManagedRuntime, Stream } from "effect"
import { NodeFileSystem } from "@effect/platform-node"
import { LanguageModel } from "effect/ai"
import { Test } from "vibelang-runtime/experimental"

export interface Outcome {
  readonly prompt: string
  /** `ok`: the call returned its answer. `interrupted`: the caller gave it up. Otherwise the failure, printed. */
  readonly result: "ok" | "interrupted" | string
  readonly millis: number
}

export interface Call {
  readonly prompt: string
  /** Interrupt the call this many milliseconds after it starts. */
  readonly interruptAfter?: number | undefined
}

const echo = Layer.effect(LanguageModel.LanguageModel, LanguageModel.make({
  generateText: (options) => Effect.sync(() => [{ type: "text" as const, text: `seen ${options.prompt.content.length}` }]),
  streamText: () => Stream.die("unused")
}))

// A file system whose fixture reads, temporary-file writes and renames each
// take the next of `delays` milliseconds, so recorders overlap at random.
const slow = (delays: ReadonlyArray<number>) => {
  let next = 0
  const wait = Effect.suspend(() => {
    const millis = delays.length === 0 ? 0 : delays[next++ % delays.length]!
    return millis === 0 ? Effect.void : Effect.promise(() => new Promise<void>((resolve) => setTimeout(resolve, millis)))
  })
  return Layer.effect(FileSystem.FileSystem, Effect.map(Effect.service(FileSystem.FileSystem), (fs) => ({
    ...fs,
    readFileString: (path: string, encoding?: string) =>
      path.endsWith(".json") ? Effect.andThen(wait, fs.readFileString(path, encoding)) : fs.readFileString(path, encoding),
    writeFileString: (path: string, data: string, options?: FileSystem.WriteFileStringOptions) =>
      path.endsWith(".tmp") ? Effect.andThen(wait, fs.writeFileString(path, data, options)) : fs.writeFileString(path, data, options),
    rename: (from: string, to: string) => Effect.andThen(wait, fs.rename(from, to))
  }))).pipe(Layer.provide(NodeFileSystem.layer))
}

/** A recorder on the fixture at `path`, as the working directory stands when `build` runs. */
export const recorder = (path: string, delays: ReadonlyArray<number>) => {
  const runtime = ManagedRuntime.make(Test.record(path, { live: echo }).pipe(Layer.provide(slow(delays))))
  const one = async (call: Call): Promise<Outcome> => {
    const started = Date.now()
    const fiber = runtime.runFork(LanguageModel.generateText({ prompt: call.prompt }))
    if (call.interruptAfter !== undefined) {
      await new Promise<void>((resolve) => setTimeout(resolve, call.interruptAfter))
      await Effect.runPromise(Fiber.interrupt(fiber))
    }
    const exit = await Effect.runPromise(Fiber.await(fiber))
    const result = Exit.isSuccess(exit) ? "ok" : Cause.hasInterruptsOnly(exit.cause) ? "interrupted" : String(Cause.pretty(exit.cause))
    return { prompt: call.prompt, result, millis: Date.now() - started }
  }
  return {
    build: () => runtime.runPromise(Effect.void),
    /** Makes the calls in order, stopping at the first that fails. */
    calls: async (calls: ReadonlyArray<Call>): Promise<ReadonlyArray<Outcome>> => {
      const outcomes: Array<Outcome> = []
      for (const call of calls) {
        outcomes.push(await one(call))
        if (outcomes.at(-1)!.result !== "ok" && outcomes.at(-1)!.result !== "interrupted") break
      }
      return outcomes
    },
    dispose: () => runtime.dispose()
  }
}

export type ToWorker =
  | { readonly type: "build"; readonly id: number; readonly path: string; readonly delays: ReadonlyArray<number>; readonly waitMillis: number }
  | { readonly type: "calls"; readonly id: number; readonly calls: ReadonlyArray<Call> }
export type FromWorker =
  | { readonly type: "built"; readonly id: number; readonly error?: string }
  | { readonly type: "done"; readonly id: number; readonly outcomes: ReadonlyArray<Outcome> }
