import { expect, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import fc from "fast-check"
import { Cause, Context, Effect, Exit, Layer, Redacted, Schema } from "effect"
import { NodeFileSystem } from "@effect/platform-node"
import { Test } from "vibelang-runtime/experimental"
import { checkProperty } from "../../../scripts/testing/property.mjs"

// A ledger shaped like the eth slice's: amounts are bigints, so a lossy
// encoding fails visibly.
class Chain extends Context.Service<Chain, {
  readonly balanceOf: (holder: string) => Effect.Effect<bigint>
  readonly echo: (value: unknown) => Effect.Effect<unknown>
  readonly tally: (counts: Map<string, number>) => Effect.Effect<number>
  readonly stamp: (at: number) => Effect.Effect<{ readonly when: Date }>
}>()("test/service-encoding/Chain") {}

const above64 = 2n ** 64n + 12345n
const nested = {
  big: above64 * 3n,
  negative: -(2n ** 70n),
  zero: 0n,
  list: [1n, -1n, 2n ** 100n, { inner: [above64] }],
  text: "plain",
  flag: true,
  none: null
}

const liveChain = (calls: Array<string>) =>
  Layer.succeed(Chain, {
    balanceOf: (holder) => Effect.sync(() => (calls.push(`balanceOf ${holder}`), holder === "whale" ? above64 * 7n : -above64)),
    echo: (value) => Effect.sync(() => (calls.push("echo"), value)),
    tally: (counts) => Effect.sync(() => (calls.push("tally"), [...counts.values()].reduce((a, b) => a + b, 0))),
    stamp: (at) => Effect.sync(() => (calls.push("stamp"), { when: new Date(at) }))
  })

const withChain = <A, E, R>(use: (chain: Chain["Service"]) => Effect.Effect<A, E, R>) =>
  Effect.gen(function*() {
    return yield* use(yield* Chain)
  })

const scratch = () => mkdtempSync(join(tmpdir(), "vibelang-test-service-encoding-"))

const recordIn = <A, E>(
  path: string,
  live: Layer.Layer<Chain>,
  effect: Effect.Effect<A, E, Chain | Test.ServiceJournal>,
  schema?: Test.ServiceSchema<Chain["Service"]>
) =>
  Effect.runPromiseExit(Effect.provide(
    effect,
    Layer.provideMerge(Test.recordService(Chain, { live, schema }), Test.serviceJournal(path)).pipe(Layer.provide(NodeFileSystem.layer))
  ))

const replayFrom = <A, E>(path: string, effect: Effect.Effect<A, E, Chain | Test.ServiceJournal>, schema?: Test.ServiceSchema<Chain["Service"]>) =>
  Effect.runPromiseExit(Effect.provide(
    effect,
    Layer.provideMerge(Test.replayService(Chain, { schema }), Test.serviceFixture(JSON.parse(readFileSync(path, "utf8"))))
  ))

const useChain = Effect.gen(function*() {
  const chain = yield* Chain
  return {
    whale: yield* chain.balanceOf("whale"),
    minnow: yield* chain.balanceOf("minnow"),
    echoed: yield* chain.echo(nested),
    left: (yield* Test.unconsumedSteps).length
  }
})

test("bigints above 2^64, negative, zero and nested in records and arrays round-trip without a schema", async () => {
  const dir = scratch()
  try {
    const path = join(dir, "chain.replay.json")
    const calls: Array<string> = []
    const recorded = await recordIn(path, liveChain(calls), useChain)
    expect(Exit.isSuccess(recorded)).toBe(true)
    expect(calls).toEqual(["balanceOf whale", "balanceOf minnow", "echo"])
    const text = readFileSync(path, "utf8")
    expect(text).toContain(`"$bigint": "${above64 * 7n}"`)
    expect(text).toContain(`"$bigint": "${-(2n ** 70n)}"`)
    const replayed = await replayFrom(path, useChain)
    expect(replayed).toEqual(recorded)
    if (!Exit.isSuccess(replayed)) throw new Error("replay failed")
    expect(replayed.value.whale).toBe(above64 * 7n)
    expect(replayed.value.minnow).toBe(-above64)
    expect(replayed.value.echoed).toEqual(nested)
    expect(replayed.value.left).toBe(0)
    expect(typeof (replayed.value.echoed as typeof nested).list[2]).toBe("bigint")
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("bigints round-trip through a Schema.BigInt codec, which stores them as decimal strings", async () => {
  const dir = scratch()
  try {
    const path = join(dir, "chain.replay.json")
    const schema: Test.ServiceSchema<Chain["Service"]> = {
      balanceOf: { args: Schema.Tuple([Schema.String]), success: Schema.BigInt }
    }
    const program = Effect.gen(function*() {
      const chain = yield* Chain
      return [yield* chain.balanceOf("whale"), yield* chain.balanceOf("minnow")]
    })
    const recorded = await recordIn(path, liveChain([]), program, schema)
    expect(Exit.isSuccess(recorded) && recorded.value).toEqual([above64 * 7n, -above64])
    const steps = JSON.parse(readFileSync(path, "utf8")).steps
    expect(steps[0].exit).toEqual({ _tag: "Success", value: String(above64 * 7n) })
    expect(steps[0].step).toMatch(/^test\/service-encoding\/Chain\.balanceOf@[0-9a-f]{16}\/1$/)
    const replayed = await replayFrom(path, program, schema)
    expect(replayed).toEqual(recorded)
    // The codec is what decodes a string back to a bigint: without it the value stays a string.
    const raw = await replayFrom(path, program)
    expect(Exit.isSuccess(raw) && raw.value).toEqual([String(above64 * 7n), String(-above64)])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("a Map argument without a codec dies with NotSerializable naming its path, and nothing is written", async () => {
  const dir = scratch()
  try {
    const path = join(dir, "chain.replay.json")
    const calls: Array<string> = []
    const exit = await recordIn(path, liveChain(calls), withChain((chain) => chain.tally(new Map([["a", 1]]))))
    const error = Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined
    expect(error).toBeInstanceOf(Test.NotSerializable)
    expect((error as Test.NotSerializable).path).toBe("args[0]")
    expect((error as Test.NotSerializable).reason).toContain("a Map")
    expect((error as Test.NotSerializable).method).toBe("tally")
    expect(calls).toEqual([])
    expect(existsSync(path)).toBe(false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("a Map with a codec records, and encodeServiceCall reports a value without one in its typed channel", async () => {
  const dir = scratch()
  try {
    const path = join(dir, "chain.replay.json")
    const schema: Test.ServiceSchema<Chain["Service"]> = {
      tally: { args: Schema.Tuple([Schema.ReadonlyMap(Schema.String, Schema.Number)]) }
    }
    const program = withChain((chain) => chain.tally(new Map([["b", 2], ["a", 1]])))
    const recorded = await recordIn(path, liveChain([]), program, schema)
    expect(Exit.isSuccess(recorded) && recorded.value).toBe(3)
    expect(await replayFrom(path, program, schema)).toEqual(recorded)
    const caught = await Effect.runPromise(
      Test.encodeServiceCall("Chain", "tally", [new Map([["a", 1]])]).pipe(
        Effect.map(() => "encoded"),
        Effect.catchTag("NotSerializable", (error) => Effect.succeed(`${error.path}: ${error.reason}`))
      )
    )
    expect(caught).toStartWith("args[0]: a Map")
    const encoded = await Effect.runPromise(Test.encodeServiceCall("Chain", "tally", [new Map([["a", 1]])], schema))
    expect(encoded.request).toEqual([[["a", 1]]])
    expect(encoded.digest).toMatch(/^[0-9a-f]{16}$/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("an unencodable result dies with NotSerializable that names the pending step, and nothing is written", async () => {
  const dir = scratch()
  try {
    const path = join(dir, "chain.replay.json")
    const exit = await recordIn(path, liveChain([]), withChain((chain) => chain.stamp(0)))
    const error = Exit.isFailure(exit) ? Cause.squash(exit.cause) as Test.NotSerializable : undefined
    expect(error?._tag).toBe("NotSerializable")
    expect(error?.path).toBe("success.when")
    expect(error?.step).toMatch(/\.stamp@[0-9a-f]{16}\/1$/)
    expect(existsSync(path)).toBe(false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("encodeServiceCall refuses each value JSON cannot hold, by path", async () => {
  const cycle: Record<string, unknown> = {}
  cycle.self = cycle
  const cases: ReadonlyArray<readonly [unknown, string, string]> = [
    [new Set([1]), "args[0]", "a Set"],
    [() => 1, "args[0]", "a function"],
    [Symbol("s"), "args[0]", "a symbol"],
    [{ deep: [Number.NaN] }, "args[0].deep[0]", "NaN"],
    [{ "odd key": Infinity }, "args[0][\"odd key\"]", "Infinity"],
    ["\ud800", "args[0]", "lone surrogate"],
    [cycle, "args[0].self", "cycle"],
    [{ $bigint: "12", other: undefined }, "args[0]", "reserved for BigInt"],
    [{ $bigint: "1" }, "args[0]", "reserved for BigInt"],
    [{ secret: Redacted.make("hunter2") }, "args[0].secret", "Redacted"]
  ]
  for (const [value, path, reason] of cases) {
    const error = await Effect.runPromise(Effect.flip(Test.encodeServiceCall("S", "m", [value])))
    expect(error.path).toBe(path)
    expect(error.reason).toContain(reason)
    expect(error.message).toContain(path)
  }
  // `undefined` follows JSON: absent in an object, null in an array.
  const plain = await Effect.runPromise(Test.encodeServiceCall("S", "m", [{ a: undefined, b: [undefined, 1n] }]))
  expect(plain.request).toEqual([{ b: [null, { $bigint: "1" }] }])
})

test("an own __proto__ key survives request encoding and replay as data", async () => {
  const dir = scratch()
  try {
    const path = join(dir, "proto.replay.json")
    const value = { ["__proto__"]: { amount: 3n } }
    const program = withChain((chain) => chain.echo(value))
    expect(await recordIn(path, liveChain([]), program)).toEqual(Exit.succeed(value))
    const request = JSON.parse(readFileSync(path, "utf8")).steps[0].request[0]
    expect(Object.hasOwn(request, "__proto__")).toBe(true)
    const replayed = await replayFrom(path, program)
    if (!Exit.isSuccess(replayed)) throw new Error("replay failed")
    expect(Object.getPrototypeOf(replayed.value)).toBe(Object.prototype)
    expect(Object.hasOwn(replayed.value as object, "__proto__")).toBe(true)
    expect(replayed.value).toEqual(value)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("property: what recordService writes, replayService answers identically", async () => {
  const leaf = fc.oneof(
    fc.bigInt({ min: -(2n ** 130n), max: 2n ** 130n }),
    fc.integer(),
    fc.double({ noNaN: true, noDefaultInfinity: true }).map((n) => (Object.is(n, -0) ? 0 : n)),
    fc.string(),
    fc.boolean(),
    fc.constant(null)
  )
  const json = fc.letrec((tie) => ({
    value: fc.oneof({ depthSize: "small" }, leaf, fc.array(tie("value"), { maxLength: 3 }), fc.dictionary(fc.string().filter((k) => k !== "$bigint"), tie("value"), { maxKeys: 3 }))
  })).value
  await checkProperty(fc, {
    name: "test-service-record-replay-roundtrip",
    rule: "VIP-71 extension: Test.recordService writes each miss; Test.replayService of that file answers the same values",
    command: "bun test tests/experimental-test-service-encoding.test.ts",
    arbitrary: fc.array(json, { minLength: 1, maxLength: 5 }),
    numRuns: 40,
    check: async (values: ReadonlyArray<unknown>) => {
      const dir = scratch()
      try {
        const path = join(dir, "roundtrip.replay.json")
        const program = Effect.gen(function*() {
          const chain = yield* Chain
          const answers = yield* Effect.forEach(values, (value) => chain.echo(value))
          return { answers, left: (yield* Test.unconsumedSteps).length }
        })
        const recorded = await recordIn(path, liveChain([]), program)
        expect(Exit.isSuccess(recorded)).toBe(true)
        const replayed = await replayFrom(path, program)
        expect(replayed).toEqual(recorded)
        expect(Exit.isSuccess(replayed) && replayed.value.answers).toEqual(values)
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }
  })
}, 60000)
