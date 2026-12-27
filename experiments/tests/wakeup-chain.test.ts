// F10: cross-fiber wake-up chains on Effect. See kernel-wakeups.test.ts for K10a and K10b.
// Fiber i waits for its own wake-up and then wakes fiber i + 1. Effect runs a
// woken fiber synchronously on the waker's JS stack (effect-facts F6), so a
// long chain nests run loops.
import { expect, test } from "bun:test"
import { Cause, Deferred, Effect, Exit, Fiber, Tracer } from "effect"

const settle = Effect.sleep("50 millis")

const defects = (fibers: ReadonlyArray<Fiber.Fiber<unknown, unknown>>) =>
  fibers
    .map((fiber) => fiber.pollUnsafe())
    .filter((exit): exit is Exit.Failure<unknown, unknown> => exit !== undefined && Exit.isFailure(exit))
    .map((exit) => String(Cause.squash(exit.cause)))

test("F10a Effect: a Deferred wake-up chain exhausts a bounded stack and strands the rest", async () => {
  const N = 5_000
  const stackBudget = 64
  let depth = 0
  let exhausted = false
  const tracer: Tracer.Tracer = {
    ...Effect.runSync(Effect.service(Tracer.Tracer)),
    context(primitive, fiber) {
      depth++
      try {
        // A real host overflow can leave Effect spinning in its error handler:
        // the handler needs the same exhausted stack. Trip a logical budget
        // once, with native headroom for recovery, to measure the unbounded
        // inline wake-up chain independently of JIT and host stack size.
        if (depth > stackBudget && !exhausted) {
          exhausted = true
          throw new RangeError("Maximum call stack size exceeded (F10a logical stack budget)")
        }
        return primitive["~effect/Effect/evaluate"](fiber)
      } finally {
        depth--
      }
    }
  }
  const result = await Effect.runPromise(Effect.gen(function*() {
    const gates = yield* Effect.forEach(Array.from({ length: N + 1 }), () => Deferred.make<number>())
    const fibers: Array<Fiber.Fiber<unknown, unknown>> = []
    let reached = -1
    for (let i = 0; i < N; i++) {
      const here = gates[i]!
      const next = gates[i + 1]!
      fibers.push(yield* Effect.forkChild(Effect.flatMap(Deferred.await(here), (n) => {
        reached = n
        return Deferred.succeed(next, n + 1)
      })))
    }
    yield* Effect.yieldNow
    yield* Deferred.succeed(gates[0]!, 0)
    yield* settle
    const finished = yield* Deferred.isDone(gates[N]!)
    return { reached, finished, defects: defects(fibers) }
  }).pipe(Effect.provideService(Tracer.Tracer, tracer)))
  console.log(`\n--- F10a reached ${result.reached} of ${N}; defects: ${result.defects.length} (${result.defects[0]?.slice(0, 50)})`)
  expect(result.finished).toBe(false)
  expect(result.reached).toBeLessThan(N - 1)
  expect(result.reached).toBeLessThan(stackBudget)
  expect(exhausted).toBe(true)
  expect(result.defects.length).toBe(1)
  expect(result.defects[0]).toContain("Maximum call stack size exceeded (F10a logical stack budget)")
})
