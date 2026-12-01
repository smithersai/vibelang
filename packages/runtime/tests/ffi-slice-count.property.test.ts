import { expect, test } from "bun:test"
import fc from "fast-check"
import { createBunBridge } from "../dist/ffi/backend.js"

// VIP-81: a `slice<T>` argument crosses the boundary as (pointer, element
// count). The count is in elements of the DECLARED type T, never in bytes and
// never in elements of whatever view the caller happened to pass, so a native
// callee that honours it stays inside the view.

const WIDTHS = {
  bool: 1,
  i8: 1,
  u8: 1,
  i16: 2,
  u16: 2,
  i32: 4,
  u32: 4,
  f32: 4,
  i64: 8,
  u64: 8,
  f64: 8,
  usize: 8,
  isize: 8
} as const

type Elem = keyof typeof WIDTHS

interface Recorded {
  readonly ptr: unknown
  readonly count: unknown
}

/** A fake `bun:ffi` whose `ptr` is the view's byte offset and whose symbol records its arguments. */
const recordingBridge = (spec: string) => {
  const calls: Array<Recorded> = []
  const read = () => 0
  const bridge = createBunBridge({
    suffix: "so",
    dlopen: () => ({
      symbols: {
        take: (...args: Array<unknown>) => {
          calls.push({ ptr: args[0], count: args[1] })
          return 0
        }
      },
      close: () => {}
    }),
    JSCallback: class {
      readonly ptr = 1
      close() {}
    },
    ptr: (buf: ArrayBufferView) => 0x1000 + buf.byteOffset,
    toArrayBuffer: () => new ArrayBuffer(0),
    CString: class {
      toString() {
        return ""
      }
    },
    read: { i8: read, u8: read, i16: read, u16: read, i32: read, u32: read, i64: () => 0n, u64: () => 0n, f32: read, f64: read, ptr: read }
  })
  const lib = bridge.dlopen("fake", { take: { args: [spec], returns: "u64" } } as never)
  return { calls, take: lib.symbols.take! }
}

test("a 16-byte DataView passed as mut slice<u32> advertises 4 elements", () => {
  const { calls, take } = recordingBridge("mut slice<u32>")
  const backing = new ArrayBuffer(32)
  take(new DataView(backing, 8, 16))
  expect(calls).toEqual([{ ptr: 0x1000 + 8, count: 4n }])
})

test("a Uint8Array passed as slice<u32> is counted in u32 elements", () => {
  const { calls, take } = recordingBridge("slice<u32>")
  take(new Uint8Array(16))
  expect(calls).toEqual([{ ptr: 0x1000, count: 4n }])
})

test("a view whose size or offset does not fit the element type is rejected", () => {
  const { calls, take } = recordingBridge("mut slice<u32>")
  expect(() => take(new DataView(new ArrayBuffer(18), 0, 18))).toThrow(TypeError)
  expect(() => take(new DataView(new ArrayBuffer(18), 2, 16))).toThrow(TypeError)
  expect(calls).toEqual([])
})

test("a slice of an element type the runtime cannot size is rejected", () => {
  const { calls, take } = recordingBridge("slice<Opaque>")
  expect(() => take(new Uint8Array(16))).toThrow(TypeError)
  expect(calls).toEqual([])
})

test("an empty view passes a null pointer and a zero count", () => {
  const { calls, take } = recordingBridge("slice<u64>")
  take(new Uint8Array(0))
  expect(calls).toEqual([{ ptr: 0, count: 0n }])
})

const elems = Object.keys(WIDTHS) as Array<Elem>
const viewKinds = ["DataView", "Uint8Array", "Uint16Array", "Uint32Array", "Float64Array", "BigUint64Array"] as const
const viewWidth = { DataView: 1, Uint8Array: 1, Uint16Array: 2, Uint32Array: 4, Float64Array: 8, BigUint64Array: 8 } as const

const makeView = (kind: (typeof viewKinds)[number], offset: number, units: number): ArrayBufferView => {
  const w = viewWidth[kind]
  const start = offset * w
  const buffer = new ArrayBuffer(start + units * w + 8)
  switch (kind) {
    case "DataView":
      return new DataView(buffer, start, units)
    case "Uint8Array":
      return new Uint8Array(buffer, start, units)
    case "Uint16Array":
      return new Uint16Array(buffer, start, units)
    case "Uint32Array":
      return new Uint32Array(buffer, start, units)
    case "Float64Array":
      return new Float64Array(buffer, start, units)
    case "BigUint64Array":
      return new BigUint64Array(buffer, start, units)
  }
}

test("property: the advertised slice never exceeds the view, and unfit views are rejected", () => {
  fc.assert(
    fc.property(
      fc.constantFrom(...elems),
      fc.boolean(),
      fc.constantFrom(...viewKinds),
      fc.integer({ min: 0, max: 17 }),
      fc.integer({ min: 0, max: 67 }),
      (elem, mutable, kind, offset, units) => {
        const width = WIDTHS[elem]
        const { calls, take } = recordingBridge(`${mutable ? "mut " : ""}slice<${elem}>`)
        const view = makeView(kind, offset, units)
        const fits = view.byteLength % width === 0 && view.byteOffset % width === 0
        if (!fits) {
          expect(() => take(view)).toThrow(TypeError)
          expect(calls.length).toBe(0)
          return
        }
        take(view)
        expect(calls.length).toBe(1)
        const count = calls[0]!.count as bigint
        expect(typeof count).toBe("bigint")
        // Independent oracle: elements of the declared type that fit in the view.
        expect(count).toBe(BigInt(Math.floor(view.byteLength / width)))
        expect(Number(count) * width).toBeLessThanOrEqual(view.byteLength)
        expect(calls[0]!.ptr).toBe(view.byteLength === 0 ? 0 : 0x1000 + view.byteOffset)
      }
    ),
    { numRuns: 500, seed: 20261201 }
  )
})
