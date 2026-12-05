import { describe, expect, test } from "bun:test"
import fc from "fast-check"
import { $matchCache } from "../src/match-cache.js"

describe("VIP-7 cached iterable patterns", () => {
  test("different arm prefixes share acquisition, saved next and pulled values", () => {
    fc.assert(fc.property(fc.array(fc.integer(), { maxLength: 30 }), fc.nat(30), (values, prefix) => {
      let acquisitions = 0, nextReads = 0, pulls = 0
      const subject = {
        [Symbol.iterator]() {
          acquisitions++
          let index = 0
          return { get next() { nextReads++; return () => { pulls++; return index < values.length ? { done: false, value: values[index++] } : { done: true } } } }
        }
      }
      const cache = $matchCache()
      expect(cache.iterable(subject)).toBe(true)
      for (let i = 0; i < Math.min(prefix, values.length); i++) {
        expect(cache.has(subject, i)).toBe(true)
        expect(cache.at(subject, i)).toBe(values[i])
      }
      expect(cache.iterable(subject)).toBe(true)
      expect(cache.rest(subject, 0)).toEqual(values)
      cache.finish()
      expect([acquisitions, nextReads, pulls]).toEqual([1, 1, values.length + 1])
    }), { numRuns: 150 })
  })
  test("native GetV uses a primitive subject as receiver", () => {
    const descriptor = Object.getOwnPropertyDescriptor(String.prototype, Symbol.iterator)!
    const seen: unknown[] = []
    try {
      Object.defineProperty(String.prototype, Symbol.iterator, { configurable: true, get() {
        "use strict"
        seen.push(this)
        return function(this: unknown) { seen.push(this); return Reflect.apply(descriptor.value, this, []) }
      } })
      const cache = $matchCache()
      expect(cache.iterable("ab")).toBe(true)
      expect(cache.rest("ab", 0)).toEqual(["a","b"])
      cache.finish()
      expect(seen).toEqual(["ab","ab"])
    } finally { Object.defineProperty(String.prototype, Symbol.iterator, descriptor) }
  })
  test("native throws and close failures retain identity and insertion order", () => {
    const trace: number[] = [], body = {}, one = {}, two = {}
    const subject = (id: number, failure: unknown) => ({
      [Symbol.iterator]() { return { next() { return { value: 1, done: false } }, return() { trace.push(id); throw failure } } }
    })
    const a = subject(1, one), b = subject(2, two), cache = $matchCache()
    cache.iterable(a); cache.iterable(b); cache.threw(body)
    try { cache.finish(); throw new Error("must throw") }
    catch (error) { expect(error).toBeInstanceOf(AggregateError); expect((error as AggregateError).errors).toEqual([body, one, two]) }
    expect(trace).toEqual([1,2])
    cache.finish()
  })
  test("iteration errors mark the record done without closing it", () => {
    for (const mode of ["next", "result", "done", "value"]) {
      let closes = 0
      const failure = {}
      const subject = { [Symbol.iterator]() { return {
        next() {
          if (mode === "next") throw failure
          if (mode === "result") return null
          return { get done() { if (mode === "done") throw failure; return false }, get value() { throw failure } }
        },
        return() { closes++; return {} }
      } } }
      const cache = $matchCache()
      cache.iterable(subject)
      expect(() => cache.has(subject, 0)).toThrow()
      cache.finish()
      expect(closes).toBe(0)
    }
  })
  test("bookkeeping never probes user properties with internal record names", () => {
    const subject = { [Symbol.iterator]() { return { next() { return { value: 2 } }, return() { return {} } } },
      get Value() { throw new Error("private") }, get IteratorsToClose() { throw new Error("private") } }
    const cache = $matchCache()
    expect(cache.iterable(subject)).toBe(true)
    expect(cache.has(subject, 0)).toBe(true)
    expect(cache.at(subject, 0)).toBe(2)
    cache.finish()
  })
})

