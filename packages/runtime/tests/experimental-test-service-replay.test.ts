import { expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Cause, Context, Effect, Exit, Layer, Schema } from "effect"
import { NodeFileSystem } from "@effect/platform-node"
import { Durable, Test } from "vibelang-runtime/experimental"

// The eth slice's Ledger, as packages/lang-cli/test/fixtures/eth/src/Ledger.vibe
// declares it: amounts are bigints, and LedgerSchema gives every method a codec.
class Receipt extends Schema.Class<Receipt>("Receipt")({
  txHash: Schema.String,
  from: Schema.String,
  to: Schema.String,
  amount: Schema.BigInt
}) {}

class InsufficientFunds extends Schema.TaggedError<InsufficientFunds>()("InsufficientFunds", {
  holder: Schema.String,
  short: Schema.BigInt
}) {}

class Ledger extends Context.Service<Ledger, {
  readonly balanceOf: (holder: string) => Effect.Effect<bigint>
  readonly transfer: (from: string, to: string, amount: bigint) => Effect.Effect<Receipt, InsufficientFunds>
  readonly chainId: number
}>()("test/service-replay/Ledger") {}

const LedgerSchema = {
  balanceOf: { args: Schema.Tuple([Schema.String]), success: Schema.BigInt },
  transfer: { args: Schema.Tuple([Schema.String, Schema.String, Schema.BigInt]), success: Receipt, failure: InsufficientFunds }
}

const opening = 10n ** 24n
const ledgerScripted = (calls: Array<string>) =>
  Layer.sync(Ledger, () => {
    const balances = new Map<string, bigint>()
    let count = 0
    const balance = (holder: string) => balances.get(holder) ?? opening
    return {
      chainId: 31337,
      balanceOf: (holder) => Effect.sync(() => (calls.push(`balanceOf ${holder}`), balance(holder))),
      transfer: (from, to, amount) =>
        Effect.suspend(() => {
          calls.push(`transfer ${amount}`)
          if (balance(from) < amount) return Effect.fail(new InsufficientFunds({ holder: from, short: amount - balance(from) }))
          balances.set(from, balance(from) - amount)
          balances.set(to, balance(to) + amount)
          count += 1
          return Effect.succeed(new Receipt({ txHash: `0x${count.toString(16).padStart(64, "0")}`, from, to, amount }))
        })
    }
  })

const scratch = () => mkdtempSync(join(tmpdir(), "vibelang-test-service-replay-"))

const record = <A, E>(path: string, live: Layer.Layer<Ledger>, effect: Effect.Effect<A, E, Ledger>, schema?: Test.ServiceSchema<Ledger["Service"]>) =>
  Effect.runPromiseExit(Effect.provide(
    effect,
    Test.recordService(Ledger, { live, schema }).pipe(Layer.provide(Test.serviceJournal(path)), Layer.provide(NodeFileSystem.layer))
  ))

const replay = <A, E>(path: string, effect: Effect.Effect<A, E, Ledger | Test.ServiceJournal>, schema?: Test.ServiceSchema<Ledger["Service"]>) =>
  Effect.runPromiseExit(Effect.provide(
    effect,
    Test.replayService(Ledger, { schema }).pipe(Layer.provideMerge(Test.serviceFixture(JSON.parse(readFileSync(path, "utf8")))))
  ))

const alice = "0x00000000000000000000000000000000000000a1"
const bob = "0x00000000000000000000000000000000000000b2"
const big = 2n ** 64n * 1000n + 7n

const pay = (amount: bigint) =>
  Effect.gen(function*() {
    const ledger = yield* Ledger
    const receipt = yield* ledger.transfer(alice, bob, amount)
    return { receipt, after: yield* ledger.balanceOf(bob) }
  })

