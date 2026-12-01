// VIP-81: a `pure fn` of a `foreign` block has no requirement channel, so a
// call reads Capability.Ffi from the fiber it runs on. The property generates
// sequences of calls on a few bindings, each call under its own policy, and
// holds every call that carries a policy to that policy: an earlier
// authorized call on the same binding authorizes no caller a policy refuses.
// A call with no policy in scope is refused until the binding has loaded
// under a capability (VIP-81: the capability is required at load time), and
// is a plain native call after that. Symbol resolution stays cached: a
// binding opens its library at most once.
import { afterAll, beforeAll, expect, test } from "bun:test"
import fc from "fast-check"
import * as Effect from "effect/Effect"
import type { VibeFfiBridge } from "../src/ffi/backend.js"
import { $foreign, Capability, FfiLoadError } from "../src/ffi/index.js"

const LIBRARIES = ["/opt/vibe-property/libalpha.so", "/opt/vibe-property/libbeta.so"] as const
const SYMBOLS = ["add_i32", "sub_i32"] as const

/** The policy one call runs under. `none` is a fiber with no Capability.Ffi, `outside` no fiber at all. */
type Policy = "allowAll" | "denyAll" | "allowAlpha" | "allowBeta" | "allowOther" | "none" | "outside"

interface Call {
  readonly binding: number
  readonly policy: Policy
  readonly a: number
  readonly b: number
}

type Result = { readonly kind: "value"; readonly value: unknown } | { readonly kind: "error"; readonly error: unknown }

const layers = {
  allowAll: Capability.allowAll,
  denyAll: Capability.denyAll,
  allowAlpha: Capability.allowPaths(["*libalpha*"]),
  allowBeta: Capability.allowPaths(["*libbeta*"]),
  allowOther: Capability.allowPaths(["*libgamma*"]),
}

const authorizes = (policy: Policy, library: string): boolean =>
  policy === "allowAll" ||
  (policy === "allowAlpha" && library.includes("libalpha")) ||
  (policy === "allowBeta" && library.includes("libbeta"))

const attempt = (thunk: () => unknown): Result => {
  try {
    return { kind: "value", value: thunk() }
  } catch (error) {
    return { kind: "error", error }
  }
}

const callUnder = (policy: Policy, thunk: () => unknown): Result => {
  if (policy === "outside") return attempt(thunk)
  const program = Effect.sync(() => attempt(thunk))
  return Effect.runSync(policy === "none" ? program : program.pipe(Effect.provide(layers[policy])))
}

const errorFields = (error: unknown): unknown =>
  error instanceof FfiLoadError
    ? { tag: error._tag, path: error.path, reason: error.reason, code: error.code, message: error.message }
    : { unexpected: error }

// The bridge stands in for the C side: it counts every library open and
// records every call that reaches a native function.
const opens: string[] = []
const reached: Array<{ readonly key: string; readonly args: ReadonlyArray<unknown> }> = []
const unused = (): never => {
  throw new Error("the property calls no other bridge operation")
}
const bridge: VibeFfiBridge = {
  name: "property",
  dlopen: (path, symbols) => {
    const names = Object.keys(symbols)
    for (const name of names) opens.push(`${path}#${name}`)
    return {
      symbols: Object.fromEntries(names.map((name) => [name, (...args: ReadonlyArray<unknown>) => {
        reached.push({ key: `${path}#${name}`, args })
        return name === "add_i32" ? Number(args[0]) + Number(args[1]) : Number(args[0]) - Number(args[1])
      }])),
      close: () => {},
    }
  },
  callback: unused,
  ptr: unused,
  toArrayBuffer: unused,
  cstring: unused,
  read: { i8: unused, u8: unused, i16: unused, u16: unused, i32: unused, u32: unused, i64: unused, u64: unused, f32: unused, f64: unused, ptr: unused },
}

const host = globalThis as { __VIBE_FFI_BRIDGE__?: VibeFfiBridge }
let saved: VibeFfiBridge | undefined

beforeAll(() => {
  saved = host.__VIBE_FFI_BRIDGE__
  host.__VIBE_FFI_BRIDGE__ = bridge
})

afterAll(() => {
  if (saved === undefined) delete host.__VIBE_FFI_BRIDGE__
  else host.__VIBE_FFI_BRIDGE__ = saved
})

const bindingSpecs = LIBRARIES.flatMap((library) => SYMBOLS.map((symbol) => ({ library, symbol, key: `${library}#${symbol}` })))

const bind = (spec: { readonly library: string; readonly symbol: string }) =>
  $foreign<(a: number, b: number) => number>(spec.library, spec.symbol, ["i32", "i32"], "i32", "pure")

const call: fc.Arbitrary<Call> = fc.record({
  binding: fc.nat({ max: bindingSpecs.length - 1 }),
  policy: fc.constantFrom<Policy>("allowAll", "denyAll", "allowAlpha", "allowBeta", "allowOther", "none", "outside"),
  a: fc.integer({ min: -1000, max: 1000 }),
  b: fc.integer({ min: -1000, max: 1000 }),
})

test("a pure foreign call reaches native code only where its caller's Capability.Ffi allows it", () => {
  fc.assert(
    fc.property(fc.array(call, { minLength: 1, maxLength: 12 }), (calls) => {
      opens.length = 0
      reached.length = 0
      const bindings = bindingSpecs.map(bind)
      // What a binding's first call gives when it is refused.
      const firstDenial = bindingSpecs.map((spec) => {
        const refused = callUnder("denyAll", () => bind(spec)(0, 0))
        return refused.kind === "error" ? errorFields(refused.error) : refused
      })
      expect(opens).toEqual([])
      const authorized = new Set<string>()
      for (const [index, step] of calls.entries()) {
        const spec = bindingSpecs[step.binding]!
        const before = reached.length
        const result = callUnder(step.policy, () => bindings[step.binding]!(step.a, step.b))
        const seen = { index, step, result: result.kind === "value" ? result : errorFields(result.error), reached: reached.slice(before) }
        const unscoped = step.policy === "none" || step.policy === "outside"
        if (unscoped ? authorized.has(spec.key) : authorizes(step.policy, spec.library)) {
          authorized.add(spec.key)
          const value = spec.symbol === "add_i32" ? step.a + step.b : step.a - step.b
          expect(seen).toEqual({ index, step, result: { kind: "value", value }, reached: [{ key: spec.key, args: [step.a, step.b] }] })
        } else {
          expect(seen).toEqual({ index, step, result: firstDenial[step.binding], reached: [] })
        }
      }
      // One open per binding that an authorized call used, and none for a refused call.
      expect([...opens].sort()).toEqual([...authorized].sort())
    }),
    { seed: 0x5801, numRuns: 300 },
  )
})
