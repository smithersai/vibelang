import { expect, test } from "bun:test"
import { Cause, Effect, Exit, Redacted } from "effect"
import { check, fixed, jsonText, ranSync, repeated, revealed, uriComponent, uriText } from "../src/total.js"

test("jsonText writes what JSON.stringify writes, and null where it would throw", () => {
  expect(jsonText({ a: [1, "b"] })).toBe(JSON.stringify({ a: [1, "b"] }))
  expect(jsonText({ a: 1, b: 2 }, ["a"])).toBe('{"a":1}')
  expect(jsonText({ a: 1 }, (_key, value) => typeof value === "number" ? value * 2 : value)).toBe('{"a":2}')
  expect(jsonText([1], null, 2)).toBe("[\n  1\n]")
  const cycle: Record<string, unknown> = {}
  cycle.self = cycle
  expect(jsonText(cycle)).toBe("null")
  expect(jsonText(1n)).toBe("null")
  expect(jsonText({ toJSON: () => { throw new Error("no") } })).toBe("null")
  expect(jsonText(() => 1)).toBe("null")
  expect(jsonText(undefined)).toBe("null")
})

test("uriComponent and uriText encode as the built-ins do, and write a lone surrogate as U+FFFD", () => {
  expect(uriComponent("a b/c?d")).toBe(encodeURIComponent("a b/c?d"))
  expect(uriComponent(12)).toBe("12")
  expect(uriComponent(true)).toBe("true")
  expect(uriComponent("😀")).toBe(encodeURIComponent("😀"))
  expect(uriComponent("a\uD800b")).toBe(encodeURIComponent("a�b"))
  expect(uriComponent("\uDC00")).toBe(encodeURIComponent("�"))
  expect(uriText("https://x.test/a b?q=1")).toBe(encodeURI("https://x.test/a b?q=1"))
  expect(uriText("/\uD83D")).toBe(encodeURI("/�"))
})

test("fixed, repeated and revealed fall back where the built-ins throw", () => {
  expect(fixed(1.005, 2)).toBe((1.005).toFixed(2))
  expect(fixed(3)).toBe("3")
  expect(fixed(1.5, 101)).toBe("1.5")
  expect(repeated("ab", 3)).toBe("ababab")
  expect(repeated("ab", -1)).toBe("")
  expect(repeated("ab", Infinity)).toBe("")
  const secret = Redacted.make("hunter2")
  expect(revealed(secret)).toBe("hunter2")
  Redacted.wipeUnsafe(secret)
  expect(revealed(secret)).toBe("")
})

test("check passes the assertion's result through and fails with UnknownError when it throws", async () => {
  expect(await Effect.runPromise(check((a: number, b: number) => a + b, 1, 2))).toBe(3)
  const thrown = new Error("expected 1 to equal 2")
  const exit = await Effect.runPromiseExit(check((a: number, b: number) => { if (a !== b) throw thrown }, 1, 2))
  expect(Exit.isFailure(exit)).toBe(true)
  if (Exit.isFailure(exit)) {
    const error = Cause.squash(exit.cause)
    expect(error).toBeInstanceOf(Cause.UnknownError)
    expect((error as Cause.UnknownError).cause).toBe(thrown)
  }
})

test("check does not call the assertion until the Effect runs", async () => {
  let calls = 0
  const checked = check(() => { calls++ })
  expect(calls).toBe(0)
  await Effect.runPromise(checked)
  expect(calls).toBe(1)
})

test("ranSync runs a synchronous effect that cannot fail", () => {
  expect(ranSync(Effect.succeed(4))).toBe(4)
  expect(ranSync(Effect.orDie(Effect.succeed("x")))).toBe("x")
})
