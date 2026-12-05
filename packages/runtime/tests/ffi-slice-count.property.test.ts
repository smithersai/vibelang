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

test("a 16-byte DataView passed as mut slice<u32> is refused; a Uint32Array over the same bytes advertises 4 elements", () => {
  const { calls, take } = recordingBridge("mut slice<u32>")
  const backing = new ArrayBuffer(32)
  expect(() => take(new DataView(backing, 8, 16))).toThrow(TypeError)
  take(new Uint32Array(backing, 8, 4))
  expect(calls).toEqual([{ ptr: 0x1000 + 8, count: 4n }])
})

test("a Uint8Array passed as slice<u32> is refused, not reinterpreted as u32 elements", () => {
  const { calls, take } = recordingBridge("slice<u32>")
  expect(() => take(new Uint8Array(16))).toThrow("u32 is 4 bytes wide")
  expect(calls).toEqual([])
  take(new Uint32Array(4))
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
  take(new BigUint64Array(0))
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
        // VIP-81 slice width rule: the view's elements must be T's width.
        const fits = viewWidth[kind] === width && view.byteLength % width === 0 && view.byteOffset % width === 0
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

// `usize` and `isize` are as wide as the target's pointer. The compiler types
// their slices for 8-byte pointers (BigUint64Array, BigInt64Array); under a
// 4-byte pointer native code would read each 8-byte element as two, so both
// bridges size them by the target and refuse a view of wider elements.

import { createNodeBridge, type NodeFfiModule } from "../dist/ffi/backend-node.js"

const pointerElems = ["usize", "isize"] as const
const allElems = [...elems, "u8", "u32", "u64"] as Array<Elem>
const wideKinds = [...viewKinds, "BigInt64Array", "Int32Array"] as const
type WideKind = (typeof wideKinds)[number]
const wideWidth: Record<WideKind, number> = { ...viewWidth, BigInt64Array: 8, Int32Array: 4 }

const makeWideView = (kind: WideKind, offset: number, units: number): ArrayBufferView => {
  if (kind !== "BigInt64Array" && kind !== "Int32Array") return makeView(kind, offset, units)
  const w = wideWidth[kind]
  const buffer = new ArrayBuffer(offset * w + units * w + 8)
  return kind === "BigInt64Array" ? new BigInt64Array(buffer, offset * w, units) : new Int32Array(buffer, offset * w, units)
}

/** The Bun bridge over a recording module, for a target of the given pointer size. */
const recordingBun = (spec: string, pointerSize: 4 | 8) => {
  const calls: Array<Recorded> = []
  const read = () => 0
  const bridge = createBunBridge(
    {
      suffix: "so",
      dlopen: () => ({
        symbols: { take: (...args: Array<unknown>) => (calls.push({ ptr: args[0], count: args[1] }), 0) },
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
    },
    pointerSize
  )
  const lib = bridge.dlopen("fake", { take: { args: [spec], returns: "u64" } } as never)
  return { calls, take: lib.symbols.take! }
}

/** The Node bridge over a recording `node:ffi`, for a target of the given pointer size. */
const recordingNode = (spec: string, pointerSize: 4 | 8) => {
  const calls: Array<Recorded> = []
  const unused = (): never => {
    throw new Error("not used by this test")
  }
  const ffi: NodeFfiModule = {
    dlopen: () => ({
      lib: { close: () => {}, registerCallback: unused, unregisterCallback: unused },
      functions: { take: (...args: Array<unknown>) => (calls.push({ ptr: args[0], count: args[1] }), 0n) }
    }),
    getRawPointer: unused,
    toArrayBuffer: unused,
    toString: unused,
    getInt8: unused,
    getUint8: unused,
    getInt16: unused,
    getUint16: unused,
    getInt32: unused,
    getUint32: unused,
    getInt64: unused,
    getUint64: unused,
    getFloat32: unused,
    getFloat64: unused
  }
  const lib = createNodeBridge(ffi, pointerSize).dlopen("fake", { take: { args: [spec], returns: "u64" } } as never)
  return { calls, take: lib.symbols["take"]! }
}

test("a BigUint64Array passed as slice<usize> under 4-byte pointers never reaches native code", () => {
  for (const recording of [recordingBun, recordingNode]) {
    const { calls, take } = recording("slice<usize>", 4)
    // C would read [1n, 2n] as the four size_t values 1, 0, 2, 0.
    expect(() => take(new BigUint64Array([1n, 2n]))).toThrow("usize is 4 bytes wide on this target")
    expect(calls).toEqual([])
    take(new Uint32Array([1, 2]))
    expect(calls.map((c) => c.count)).toEqual([2n])
    const eight = recording("slice<usize>", 8)
    eight.take(new BigUint64Array([1n, 2n]))
    expect(eight.calls.map((c) => c.count)).toEqual([2n])
  }
})

test("property: on both bridges and both pointer sizes, the count is the view's elements of the declared type", () => {
  fc.assert(
    fc.property(
      fc.constantFrom("bun", "node"),
      fc.constantFrom<4 | 8>(4, 8),
      fc.constantFrom(...allElems, ...pointerElems),
      fc.boolean(),
      fc.constantFrom(...wideKinds),
      fc.integer({ min: 0, max: 9 }),
      fc.integer({ min: 0, max: 40 }),
      (bridge, pointerSize, elem, mutable, kind, offset, units) => {
        const pointerSized = elem === "usize" || elem === "isize"
        // Independent oracle: the C width of the element on this target.
        const width = pointerSized ? pointerSize : WIDTHS[elem]
        const spec = `${mutable ? "mut " : ""}slice<${elem}>`
        const { calls, take } = bridge === "bun" ? recordingBun(spec, pointerSize) : recordingNode(spec, pointerSize)
        const view = makeWideView(kind, offset, units)
        // Any view whose elements are not T's width on this target is refused.
        const splitsElements = wideWidth[kind] !== width
        const fits = view.byteLength % width === 0 && view.byteOffset % width === 0
        if (splitsElements || !fits) {
          expect(() => take(view)).toThrow(TypeError)
          expect(calls.length).toBe(0)
          return
        }
        take(view)
        expect(calls.length).toBe(1)
        expect(calls[0]!.count).toBe(BigInt(view.byteLength / width))
        // A view typed as the element's own array advertises exactly its length.
        if (wideWidth[kind] === width && kind !== "DataView") {
          expect(calls[0]!.count).toBe(BigInt((view as Uint8Array).length))
        }
      }
    ),
    { numRuns: 1000, seed: 20261201 }
  )
})
