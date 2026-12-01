import { describe, expect, it } from "bun:test"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import type * as Brand from "effect/Brand"
import { $brandAll, $brandNominal, $brandRefined, $is } from "../src/core.js"

type UserId = string & Brand.Brand<"test#UserId">
type Positive = number & Brand.Brand<"test#Positive">
type Small = number & Brand.Brand<"test#Small">
type SmallPositive = Positive & Small

describe("VIP-83 runtime brand helpers", () => {
  it("constructs nominal brands infallibly with zero wrapper overhead", () => {
    const UserId = $brandNominal<UserId, string>()
    const id = UserId("u_42")
    expect(id).toBe("u_42")
    expect(UserId._vibeNominalBrand).toBe(true)
  })

  it("constructs refined brands with Effect-safe errors, option/result, and $is narrowing", () => {
    const Positive = $brandRefined<Positive, number>((n) => n > 0 || "must be positive")
    expect(Effect.runSync(Positive(7))).toBe(7)
    const bad = Effect.runSyncExit(Positive(-1))
    expect(Exit.isFailure(bad)).toBe(true)

    expect(Option.isSome(Positive.option(3))).toBe(true)
    expect(Option.isNone(Positive.option(0))).toBe(true)
    expect(Result.isSuccess(Positive.result(3))).toBe(true)
    expect(Result.isFailure(Positive.result(0))).toBe(true)

    expect(Positive.is(5)).toBe(true)
    expect(Positive.is(-5)).toBe(false)
    expect($is(Positive, 5)).toBe(true)
    expect($is(Positive, -5)).toBe(false)
  })

  it("composes brands via $brandAll", () => {
    const Positive = $brandRefined<Positive, number>((n) => n > 0)
    const Small = $brandRefined<Small, number>((n) => n < 10)
    const SmallPositive = $brandAll<SmallPositive, number>(Positive, Small)

    expect(Effect.runSync(SmallPositive(5))).toBe(5)
    expect(Exit.isFailure(Effect.runSyncExit(SmallPositive(0)))).toBe(true)
    expect(Exit.isFailure(Effect.runSyncExit(SmallPositive(10)))).toBe(true)
    expect($is(SmallPositive, 5)).toBe(true)
    expect($is(SmallPositive, 99)).toBe(false)
  })
})
