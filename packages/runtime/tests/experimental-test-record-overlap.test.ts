import { expect, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs"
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

// A file system whose first temporary-file write waits at a gate. It counts
// the canonical-path lookups that begin each append (`realPath`) and the
// fixture reads made while the gate is shut.
interface Probe { starts: number; lookups: number; readsWhileHeld: number; open: boolean }
const gated = (gate: Deferred.Deferred<void>, held: Deferred.Deferred<void>, probe: Probe) =>
  Layer.effect(FileSystem.FileSystem, Effect.map(Effect.service(FileSystem.FileSystem), (fs) => ({
    ...fs,
    realPath: (path: string) => Effect.sync(() => void probe.lookups++).pipe(Effect.andThen(fs.realPath(path))),
    readFileString: (path: string, encoding?: string) =>
      Effect.sync(() => {
        if (path.endsWith(".json") && probe.starts > 0 && probe.open) probe.readsWhileHeld++
      }).pipe(Effect.andThen(fs.readFileString(path, encoding))),
    writeFileString: (path: string, data: string, options?: FileSystem.WriteFileStringOptions) => {
      if (!path.endsWith(".tmp")) return fs.writeFileString(path, data, options)
      const first = ++probe.starts === 1
      return first
        ? Deferred.succeed(held, undefined).pipe(
          Effect.andThen(Deferred.await(gate)),
          Effect.andThen(Effect.sync(() => { probe.open = false })),
          Effect.andThen(fs.writeFileString(path, data, options))
        )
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
    const probe: Probe = { starts: 0, lookups: 0, readsWhileHeld: 0, open: true }
    const [la, lb] = layers(gated(gate, held, probe))
    const a = yield* Layer.build(la)
    const b = yield* Layer.build(lb)
    const one = yield* Effect.forkChild(Effect.provideContext(first, a))
    yield* Deferred.await(held)
    // While the first append is held, the second reaches the lock: its
    // canonical-path lookup is the second.
    const two = yield* Effect.forkChild(Effect.provideContext(second, b))
    yield* Effect.promise(async () => {
      for (let i = 0; i < 1000 && probe.lookups < 2; i++) await Bun.sleep(5)
    })
    if (probe.lookups < 2) return yield* Effect.die(new Error("the second recorder never reached the fixture lock"))
    // Unserialized, it would reread the fixture now, before the first writes.
    yield* Effect.promise(() => Bun.sleep(100))
    const readsWhileHeld = probe.readsWhileHeld
    yield* Deferred.succeed(gate, undefined)
    yield* Fiber.join(one)
    yield* Fiber.join(two)
    return readsWhileHeld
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
  expect(Exit.isSuccess(exit) ? exit.value : String(exit)).toBe(0)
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
    expect(Exit.isSuccess(exit) ? exit.value : String(exit)).toBe(0)
    const written = states(join(directory, "calls.json"))
    expect(written).toHaveLength(2)
    expect(written.some((s) => s.includes("first prompt"))).toBe(true)
    expect(written.some((s) => s.includes("second prompt"))).toBe(true)
  } finally {
    process.chdir(previous)
  }
})

test("VIP-71: recorders in two processes keep both calls when the first holds the lock past any age", async () => {
  const directory = scratch()
  const markers = mkdtempSync(join(tmpdir(), "vibelang-record-markers-"))
  const fixture = join(directory, "calls.json")
  const writer = join(import.meta.dir, "experimental-test-record-process-writer.ts")
  const spawn = (prompt: string, mode: string) =>
    Bun.spawn([process.execPath, writer, fixture, prompt, markers, mode], { stdout: "inherit", stderr: "inherit" })
  const until = async (ready: () => boolean, what: string) => {
    for (let i = 0; i < 2000 && !ready(); i++) await Bun.sleep(5)
    if (!ready()) throw new Error(`timed out waiting for ${what}`)
  }
  const a = spawn("first prompt", "hold")
  let b: ReturnType<typeof spawn> | undefined
  try {
    await until(() => existsSync(join(markers, "held")), "the first writer to hold the lock")
    // The holder has stalled for longer than any staleness threshold.
    const old = new Date(Date.now() - 120_000)
    utimesSync(`${fixture}.lock`, old, old)
    b = spawn("second prompt", "contend")
    let bDone = false
    void b.exited.then(() => { bDone = true })
    await until(() => existsSync(join(markers, "contended")), "the second writer to find the lock held")
    await Bun.sleep(300)
    // B waits for A, however old A's lock looks.
    expect(bDone).toBe(false)
    expect(existsSync(fixture)).toBe(false)
    writeFileSync(join(markers, "release"), "")
    expect([await a.exited, await b.exited]).toEqual([0, 0])
    const written = states(fixture)
    expect(written).toHaveLength(2)
    expect(written.some((s) => s.includes("first prompt"))).toBe(true)
    expect(written.some((s) => s.includes("second prompt"))).toBe(true)
  } finally {
    // A failed check never leaves a writer waiting for its release.
    a.kill()
    b?.kill()
  }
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
