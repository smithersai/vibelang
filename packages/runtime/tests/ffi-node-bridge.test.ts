// VIP-81: the node:ffi bridge's bookkeeping, over a stand-in for the
// `node:ffi` module, so it runs on a host whose Node has no --experimental-ffi.
import { describe, expect, test } from "bun:test"
import { createNodeBridge, type NodeFfiModule } from "../dist/ffi/backend-node.js"

interface FakeLibrary {
  readonly path: string
  closed: boolean
  readonly callbacks: Array<bigint>
}

const fakeFfi = () => {
  const libraries: Array<FakeLibrary> = []
  const calls: Array<ReadonlyArray<unknown>> = []
  let nextPointer = 0x1000n
  const unused = (): never => {
    throw new Error("not used by this test")
  }
  const ffi: NodeFfiModule = {
    dlopen: (path, symbols) => {
      const library: FakeLibrary = { path, closed: false, callbacks: [] }
      libraries.push(library)
      return {
        lib: {
          close: () => {
            library.closed = true
          },
          registerCallback: () => {
            if (library.closed) throw new Error(`library ${path} is closed`)
            nextPointer += 16n
            library.callbacks.push(nextPointer)
            return nextPointer
          },
          unregisterCallback: (pointer) => {
            library.callbacks.splice(library.callbacks.indexOf(pointer), 1)
          }
        },
        functions: Object.fromEntries(Object.keys(symbols).map((name) => [name, (...args: Array<unknown>) => (calls.push(args), 0)]))
      }
    },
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
  return { ffi, libraries, calls }
}

const signature = { args: ["i32"], returns: "i32" } as const

describe("VIP-81 node:ffi bridge library bookkeeping", () => {
  test("closing one library leaves callbacks to another that is still open", () => {
    const { ffi, libraries } = fakeFfi()
    const bridge = createNodeBridge(ffi)
    const a = bridge.dlopen("liba.so", { f: signature })
    const b = bridge.dlopen("libb.so", { f: signature })
    b.close()
    const callback = bridge.callback(signature, () => 0)
    expect(libraries.map((library) => library.callbacks.length)).toEqual([1, 0])
    callback.close()
    expect(libraries[0]!.callbacks).toEqual([])
    a.close()
  })

  test("a callback goes to the newest open library, and to none once all are closed", () => {
    const { ffi, libraries } = fakeFfi()
    const bridge = createNodeBridge(ffi)
    const a = bridge.dlopen("liba.so", { f: signature })
    const b = bridge.dlopen("libb.so", { f: signature })
    bridge.callback(signature, () => 0)
    expect(libraries.map((library) => library.callbacks.length)).toEqual([0, 1])
    a.close()
    bridge.callback(signature, () => 0)
    expect(libraries.map((library) => library.callbacks.length)).toEqual([0, 2])
    b.close()
    b.close()
    expect(() => bridge.callback(signature, () => 0)).toThrow("open one with FFI.dlopen first")
  })

  test("a library that owns a live callback stays open in node:ffi until the callback closes", () => {
    const { ffi, libraries } = fakeFfi()
    const bridge = createNodeBridge(ffi)
    const a = bridge.dlopen("liba.so", { f: signature })
    const b = bridge.dlopen("libb.so", { f: signature })
    // The callback lives in b; its pointer may now be held by a function of a.
    const callback = bridge.callback(signature, () => 0)
    b.close()
    expect(libraries.map((library) => library.closed)).toEqual([false, false])
    // b takes no new callbacks once closed.
    const next = bridge.callback(signature, () => 0)
    expect(libraries.map((library) => library.callbacks.length)).toEqual([1, 1])
    callback.close()
    callback.close()
    expect(libraries.map((library) => library.closed)).toEqual([false, true])
    next.close()
    a.close()
    expect(libraries.map((library) => library.closed)).toEqual([true, true])
  })

  test("a slice argument is a pointer and its element count, and a view that is not whole elements is refused", () => {
    const { ffi, calls } = fakeFfi()
    const bridge = createNodeBridge(ffi)
    const opened = bridge.dlopen("liba.so", { sum: { args: ["slice<u32>"], returns: "i32" }, xor: { args: ["mut slice<u8>", "u8"], returns: "i32" } })
    const words = new Uint32Array([1, 2, 3])
    opened.symbols["sum"]!(words)
    opened.symbols["xor"]!(new Uint8Array(5), 1)
    expect(calls).toEqual([[words, 3n], [new Uint8Array(5), 5n, 1]])
    expect(() => opened.symbols["sum"]!(new Uint8Array(words.buffer, 0, 7))).toThrow("not a whole number of 4-byte elements")
    expect(calls.length).toBe(2)
    opened.close()
  })
})
