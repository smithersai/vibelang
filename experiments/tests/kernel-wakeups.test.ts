// The historical kernel bounds the chain measured by F10a in wakeup-chain.test.ts.
import { expect, test } from "bun:test"
import { Deferred, Effect, Exit, Fiber } from "effect"
import { suspend, wakeConfig } from "../../packages/runtime/src/kernel/kernel.ts"

const settle = Effect.sleep("50 millis")

test("K10a kernel: a chain of 100000 suspend wake-ups completes", async () => {
  const N = 100_000
  const resumers: Array<{ resume: (n: number) => boolean }> = []
  const exit = await Effect.runPromiseExit(Effect.gen(function*() {
    const done = yield* Deferred.make<number>()
    for (let i = 0; i < N; i++) {
      yield* Effect.forkChild(Effect.gen(function*() {
        const n = yield* suspend<number>((r) => void (resumers[i] = r))
        if (i + 1 < N) resumers[i + 1]!.resume(n + 1)
        else yield* Deferred.succeed(done, n)
      }))
    }
    yield* Effect.yieldNow
    resumers[0]!.resume(0)
    return yield* Deferred.await(done)
  }))
  expect(Exit.isSuccess(exit) && exit.value).toBe(N - 1)
})

test("K10b kernel: cancellation that beats a deferred delivery releases the value", async () => {
  const released: Array<string> = []
  const previous = wakeConfig.budget
  wakeConfig.budget = 0 // force every delivery to be deferred
  try {
    let resumer: { resume: (v: string) => boolean } | undefined
    const exit = await Effect.runPromiseExit(Effect.gen(function*() {
      const fiber = yield* Effect.forkChild(
        suspend<string>((r) => void (resumer = r), { release: (v) => void released.push(v) })
      )
      yield* Effect.sleep("1 millis")
      const accepted = resumer!.resume("connection-1") // deferred, not yet delivered
      yield* Fiber.interrupt(fiber) // cancellation wins before the task runs
      yield* settle
      return { accepted, exit: yield* Fiber.await(fiber) }
    }))
    expect(Exit.isSuccess(exit) && exit.value.accepted).toBe(true)
    expect(Exit.isSuccess(exit) && Exit.hasInterrupts(exit.value.exit)).toBe(true)
    expect(released).toEqual(["connection-1"])
  } finally {
    wakeConfig.budget = previous
  }
})
