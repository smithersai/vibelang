import { expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Cause, Context, Deferred, Effect, Exit, Fiber, FileSystem, Layer, PlatformError } from "effect"
import { NodeFileSystem } from "@effect/platform-node"
import { Test } from "vibelang-runtime/experimental"

class Prices extends Context.Service<Prices, {
  readonly quote: (symbol: string, at: number) => Effect.Effect<bigint>
}>()("test/service-journal/Prices") {}

class Orders extends Context.Service<Orders, {
  readonly place: (order: { readonly symbol: string; readonly size: bigint }) => Effect.Effect<{ readonly id: string; readonly size: bigint }>
}>()("test/service-journal/Orders") {}

// Live services that yield between starting and answering, so fifty
// concurrent calls really interleave.
const livePrices = (calls: Array<string>) =>
  Layer.succeed(Prices, {
    quote: (symbol, at) =>
      Effect.gen(function*() {
        calls.push(`quote ${symbol} ${at}`)
        yield* Effect.sleep(`${at % 4} millis`)
        return BigInt(symbol.length) * 10n ** 20n + BigInt(at)
      })
  })

const liveOrders = (calls: Array<string>) =>
  Layer.succeed(Orders, {
    place: (order) =>
      Effect.gen(function*() {
        calls.push(`place ${order.symbol}`)
        yield* Effect.yieldNow
        return { id: `order-${order.symbol}`, size: order.size }
      })
  })

// Live services whose every handler dies: replay must never reach them.
const dyingPrices = Layer.succeed(Prices, { quote: () => Effect.die(new Error("live Prices reached")) })
const dyingOrders = Layer.succeed(Orders, { place: () => Effect.die(new Error("live Orders reached")) })

const scratch = () => mkdtempSync(join(tmpdir(), "vibelang-test-service-journal-"))

const fifty = Effect.gen(function*() {
  const prices = yield* Prices
  const orders = yield* Orders
  const results = yield* Effect.forEach(
    Array.from({ length: 50 }, (_, i) => i),
    (i) => i % 2 === 0
      ? Effect.map(prices.quote(`SYM${i}`, i), (price) => `quote ${i} ${price}`)
      : Effect.map(orders.place({ symbol: `SYM${i}`, size: 2n ** 65n + BigInt(i) }), (order) => `place ${order.id} ${order.size}`),
    { concurrency: "unbounded" }
  )
  return { results, left: (yield* Test.unconsumedSteps).length }
})

const recording = (path: string, prices: Layer.Layer<Prices>, orders: Layer.Layer<Orders>) =>
  Layer.mergeAll(Test.recordService(Prices, { live: prices }), Test.recordService(Orders, { live: orders })).pipe(
    Layer.provideMerge(Test.serviceJournal(path)),
    Layer.provide(NodeFileSystem.layer)
  )

const replaying = (path: string) =>
  Layer.mergeAll(Test.replayService(Prices), Test.replayService(Orders)).pipe(
    Layer.provideMerge(Test.serviceFixture(JSON.parse(readFileSync(path, "utf8"))))
  )

