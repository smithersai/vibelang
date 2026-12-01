import { expect, test } from "bun:test"
import { Effect, Exit, Schema } from "effect"
import * as Fuzz from "../src/experimental/Fuzz.js"

// VIP-70 rule 10 and VIP-71 rule 1: `it.effect.fuzz` runs a property under
// the fuzzer for a bounded number of executions. `@effect/vitest` has no
// `fuzz`, so `Fuzz.extend(it)` gives `it` one.

// A stand-in for `@effect/vitest`'s `it`: it records what is registered.
const fakeIt = () => {
  const registered: Array<{ name: string; self: () => Effect.Effect<unknown, unknown>; timeout: unknown }> = []
  const effect = Object.assign(
    (name: string, self: () => Effect.Effect<unknown, unknown>, timeout?: unknown) => void registered.push({ name, self, timeout }),
    { skip: "kept" }
  )
  return { it: { effect, live: "kept" }, registered }
}

test("VIP-70 rule 10: it.effect.fuzz registers an Effect test that passes when the property holds", async () => {
  const { it, registered } = fakeIt()
  const extended = Fuzz.extend(it)
  expect(extended.live).toBe("kept")
  expect(extended.effect.skip).toBe("kept")
  let calls = 0
  extended.effect.fuzz("reversing twice is identity", Schema.Array(Schema.Int), (xs) => {
    calls++
    return JSON.stringify([...xs].reverse().reverse()) === JSON.stringify(xs)
  }, { executions: 300, seed: 1 }, 5_000)
  expect(registered.map((r) => [r.name, r.timeout])).toEqual([["reversing twice is identity", 5_000]])
  const exit = await Effect.runPromiseExit(registered[0]!.self())
  expect(Exit.isSuccess(exit)).toBe(true)
  expect(calls).toBeGreaterThanOrEqual(300)
})

test("VIP-70 rule 10: a falsified property fails the test with the report's message, and the budget is bounded by default", async () => {
  const { it, registered } = fakeIt()
  let calls = 0
  Fuzz.extend(it).effect.fuzz("every number is small", Schema.Int, (n) => {
    calls++
    return Effect.succeed(Math.abs(n) < 50)
  })
  const exit = await Effect.runPromiseExit(registered[0]!.self())
  expect(Exit.isFailure(exit)).toBe(true)
  const error = Exit.isFailure(exit) ? exit.cause.reasons.find((r) => r._tag === "Fail") : undefined
  expect((error as { error: Fuzz.FuzzTestFailed } | undefined)?.error).toBeInstanceOf(Fuzz.FuzzTestFailed)
  expect(String((error as { error: Fuzz.FuzzTestFailed }).error.message)).toContain("Fuzzing found 1 failure")
  expect(calls).toBeLessThan(Fuzz.testExecutions)

  // With no budget in its options, a property that holds runs a bounded number of executions.
  let held = 0
  Fuzz.extend(it).effect.fuzz("every integer is an integer", Schema.Int, (n) => (held++, Number.isInteger(n)))
  expect(Exit.isSuccess(await Effect.runPromiseExit(registered[1]!.self()))).toBe(true)
  expect(held).toBeGreaterThanOrEqual(Fuzz.testExecutions)
  expect(held).toBeLessThanOrEqual(Fuzz.testExecutions * 2)
})

test("VIP-70 rule 2: with no maxFindings a run stops at its first finding", async () => {
  const report = await Effect.runPromise(Fuzz.run(Schema.Int, (n) => (n % 2 === 0 ? n < 1_000_000 && n > -1_000_000 && n % 4 !== 0 : n < 300), {
    seed: 3,
    executions: 5_000
  }))
  expect(report._tag).toBe("Falsified")
  if (report._tag !== "Falsified") return
  expect(report.findings).toHaveLength(1)
  expect(report.stats.stoppedBy).toBe("Findings")
})

test("VIP-70 rule 10: the extended `it` still registers ordinary tests, and keeps it.effect.fuzz", async () => {
  // `@effect/vitest`'s `it` is itself a function: `it(name, body)`.
  const ordinary: Array<string> = []
  const { it: base, registered } = fakeIt()
  const callable = Object.assign((name: string, _body: () => void) => void ordinary.push(name), base)
  const it = Fuzz.extend(callable)
  it("ordinary test", () => {})
  expect(ordinary).toEqual(["ordinary test"])
  it.effect("an effect test", () => Effect.void)
  it.effect.fuzz("integers are integers", Schema.Int, (n) => Number.isInteger(n), { executions: 10, seed: 1 })
  expect(registered.map((r) => r.name)).toEqual(["an effect test", "integers are integers"])
  expect(it.live).toBe("kept")
  expect(it.effect.skip).toBe("kept")
  expect(Exit.isSuccess(await Effect.runPromiseExit(registered[1]!.self()))).toBe(true)
})