test("the eth slice's Ledger records and replays bigints above 2^64 through LedgerSchema, with class instances back", async () => {
  const dir = scratch()
  try {
    const path = join(dir, "ledger.replay.json")
    const calls: Array<string> = []
    const recorded = await record(path, ledgerScripted(calls), pay(big), LedgerSchema)
    expect(calls).toEqual([`transfer ${big}`, `balanceOf ${bob}`])
    expect(Exit.isSuccess(recorded) && recorded.value.after).toBe(opening + big)
    const replayed = await replay(path, pay(big), LedgerSchema)
    expect(Exit.isSuccess(replayed)).toBe(true)
    if (!Exit.isSuccess(replayed) || !Exit.isSuccess(recorded)) return
    expect(replayed.value.receipt).toBeInstanceOf(Receipt)
    expect(replayed.value.receipt.amount).toBe(big)
    expect(replayed.value).toEqual(recorded.value)
    expect(JSON.parse(readFileSync(path, "utf8")).steps[0].request).toEqual([alice, bob, String(big)])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("without LedgerSchema the same calls round-trip through the tagged BigInt encoding", async () => {
  const dir = scratch()
  try {
    const path = join(dir, "ledger.replay.json")
    // Without a codec a class instance has no JSON form, so this run reads balances only.
    const balances = Effect.gen(function*() {
      const ledger = yield* Ledger
      return [yield* ledger.balanceOf(alice), yield* ledger.balanceOf(bob)]
    })
    const recorded = await record(path, ledgerScripted([]), balances)
    expect(JSON.parse(readFileSync(path, "utf8")).steps[0].exit).toEqual({ _tag: "Success", value: { $bigint: String(opening) } })
    expect(await replay(path, balances)).toEqual(recorded)
    const receipt = await record(join(dir, "receipt.replay.json"), ledgerScripted([]), pay(1n))
    const error = Exit.isFailure(receipt) ? Cause.squash(receipt.cause) as Test.NotSerializable : undefined
    expect(error?._tag).toBe("NotSerializable")
    expect(error?.reason).toContain("an instance of Receipt")
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("a typed failure replays and matches catchTag, as a class with a codec and as a plain object without one", async () => {
  const dir = scratch()
  try {
    const overdraw = pay(opening * 2n).pipe(
      Effect.map(() => "paid"),
      Effect.catchTag("InsufficientFunds", (error) => Effect.succeed(`short ${error.short} (${error instanceof InsufficientFunds ? "class" : "plain"})`))
    )
    const withCodec = join(dir, "codec.replay.json")
    const recorded = await record(withCodec, ledgerScripted([]), overdraw, LedgerSchema)
    expect(Exit.isSuccess(recorded) && recorded.value).toBe(`short ${opening} (class)`)
    expect(await replay(withCodec, overdraw, LedgerSchema)).toEqual(recorded)
    const plain = join(dir, "plain.replay.json")
    const recordedPlain = await record(plain, ledgerScripted([]), overdraw, { transfer: { args: LedgerSchema.transfer.args } })
    expect(Exit.isSuccess(recordedPlain) && recordedPlain.value).toBe(`short ${opening} (class)`)
    const failure = JSON.parse(readFileSync(plain, "utf8")).steps[0].exit
    expect(failure).toEqual({ _tag: "Failure", error: { _tag: "InsufficientFunds", holder: alice, short: { $bigint: String(opening) } } })
    const replayedPlain = await replay(plain, overdraw, { transfer: { args: LedgerSchema.transfer.args } })
    expect(Exit.isSuccess(replayedPlain) && replayedPlain.value).toBe(`short ${opening} (plain)`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("a changed request dies with UnrecordedServiceCall naming the nearest step and the paths that differ", async () => {
  const dir = scratch()
  try {
    const path = join(dir, "ledger.replay.json")
    await record(path, ledgerScripted([]), Effect.gen(function*() {
      const ledger = yield* Ledger
      yield* ledger.balanceOf(alice)
      yield* ledger.transfer(alice, bob, 5n)
    }), LedgerSchema)
    const steps = (JSON.parse(readFileSync(path, "utf8")) as Test.ServiceFixture).steps
    const exit = await replay(path, Effect.gen(function*() {
      return yield* (yield* Ledger).transfer(alice, alice, 6n)
    }), LedgerSchema)
    const error = Exit.isFailure(exit) ? Cause.squash(exit.cause) as Test.UnrecordedServiceCall : undefined
    expect(error?._tag).toBe("UnrecordedServiceCall")
    expect(error?.nearest).toEqual({ step: steps[1]!.step, differs: ["$[1]", "$[2]"] })
    expect(error?.message).toMatch(
      new RegExp(`^${Ledger.key}\\.transfer@[0-9a-f]{16}/1 was never recorded\\. Nearest: ${steps[1]!.step} differs at \\$\\[1\\], \\$\\[2\\]\\. Request: \\["${alice}","${alice}","6"\\]$`)
    )
    expect(error?.message.split("\n")).toHaveLength(1)
    // A second call of a recorded request has no step left to claim.
    const twice = await replay(path, Effect.gen(function*() {
      const ledger = yield* Ledger
      yield* ledger.balanceOf(alice)
      return yield* ledger.balanceOf(alice)
    }), LedgerSchema)
    expect((Cause.squash((twice as Exit.Failure<unknown, unknown>).cause) as Test.UnrecordedServiceCall).message)
      .toContain(`Nearest: ${steps[0]!.step} has this request and was already claimed.`)
    // A method nothing recorded has no nearest step, and replay never builds a live service to ask.
    const fresh = await Effect.runPromiseExit(Effect.provide(
      Effect.gen(function*() {
        return yield* (yield* Ledger).balanceOf(bob)
      }),
      Test.replayService(Ledger).pipe(Layer.provide(Test.serviceFixture({ format: "service/1", steps: [] })))
    ))
    expect((Cause.squash((fresh as Exit.Failure<unknown, unknown>).cause) as Test.UnrecordedServiceCall).message)
      .toContain(`Nearest: none, no ${Ledger.key}.balanceOf step was recorded.`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("after the live service is built, a member that is not a method passes through unrecorded", async () => {
  const dir = scratch()
  try {
    const path = join(dir, "ledger.replay.json")
    const exit = await record(path, ledgerScripted([]), Effect.gen(function*() {
      const ledger = yield* Ledger
      const balance = yield* ledger.balanceOf(alice)
      return { balance, chainId: ledger.chainId }
    }), LedgerSchema)
    expect(Exit.isSuccess(exit) && exit.value).toEqual({ balance: opening, chainId: 31337 })
    expect(JSON.parse(readFileSync(path, "utf8")).steps).toHaveLength(1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// A durable task, recorded at its Handler and replayed with its own schemas.
class Declined extends Schema.TaggedError<Declined>()("Declined", { reason: Schema.String }) {}
const Charge = Durable.task("ledger#Charge", {
  payload: { holder: Schema.String, amount: Schema.BigInt },
  success: Schema.String,
  error: Declined
})
const Checkout = Durable.workflow("ledger#Checkout", { payload: { amount: Schema.BigInt }, success: Schema.String, error: Declined })

type ChargeHandler = Durable.TaskHandler<{ readonly holder: string; readonly amount: bigint }, string, Declined>

const checkout = <E>(handler: Layer.Layer<ChargeHandler, E>) =>
  Checkout.toLayer(({ amount }) =>
    Effect.gen(function*() {
      const first = yield* Charge({ holder: alice, amount })
      const second = yield* Effect.catchTag(Charge({ holder: bob, amount: 0n }), "Declined", (error) => Effect.succeed(`declined: ${error.reason}`))
      return `${first}; ${second}`
    })
  ).pipe(Layer.provide(handler), Layer.provideMerge(Test.durable))

test("recordTask records a Durable.task at its Handler, and replayTask replays it inside a workflow", async () => {
  const dir = scratch()
  try {
    const path = join(dir, "checkout.replay.json")
    let runs = 0
    const live = Charge.toLayer(({ holder, amount }) =>
      Effect.suspend(() => {
        runs++
        return amount === 0n ? Effect.fail(new Declined({ reason: "zero" })) : Effect.succeed(`charged ${holder} ${amount}`)
      })
    )
    const run = Effect.scoped(Checkout.execute({ amount: big }))
    const recorded = await Effect.runPromiseExit(Effect.provide(
      run,
      checkout(Test.recordTask(Charge, { live }).pipe(Layer.provide(Test.serviceJournal(path)), Layer.provide(NodeFileSystem.layer)))
    ))
    expect(Exit.isSuccess(recorded) && recorded.value).toBe(`charged ${alice} ${big}; declined: zero`)
    expect(runs).toBe(2)
    const steps = (JSON.parse(readFileSync(path, "utf8")) as Test.ServiceFixture).steps
    expect(steps.map((step) => step.step.replace(/@[0-9a-f]{16}/, "@<digest>"))).toEqual(["task:ledger#Charge.run@<digest>/1", "task:ledger#Charge.run@<digest>/1"])
    expect(steps[0]!.request).toEqual([{ holder: alice, amount: String(big) }])
    expect(steps[1]!.exit).toEqual({ _tag: "Failure", error: { _tag: "Declined", reason: "zero" } })
    const replayed = await Effect.runPromiseExit(Effect.provide(
      run,
      checkout(Test.replayTask(Charge).pipe(Layer.provide(Test.serviceFixture(JSON.parse(readFileSync(path, "utf8"))))))
    ))
    expect(replayed).toEqual(recorded)
    expect(runs).toBe(2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