test("fifty concurrent calls through two services on one journal write one valid file holding every step", async () => {
  const dir = scratch()
  try {
    const path = join(dir, "market.replay.json")
    const calls: Array<string> = []
    const recorded = await Effect.runPromiseExit(Effect.provide(fifty, recording(path, livePrices(calls), liveOrders(calls))))
    expect(Exit.isSuccess(recorded)).toBe(true)
    expect(calls).toHaveLength(50)
    const fixture = JSON.parse(readFileSync(path, "utf8")) as Test.ServiceFixture
    expect(fixture.format).toBe("service/1")
    expect(fixture.steps).toHaveLength(50)
    expect(new Set(fixture.steps.map((step) => step.step)).size).toBe(50)
    expect(fixture.steps.filter((step) => step.service === Prices.key)).toHaveLength(25)
    expect(fixture.steps.filter((step) => step.service === Orders.key)).toHaveLength(25)
    expect(new Set(fixture.steps.map((step) => JSON.stringify(step.request)))).toEqual(
      new Set(Array.from({ length: 50 }, (_, i) =>
        JSON.stringify(i % 2 === 0 ? [`SYM${i}`, i] : [{ symbol: `SYM${i}`, size: { $bigint: String(2n ** 65n + BigInt(i)) } }])))
    )
    // The file replays every call, with the live services dying if reached.
    const replayed = await Effect.runPromiseExit(Effect.provide(fifty, Layer.merge(Layer.merge(dyingPrices, dyingOrders), replaying(path))))
    expect(replayed).toEqual(recorded)
    expect(Exit.isSuccess(replayed) && replayed.value.left).toBe(0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

const quoteFixture: Test.ServiceFixture = {
  format: "service/1",
  steps: [{
    step: `${Prices.key}.quote@fixture/1`, service: Prices.key, method: "quote",
    request: ["ABC", 2], exit: { _tag: "Success", value: { $bigint: "99" } }
  }]
}

test("an append preserves a step claimed while the rename is pending", async () => {
  const path = "/rec/market.replay.json"
  const pending = Deferred.makeUnsafe<void>()
  const resume = Deferred.makeUnsafe<void>()
  const paused = Layer.effect(FileSystem.FileSystem, Effect.map(FileSystem.FileSystem, (fs) => ({
    ...fs,
    rename: (from: string, to: string) => Effect.gen(function*() {
      yield* Deferred.succeed(pending, undefined)
      yield* Deferred.await(resume)
      yield* fs.rename(from, to)
    })
  }))).pipe(Layer.provide(Test.host({ files: { [path]: JSON.stringify(quoteFixture) } })))
  const layer = Test.recordService(Prices, { live: Layer.succeed(Prices, { quote: (_, at) => Effect.succeed(BigInt(at)) }) }).pipe(
    Layer.provideMerge(Test.serviceJournal(path)), Layer.provide(paused)
  )
  const program = Effect.gen(function*() {
    const prices = yield* Prices
    const appending = yield* Effect.forkChild(prices.quote("ABC", 1))
    yield* Deferred.await(pending)
    const hit = yield* prices.quote("ABC", 2)
    yield* Deferred.succeed(resume, undefined)
    yield* Fiber.join(appending)
    return { hit, left: yield* Test.unconsumedSteps, next: yield* prices.quote("ABC", 2) }
  })
  expect(await Effect.runPromise(Effect.provide(program, layer))).toEqual({ hit: 99n, left: [], next: 2n })
})

test("a hit after a miss skips live invocation and synchronous methods still work", async () => {
  class Market extends Context.Service<Market, Prices["Service"] & { label(): string }>()(Prices.key) {}
  const live = Layer.succeed(Market, {
    quote: (_, at) => {
      if (at === 2) throw new Error("live quote invoked on a replay hit")
      return Effect.succeed(BigInt(at))
    },
    label: () => "market"
  })
  const layer = Test.recordService(Market, { live }).pipe(Layer.provide(Test.serviceFixture(quoteFixture)))
  const program = Effect.gen(function*() {
    const market = yield* Market
    return [yield* market.quote("ABC", 1), yield* market.quote("ABC", 2), market.label()]
  })
  expect(await Effect.runPromise(Effect.provide(program, layer))).toEqual([1n, 99n, "market"])
})

test("a failed rename leaves the old file intact and the call dies", async () => {
  const path = "/rec/market.replay.json"
  const old = `${JSON.stringify({ format: "service/1", steps: [] }, null, 2)}\n`
  const renameFails = Layer.effect(
    FileSystem.FileSystem,
    Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      return {
        ...fs,
        rename: (_from: string, to: string) =>
          Effect.fail(PlatformError.systemError({ _tag: "PermissionDenied", module: "FileSystem", method: "rename", pathOrDescriptor: to }))
      }
    })
  ).pipe(Layer.provide(Test.host({ files: { [path]: old } })))
  const program = Effect.gen(function*() {
    const exit = yield* Effect.exit(Effect.provide(
      Effect.gen(function*() {
        return yield* (yield* Prices).quote("ABC", 1)
      }),
      Test.recordService(Prices, { live: livePrices([]) }).pipe(Layer.provide(Test.serviceJournal(path)))
    ))
    const fs = yield* FileSystem.FileSystem
    return { exit, text: yield* fs.readFileString(path), files: yield* fs.readDirectory("/rec") }
  })
  const { exit, text, files } = await Effect.runPromise(Effect.provide(program, renameFails))
  expect(Exit.isFailure(exit) && Cause.hasDies(exit.cause)).toBe(true)
  expect(Cause.pretty((exit as Exit.Failure<unknown, unknown>).cause)).toContain("rename")
  expect(text).toBe(old)
  // The new text reached only the temporary file.
  expect(files.filter((file) => file.endsWith(".tmp"))).toHaveLength(1)
})

test("recording the same run twice gives byte-identical files", async () => {
  const dir = scratch()
  try {
    const sequential = Effect.gen(function*() {
      const prices = yield* Prices
      const orders = yield* Orders
      const a = yield* prices.quote("AAA", 3)
      const b = yield* orders.place({ symbol: "AAA", size: a })
      const c = yield* prices.quote("AAA", 3)
      return [a, b.size, c]
    })
    const first = join(dir, "first.replay.json")
    const second = join(dir, "second.replay.json")
    await Effect.runPromise(Effect.provide(sequential, recording(first, livePrices([]), liveOrders([]))))
    await Effect.runPromise(Effect.provide(sequential, recording(second, livePrices([]), liveOrders([]))))
    expect(readFileSync(first).equals(readFileSync(second))).toBe(true)
    const steps = (JSON.parse(readFileSync(first, "utf8")) as Test.ServiceFixture).steps
    // Two equal requests are two steps, numbered by occurrence.
    expect(steps.map((step) => step.step.replace(/@[0-9a-f]{16}/, "@<digest>"))).toEqual([
      `${Prices.key}.quote@<digest>/1`,
      `${Orders.key}.place@<digest>/1`,
      `${Prices.key}.quote@<digest>/2`
    ])
    expect(steps[0]!.step.split("@")[1]!.split("/")[0]).toBe(steps[2]!.step.split("@")[1]!.split("/")[0])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("recordService never builds the live layer when the journal answers every call", async () => {
  const dir = scratch()
  try {
    const path = join(dir, "market.replay.json")
    const program = Effect.gen(function*() {
      return yield* (yield* Prices).quote("XYZ", 2)
    })
    const calls: Array<string> = []
    const first = await Effect.runPromiseExit(Effect.provide(program, recording(path, livePrices(calls), liveOrders(calls))))
    expect(calls).toEqual(["quote XYZ 2"])
    let builds = 0
    const counted = Layer.effect(Prices, Effect.sync(() => {
      builds++
      return { quote: () => Effect.die(new Error("live Prices reached")) }
    }))
    const again = await Effect.runPromiseExit(Effect.provide(program, recording(path, counted, dyingOrders)))
    expect(again).toEqual(first)
    expect(builds).toBe(0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("replay with live layers whose handlers die succeeds, because replayService overrides them", async () => {
  const dir = scratch()
  try {
    const path = join(dir, "market.replay.json")
    const program = Effect.gen(function*() {
      const price = yield* (yield* Prices).quote("LIVE", 7)
      const order = yield* (yield* Orders).place({ symbol: "LIVE", size: price })
      return order.size
    })
    const recorded = await Effect.runPromiseExit(Effect.provide(program, recording(path, livePrices([]), liveOrders([]))))
    expect(Exit.isSuccess(recorded)).toBe(true)
    // The language's own layer still provides the services; the replayed ones win.
    const live = Layer.merge(dyingPrices, dyingOrders)
    const replayed = await Effect.runPromiseExit(Effect.provide(program, Layer.merge(live, replaying(path))))
    expect(replayed).toEqual(recorded)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("a step recorded over a read-only fixture lives in memory; the fixture is never written", async () => {
  const dir = scratch()
  try {
    const path = join(dir, "market.replay.json")
    writeFileSync(path, `${JSON.stringify({ format: "service/1", steps: [] }, null, 2)}\n`)
    const before = readFileSync(path)
    const program = Effect.gen(function*() {
      const prices = yield* Prices
      yield* prices.quote("MEM", 1)
      return (yield* Test.unconsumedSteps).length
    })
    const exit = await Effect.runPromiseExit(Effect.provide(
      program,
      Test.recordService(Prices, { live: livePrices([]) }).pipe(Layer.provideMerge(Test.serviceFixture(JSON.parse(before.toString()))))
    ))
    expect(Exit.isSuccess(exit) && exit.value).toBe(0)
    expect(readFileSync(path).equals(before)).toBe(true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("a malformed journal fails the layer with InvalidFixture", async () => {
  const dir = scratch()
  try {
    const path = join(dir, "bad.replay.json")
    writeFileSync(path, JSON.stringify({ format: "service/2", steps: [] }))
    const exit = await Effect.runPromiseExit(Effect.provide(Test.unconsumedSteps, Test.serviceJournal(path).pipe(Layer.provide(NodeFileSystem.layer))))
    expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toBeInstanceOf(Test.InvalidFixture)
    writeFileSync(path, "{ not json")
    const notJson = await Effect.runPromiseExit(Effect.provide(Test.unconsumedSteps, Test.serviceJournal(path).pipe(Layer.provide(NodeFileSystem.layer))))
    expect(Exit.isFailure(notJson) && (Cause.squash(notJson.cause) as Test.InvalidFixture).message).toContain("is not JSON")
    const fixture = await Effect.runPromiseExit(Effect.provide(Test.unconsumedSteps, Test.serviceFixture({ format: "service/1", steps: [{ step: 1 }] } as unknown as Test.ServiceFixture)))
    expect(Exit.isFailure(fixture) && Cause.squash(fixture.cause)).toBeInstanceOf(Test.InvalidFixture)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
