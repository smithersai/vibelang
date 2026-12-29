// Runs what the user guide says about failures, defects and optional record keys.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { Cause, Effect, Exit, Fiber, Schema, Stream } from "effect"

const says = (page, ...sentences) => {
  const text = readFileSync(new URL(`../user/src/${page}.md`, import.meta.url), "utf8")
  for (const sentence of sentences) assert.ok(text.includes(sentence), `${page} no longer says: ${sentence}`)
}
const reasons = (exit) => Exit.isSuccess(exit) ? exit.value : exit.cause.reasons.map((reason) => `${reason._tag}(${reason.error?._tag ?? reason.error ?? reason.defect ?? ""})`)
const run = async (effect) => reasons(await Effect.runPromiseExit(effect))
const dies = Effect.die("D")
/** Work that dies while it is cleaned up. */
const hangs = Effect.onInterrupt(Effect.never, () => dies)
const failsInParallel = Effect.all([Effect.delay(Effect.fail("E"), 5), hangs], { concurrency: "unbounded" })

test("a failure beside a defect becomes a defect, and catch does not run", async () => {
  says("error-management/006-two-error-types", "the cause bypasses ordinary `catch`, and each expected failure in it becomes a defect that carries the original error")
  says("stream/056-error-handling", "beside a defect, `catch` does not run and the failure becomes a defect")
  const mixed = Effect.failCause(Cause.combine(Cause.fail("E"), Cause.die("D")))
  const failingStream = Stream.runDrain(Stream.ensuring(Stream.fail("E"), dies))
  for (const effect of [mixed, failingStream, failsInParallel]) {
    let handled = false
    assert.deepEqual(await run(Effect.catch(effect, () => Effect.sync(() => { handled = true }))), ["Die(E)", "Die(D)"])
    assert.equal(handled, false)
  }
})

test("catch recovers a failure beside an interruption", async () => {
  says("stream/056-error-handling", "If a failure ends beside an interruption, `catch` recovers it")
  const mixed = Stream.failCause(Cause.combine(Cause.fail("E"), Cause.interrupt(1)))
  assert.equal(await run(Effect.catch(Stream.runDrain(mixed), (error) => Effect.succeed(`recovered ${error}`))), "recovered E")
})

test("mapError finds no failure after cleanup or a parallel sibling dies", async () => {
  says("error-management/022-error-channel-operations", "When cleanup or a parallel sibling dies, Effect has already turned the expected failure into a defect, so `mapError` finds nothing to map.")
  for (const effect of [Effect.onExit(Effect.fail("E"), () => dies), failsInParallel]) {
    assert.deepEqual(await run(Effect.mapError(effect, (error) => `mapped ${error}`)), ["Die(E)", "Die(D)"])
  }
})

test("a finalizer's defect reaches the exit, except in work a timeout or a race discards", async () => {
  says("stream/056-error-handling", "A finalizer that dies adds its defect to the exit `Cause`, except in work that a timeout or a lost race interrupts, where it is dropped.")
  says("stream/058-resourceful-streams", "a defect joins the exit `Cause`, except in work that a timeout or a lost race interrupts, where it is dropped.")
  const stream = Stream.runDrain(Stream.ensuring(Stream.never, dies))
  assert.deepEqual(await run(Stream.runDrain(Stream.ensuring(Stream.make(1), dies))), ["Die(D)"])
  assert.deepEqual(await run(Effect.timeout(stream, 10)), ["Fail(TimeoutError)"])
  assert.equal(await run(Effect.race(Effect.delay(Effect.succeed("won"), 10), stream)), "won")
  const interrupted = Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(stream)
    yield* Effect.sleep(5)
    yield* Fiber.interrupt(fiber)
    return reasons(yield* Fiber.await(fiber))
  })
  assert.deepEqual(await run(interrupted), ["Interrupt()", "Die(D)"])
})

test("a forked worker may not have started", async () => {
  says("testing/063-testclock", "forking only schedules a worker, which may not have started yet.")
  let started = false
  const seen = await Effect.runPromise(Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(Effect.sync(() => { started = true }))
    const before = started
    yield* Fiber.await(fiber)
    return { before, after: started }
  }))
  assert.deepEqual(seen, { before: false, after: true })
})

test("a literal record key is required unless its value is optional", () => {
  says("schema/087-basic-usage", "A finite literal key set describes required properties, unless the value schema is `Schema.optional(...)` or `Schema.optionalKey(...)`;")
  const decodes = (value) => Exit.isSuccess(Schema.decodeUnknownExit(Schema.Record(Schema.Literal("a"), value))({}))
  assert.deepEqual([Schema.Number, Schema.optional(Schema.Number), Schema.optionalKey(Schema.Number)].map(decodes), [false, true, true])
})
