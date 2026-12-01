import { expect, test } from "bun:test"
import { Cause, Effect, Exit, Layer, Logger as EffectLogger, Schema } from "effect"
import { Durable, Eval, Logger, Scorer, WorkQueue } from "vibelang-runtime/experimental"
import { layerCrypto } from "./support/webcrypto.ts"

// Exports of VIP-61, VIP-69 and VIP-72 that no other test names, each
// pinned to the behavior it stands for.

test("VIP-69: passHatK is the chance that all k trials pass", () => {
  expect(Eval.passHatK(10, 10, 3)).toBe(1)
  expect(Eval.passHatK(10, 5, 1)).toBe(0.5)
  expect(Eval.passHatK(4, 2, 2)).toBeCloseTo(1 / 6, 12)
  expect(Eval.passHatK(3, 2, 3)).toBe(0)
  // Never above pass@k, which needs only one of the k to pass.
  expect(Eval.passHatK(10, 4, 3)).toBeLessThan(Eval.passAtK(10, 4, 3))
  expect(Number.isNaN(Eval.passHatK(2, 3, 1))).toBe(true)
})

test("VIP-69: a baseline is written at baselineVersion, and another version is refused", async () => {
  const loaded = await Effect.runPromise(Eval.load(JSON.stringify({ version: Eval.baselineVersion, suite: "s", records: [] })))
  const written = JSON.parse(Eval.write(loaded)) as { version: number }
  expect(written.version).toBe(Eval.baselineVersion)
  const other = await Effect.runPromiseExit(Eval.load(JSON.stringify({ ...written, version: Eval.baselineVersion + 1 })))
  expect(Exit.isFailure(other) && Cause.pretty(other.cause)).toContain(`Baseline version must be ${Eval.baselineVersion}`)
})

test("VIP-69: validate accepts a score in [0, 1] and refuses anything else with a ScorerError; isScorer knows a scorer", async () => {
  const valid = (value: unknown) => Effect.runPromiseExit(Scorer.validate(value))
  const ok = await valid({ score: 0.25, reason: "close" })
  expect(Exit.isSuccess(ok) && ok.value).toMatchObject({ score: 0.25, reason: "close" })
  expect(Exit.isSuccess(await valid(1))).toBe(true)
  for (const bad of [1.5, -0.1, Number.NaN, "0.5", { score: 2 }, { score: 0.5, reason: 7 }, null, [0.5]]) {
    const exit = await valid(bad)
    expect([bad, Exit.isFailure(exit) && exit.cause.reasons.some((r) => r._tag === "Fail" && r.error instanceof Scorer.ScorerError)]).toEqual([bad, true])
  }
  const scorer = Scorer.make({ name: "always", version: "1", score: () => 1 })
  expect(Scorer.isScorer(scorer)).toBe(true)
  expect(Scorer.isScorer(Scorer.exact)).toBe(true)
  expect(Scorer.isScorer({ name: "always", version: "1", score: () => 1 })).toBe(false)
  expect(Scorer.isScorer(null)).toBe(false)
})

test("VIP-72: record is the journaled form of a log call, scrubbed", () => {
  const records: Array<Logger.Record> = []
  const capture = EffectLogger.layer([EffectLogger.make((options) => void records.push(Logger.record(options)))])
  Effect.runSync(Effect.logWarning("token=ghp_ABCDEFGHIJKLMNOPQRSTUVWX", 3).pipe(
    Effect.annotateLogs({ issue: "i1", password: "hunter22" }),
    Effect.provide(capture)
  ))
  Effect.runSync(Effect.logError("failed", Cause.fail("boom")).pipe(Effect.provide(capture)))
  expect(records[0]).toMatchObject({ level: "Warn", message: ["token=[REDACTED]", 3], annotations: { issue: "i1", password: "[REDACTED]" } })
  expect(typeof records[0]!.at).toBe("number")
  expect(records[0]!.cause).toBeUndefined()
  expect(records[1]!.level).toBe("Error")
  expect(records[1]!.cause).toContain("boom")
})

const Double = WorkQueue.make("Double", { payload: { n: Schema.Number }, success: Schema.Number, key: (job) => String(job.n) })
const DoubleFlow = Durable.workflow("stdlib-exports#Double", { payload: { n: Schema.Number }, success: Schema.Number })

test("VIP-61: makeWorker serves a queue over WorkQueue.memory for as long as it runs, and refuses a bad concurrency", async () => {
  const engine = DoubleFlow.toLayer(({ n }) => WorkQueue.process(Double, { n })).pipe(
    Layer.provideMerge(Durable.layerStore(Durable.makeMemoryStore())),
    Layer.provideMerge(WorkQueue.memory)
  )
  const results = await Effect.runPromise(Effect.scoped(Effect.gen(function*() {
    const context = yield* Layer.build(engine)
    yield* Effect.forkScoped(Effect.provideContext(WorkQueue.makeWorker(Double, ({ n }) => Effect.succeed(n * 2)), context))
    return yield* Effect.forEach([1, 2, 3], (n) => Effect.provideContext(DoubleFlow.execute({ n }), context), { concurrency: "unbounded" })
  })).pipe(Effect.provide(layerCrypto)))
  expect(results).toEqual([2, 4, 6])
  const bad = await Effect.runPromiseExit(Effect.scoped(Effect.gen(function*() {
    const context = yield* Layer.build(engine)
    return yield* Effect.provideContext(WorkQueue.makeWorker(Double, ({ n }) => Effect.succeed(n), { concurrency: 0 }), context)
  })).pipe(Effect.provide(layerCrypto)))
  expect(Exit.isFailure(bad) && Cause.pretty(bad.cause)).toContain("concurrency must be a positive integer")
})
