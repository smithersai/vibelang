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
        functions: Object.fromEntries(Object.keys(symbols).map((name) => [name, () => 0]))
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
  return { ffi, libraries }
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
})
