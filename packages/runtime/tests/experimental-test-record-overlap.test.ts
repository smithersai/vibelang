import { expect, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Worker } from "node:worker_threads"
import { Deferred, Effect, Exit, Fiber, FileSystem, Layer, Schema, Stream } from "effect"
import { NodeFileSystem } from "@effect/platform-node"
import { Decision, DecisionModel, LanguageModel } from "effect/ai"
import { Test } from "vibelang-runtime/experimental"

// VIP-71: two recorders that write one fixture at the same time keep both
// calls, whatever path spelling each was given.

const Triage = Decision.make({
  input: Schema.Struct({ title: Schema.String }),
  decisions: { kind: Decision.classify({ instructions: "What kind?", criteria: { bug: null, feature: null } }) }
})
const triage = (title: string) => DecisionModel.decide(Triage, { input: { title } })
const answer = (bug: boolean) =>
  ({ _tag: "Classify", label: bug ? "bug" : "feature", probabilities: { bug: bug ? 1 : 0, feature: bug ? 0 : 1 } }) as const
const live = Layer.effect(DecisionModel.DecisionModel, DecisionModel.make({
  decide: (options) =>
    Effect.succeed({
      answers: { kind: answer((options.state as { title: string }).title === "A") },
      usage: { inputTokens: 1, outputTokens: 1 }
    })
}))
const echo = Layer.effect(LanguageModel.LanguageModel, LanguageModel.make({
  generateText: (options) => Effect.sync(() => [{ type: "text" as const, text: `seen ${options.prompt.content.length}` }]),
  streamText: () => Stream.die("unused")
}))

// A file system whose first temporary-file write waits at a gate, and that
// reports each write it starts.
const gated = (gate: Deferred.Deferred<void>, held: Deferred.Deferred<void>, starts: { n: number }) =>
  Layer.effect(FileSystem.FileSystem, Effect.map(Effect.service(FileSystem.FileSystem), (fs) => ({
    ...fs,
    writeFileString: (path: string, data: string, options?: FileSystem.WriteFileStringOptions) => {
      if (!path.endsWith(".tmp")) return fs.writeFileString(path, data, options)
      const first = ++starts.n === 1
      return first
        ? Deferred.succeed(held, undefined).pipe(Effect.andThen(Deferred.await(gate)), Effect.andThen(fs.writeFileString(path, data, options)))
        : fs.writeFileString(path, data, options)
    }
  }))).pipe(Layer.provide(NodeFileSystem.layer))

const overlap = <A, E>(
  layers: (fs: Layer.Layer<FileSystem.FileSystem>) => readonly [Layer.Layer<A, E>, Layer.Layer<A, E>],
  first: Effect.Effect<unknown, unknown, A>,
  second: Effect.Effect<unknown, unknown, A>
) =>
  Effect.scoped(Effect.gen(function*() {
    const gate = yield* Deferred.make<void>()
    const held = yield* Deferred.make<void>()
    const starts = { n: 0 }
    const [la, lb] = layers(gated(gate, held, starts))
    const a = yield* Layer.build(la)
    const b = yield* Layer.build(lb)
    const one = yield* Effect.forkChild(Effect.provideContext(first, a))
    yield* Deferred.await(held)
    // While the first append is held, the second call runs as far as it can.
    const two = yield* Effect.forkChild(Effect.provideContext(second, b))
    yield* Effect.sleep("200 millis")
    yield* Deferred.succeed(gate, undefined)
    yield* Fiber.join(one)
    yield* Fiber.join(two)
  }))

const scratch = () => mkdtempSync(join(tmpdir(), "vibelang-record-overlap-"))
const states = (path: string) =>
  (JSON.parse(readFileSync(path, "utf8")) as { calls: Array<{ request: unknown }> }).calls.map((call) => JSON.stringify(call.request))

test("VIP-71: decision recorders writing one file at once keep both calls", async () => {
  const path = join(scratch(), "triage.json")
  const exit = await Effect.runPromiseExit(overlap(
    (fs) => [Test.recordDecisions(path, { live }).pipe(Layer.provide(fs)), Test.recordDecisions(path, { live }).pipe(Layer.provide(fs))],
    triage("A"),
    triage("B")
  ))
  expect(Exit.isSuccess(exit) || String(exit)).toBe(true)
  expect(states(path).map((s) => JSON.parse(s).state.title).sort()).toEqual(["A", "B"])
})