describe("VIP-7 cached property observations (fast path + overflow equivalence)", () => {
  test("propertyHas and get are observationally equivalent to a Map oracle across subjects, overflow keys, symbols, undefined values, and start() resets", () => {
    const symA = Symbol("a")
    const symB = Symbol("b")
    const keys: readonly PropertyKey[] = ["_tag", "value", "extra", "fourth", "0", 0, "__proto__", "constructor", "toString", "", symA, symB]
    const opArb = fc.oneof(
      fc.record({ kind: fc.constant("has" as const), subject: fc.integer({ min: 0, max: 3 }), key: fc.constantFrom(...keys) }),
      fc.record({ kind: fc.constant("get" as const), subject: fc.integer({ min: 0, max: 3 }), key: fc.constantFrom(...keys) }),
      fc.record({ kind: fc.constant("start" as const) })
    )

    fc.assert(fc.property(fc.array(opArb, { minLength: 1, maxLength: 80 }), (ops) => {
      const makeTracked = () => {
        const hasCounts = new Map<PropertyKey, number>()
        const getCounts = new Map<PropertyKey, number>()
        const backing: Record<PropertyKey, unknown> = Object.create(null)
        backing["_tag"] = "Success"
        backing["value"] = undefined
        backing["extra"] = 0
        backing["0"] = "zero"
        backing[symA] = false
        const proxy = new Proxy(backing, {
          has(target, prop) {
            const count = (hasCounts.get(prop) ?? 0) + 1
            hasCounts.set(prop, count)
            return count % 2 === 1 ? prop in target : !(prop in target)
          },
          get(target, prop) {
            const count = (getCounts.get(prop) ?? 0) + 1
            getCounts.set(prop, count)
            return prop === "value" ? undefined : `${String(prop)}#${count}`
          }
        })
        return { proxy, hasCounts, getCounts }
      }

      const actualSubjects = Array.from({ length: 4 }, makeTracked)
      const oracleSubjects = Array.from({ length: 4 }, makeTracked)
      const cache = $matchCache()
      const oracleHas = new Map<object, Map<PropertyKey, boolean>>()
      const oracleGet = new Map<object, Map<PropertyKey, unknown>>()

      for (const op of ops) {
        if (op.kind === "start") {
          expect(cache.start()).toBe(true)
          oracleHas.clear()
          oracleGet.clear()
          continue
        }
        const norm: PropertyKey = typeof op.key === "symbol" ? op.key : String(op.key)
        const actualObj = actualSubjects[op.subject].proxy
        const oracleObj = oracleSubjects[op.subject].proxy
        if (op.kind === "has") {
          let map = oracleHas.get(oracleObj)
          if (!map) { map = new Map(); oracleHas.set(oracleObj, map) }
          const expected = map.has(norm) ? map.get(norm)! : (() => { const v = op.key in oracleObj; map.set(norm, v); return v })()
          expect(cache.propertyHas(actualObj, op.key)).toBe(expected)
        } else {
          let map = oracleGet.get(oracleObj)
          if (!map) { map = new Map(); oracleGet.set(oracleObj, map) }
          const expected = map.has(norm) ? map.get(norm) : (() => { const v = (oracleObj as Record<PropertyKey, unknown>)[op.key]; map.set(norm, v); return v })()
          expect(cache.get(actualObj, op.key)).toBe(expected)
        }
      }
      cache.finish()

      for (let i = 0; i < 4; i++) {
        expect(Object.fromEntries(actualSubjects[i].hasCounts)).toEqual(Object.fromEntries(oracleSubjects[i].hasCounts))
        expect(Object.fromEntries(actualSubjects[i].getCounts)).toEqual(Object.fromEntries(oracleSubjects[i].getCounts))
      }
    }), { numRuns: 200 })
  })

  test("Map.prototype tampering never breaks fast path or overflow path", () => {
    const origGet = Map.prototype.get
    const origSet = Map.prototype.set
    const origHas = Map.prototype.has
    const origClear = Map.prototype.clear
    try {
      const bomb = () => { throw new Error("Map.prototype tampered") }
      Map.prototype.get = bomb
      Map.prototype.set = bomb
      Map.prototype.has = bomb
      Map.prototype.clear = bomb

      let reads = 0
      const obj1 = { get _tag() { reads++; return "A" }, get a() { reads++; return 1 }, get b() { reads++; return 2 }, get c() { reads++; return 3 } }
      const obj2 = { get _tag() { reads++; return "B" } }
      const cache = $matchCache()
      expect(cache.propertyHas(obj1, "_tag")).toBe(true)
      expect(cache.propertyHas(obj1, "_tag")).toBe(true)
      expect(cache.get(obj1, "_tag")).toBe("A")
      expect(cache.get(obj1, "_tag")).toBe("A")
      expect(cache.get(obj1, "a")).toBe(1)
      expect(cache.get(obj1, "b")).toBe(2)
      expect(cache.get(obj1, "c")).toBe(3)
      expect(cache.get(obj1, "c")).toBe(3)
      expect(cache.get(obj2, "_tag")).toBe("B")
      expect(cache.get(obj2, "_tag")).toBe("B")
      expect(reads).toBe(5)
      cache.start()
      expect(cache.get(obj1, "_tag")).toBe("A")
      expect(reads).toBe(6)
      cache.finish()
    } finally {
      Map.prototype.get = origGet
      Map.prototype.set = origSet
      Map.prototype.has = origHas
      Map.prototype.clear = origClear
    }
  })

  test("re-entrant getter calling back into the same cache preserves first-class isolation", () => {
    const cache = $matchCache()
    let bCalls = 0
    const subject: Record<string, unknown> = {
      get a() {
        cache.propertyHas(subject, "b")
        return cache.get(subject, "b")
      },
      get b() {
        bCalls++
        return 42
      }
    }
    expect(cache.get(subject, "a")).toBe(42)
    expect(cache.get(subject, "a")).toBe(42)
    expect(cache.get(subject, "b")).toBe(42)
    expect(bCalls).toBe(1)
    cache.finish()
  })
})
