import { expect, test } from "bun:test"
import { Effect, Fiber, Layer, Schema } from "effect"
import { TestClock } from "effect/testing"
import { Durable, Test } from "vibelang-runtime/experimental"

// VIP-71: `Test.durable` is the durable engine in memory, on a test clock:
// a durable sleep of an hour ends when the test moves the clock an hour.

const Remind = Durable.workflow("tclock#Remind", { payload: { id: Schema.String }, success: Schema.String })

test("VIP-71: Test.durable sleeps on the test clock", async () => {
  let woke = false
  const result = await Effect.runPromise(Effect.gen(function*() {
    const fiber = yield* Effect.forkChild(Remind.execute({ id: "a" }))
    for (let i = 0; i < 20; i++) yield* Effect.yieldNow
    const early = woke
    yield* TestClock.adjust("59 minutes")
    for (let i = 0; i < 20; i++) yield* Effect.yieldNow
    const almost = woke
    yield* TestClock.adjust("1 minute")
    return { early, almost, woke: yield* Fiber.join(fiber) }
  }).pipe(
    Effect.provide(Remind.toLayer(({ id }) => Effect.as(Effect.andThen(Durable.sleep("1 hour"), Effect.sync(() => void (woke = true))), `woke:${id}`)).pipe(Layer.provideMerge(Test.durable))),
    Effect.provide(TestClock.layer())
  ))
  expect(result.early).toBe(false)
  expect(result.almost).toBe(false)
  expect(result.woke).toBe("woke:a")
}, 10_000)