test("VIP-71: model recorders given two spellings of one path keep both calls", async () => {
  const directory = scratch()
  const previous = process.cwd()
  process.chdir(directory)
  try {
    const exit = await Effect.runPromiseExit(overlap(
      (fs) => [Test.record("calls.json", { live: echo }).pipe(Layer.provide(fs)), Test.record("./calls.json", { live: echo }).pipe(Layer.provide(fs))],
      LanguageModel.generateText({ prompt: "first prompt" }),
      LanguageModel.generateText({ prompt: "second prompt" })
    ))
    expect(Exit.isSuccess(exit) || String(exit)).toBe(true)
    const written = states(join(directory, "calls.json"))
    expect(written).toHaveLength(2)
    expect(written.some((s) => s.includes("first prompt"))).toBe(true)
    expect(written.some((s) => s.includes("second prompt"))).toBe(true)
  } finally {
    process.chdir(previous)
  }
})

test("VIP-71: recorders in two processes writing one file at once keep both calls", async () => {
  const directory = scratch()
  const markers = mkdtempSync(join(tmpdir(), "vibelang-record-markers-"))
  const fixture = join(directory, "calls.json")
  const writer = join(import.meta.dir, "experimental-test-record-process-writer.ts")
  const spawn = (prompt: string, mode: string) =>
    Bun.spawn([process.execPath, writer, fixture, prompt, markers, mode], { stdout: "inherit", stderr: "inherit" })
  const until = async (ready: () => boolean) => {
    for (let i = 0; i < 2000 && !ready(); i++) await Bun.sleep(5)
  }
  const a = spawn("first prompt", "hold")
  await until(() => existsSync(join(markers, "held")))
  expect(existsSync(join(markers, "held"))).toBe(true)
  const b = spawn("second prompt", "contend")
  let bDone = false
  void b.exited.then(() => { bDone = true })
  // B either finishes on its own or is seen waiting for A.
  await until(() => bDone || existsSync(join(markers, "contended")))
  writeFileSync(join(markers, "release"), "")
  expect([await a.exited, await b.exited]).toEqual([0, 0])
  const written = states(fixture)
  expect(written).toHaveLength(2)
  expect(written.some((s) => s.includes("first prompt"))).toBe(true)
  expect(written.some((s) => s.includes("second prompt"))).toBe(true)
}, 30000)

test("VIP-71: recorders in two threads of one process keep both calls: the second never breaks the first's live lock", async () => {
  const directory = scratch()
  const markers = mkdtempSync(join(tmpdir(), "vibelang-record-markers-"))
  const fixture = join(directory, "calls.json")
  const writer = join(import.meta.dir, "experimental-test-record-process-writer.ts")
  // Each worker has this process's ID and a global object of its own.
  const start = (prompt: string, mode: string) => {
    const worker = new Worker(writer, { workerData: [fixture, prompt, markers, mode] })
    const state = { done: false, error: undefined as unknown }
    const exited = new Promise<number>((resolve) => {
      worker.on("error", (error) => { state.error = error })
      worker.on("exit", (code) => {
        state.done = true
        resolve(code)
      })
    })
    return { worker, state, exited }
  }
  const until = async (ready: () => boolean, what: string) => {
    for (let i = 0; i < 2000 && !ready(); i++) await Bun.sleep(5)
    if (!ready()) throw new Error(`timed out waiting for ${what}`)
  }
  const a = start("first prompt", "hold")
  let b: ReturnType<typeof start> | undefined
  try {
    await until(() => existsSync(join(markers, "held")), "the first thread to hold the lock")
    const lock = readFileSync(`${fixture}.lock`, "utf8")
    expect(JSON.parse(lock).pid).toBe(process.pid)
    b = start("second prompt", "contend")
    await until(() => existsSync(join(markers, "contended")), "the second thread to find the lock held")
    await Bun.sleep(300)
    // B waits: A's lock is as A wrote it, and nothing has been recorded.
    expect(b.state.done).toBe(false)
    expect(readFileSync(`${fixture}.lock`, "utf8")).toBe(lock)
    expect(existsSync(fixture)).toBe(false)
    writeFileSync(join(markers, "release"), "")
    expect([await a.exited, await b.exited]).toEqual([0, 0])
    expect([a.state.error, b.state.error]).toEqual([undefined, undefined])
    const written = states(fixture)
    expect(written).toHaveLength(2)
    expect(written.some((s) => s.includes("first prompt"))).toBe(true)
    expect(written.some((s) => s.includes("second prompt"))).toBe(true)
  } finally {
    writeFileSync(join(markers, "release"), "")
    await a.worker.terminate()
    await b?.worker.terminate()
  }
}, 30000)
