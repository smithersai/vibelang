/**
 * VIP-81: the Node.js dispatch backend, over Node's own `node:ffi` builtin.
 * It adds no dependency and needs no native build. `node:ffi` is experimental:
 * Node exposes it only when started with `--experimental-ffi`, and a Node
 * without it has no backend.
 */
import type { FfiReadOps, RawCallbackHandle, RawLibraryHandle, VibeFfiBridge } from "./backend.js"
import { hostPointerSize, sliceElementCount } from "./slice.js"
import type { CallbackHandle, FfiArgType, FfiReturnType, FfiSymbolDef, FfiSymbolMap, Pointer } from "./types.js"

type NodePointer = bigint
interface NodeSignature {
  readonly arguments: ReadonlyArray<string>
  readonly return: string
}
interface NodeLibrary {
  readonly close: () => void
  readonly registerCallback: (signature: NodeSignature, fn: (...args: Array<unknown>) => unknown) => NodePointer
  readonly unregisterCallback: (callback: NodePointer) => void
}
/** The part of `node:ffi` this backend calls. */
export interface NodeFfiModule {
  readonly dlopen: (path: string, symbols: Record<string, NodeSignature>) => {
    readonly lib: NodeLibrary
    readonly functions: Record<string, (...args: Array<unknown>) => unknown>
  }
  readonly getRawPointer: (view: ArrayBufferView) => NodePointer
  readonly toArrayBuffer: (pointer: NodePointer, byteLength: number) => ArrayBuffer
  readonly toString: (pointer: NodePointer) => string
  readonly getInt8: (pointer: NodePointer, offset?: number) => number
  readonly getUint8: (pointer: NodePointer, offset?: number) => number
  readonly getInt16: (pointer: NodePointer, offset?: number) => number
  readonly getUint16: (pointer: NodePointer, offset?: number) => number
  readonly getInt32: (pointer: NodePointer, offset?: number) => number
  readonly getUint32: (pointer: NodePointer, offset?: number) => number
  readonly getInt64: (pointer: NodePointer, offset?: number) => bigint
  readonly getUint64: (pointer: NodePointer, offset?: number) => bigint
  readonly getFloat32: (pointer: NodePointer, offset?: number) => number
  readonly getFloat64: (pointer: NodePointer, offset?: number) => number
}

const SCALARS: Readonly<Record<string, string>> = {
  void: "void",
  bool: "bool",
  i8: "int8",
  u8: "uint8",
  i16: "int16",
  u16: "uint16",
  i32: "int32",
  u32: "uint32",
  i64: "int64",
  u64: "uint64",
  isize: "int64",
  usize: "uint64",
  f32: "float32",
  f64: "float64"
}
const WIDE = new Set(["i64", "u64", "isize", "usize"])

const isSlice = (t: string): boolean => t.startsWith("slice<") || t.startsWith("mut slice<")
const isPointer = (t: string): boolean =>
  t === "ptr" || t === "mut ptr" || t.startsWith("ptr<") || t.startsWith("mut ptr<") || t === "cstring"
const isView = (value: unknown): value is ArrayBufferView =>
  typeof value === "object" && value !== null && ArrayBuffer.isView(value)

const nodeTypes = (t: FfiArgType | FfiReturnType): ReadonlyArray<string> => {
  if (isSlice(t)) return ["pointer", "uint64"]
  if (isPointer(t)) return ["pointer"]
  if (t === "function") return ["function"]
  const scalar = SCALARS[t]
  if (scalar === undefined) throw new TypeError(`Unsupported Vibe ABI v1 type for node:ffi: ${t}`)
  return [scalar]
}

const signature = (def: FfiSymbolDef): NodeSignature => ({
  arguments: def.args.flatMap(nodeTypes),
  return: nodeTypes(def.returns)[0]!
})

const utf8 = new TextEncoder()
const cString = (text: string): Uint8Array => {
  const encoded = utf8.encode(text)
  const out = new Uint8Array(encoded.length + 1)
  out.set(encoded)
  return out
}

// A pointer argument: a view passes its own memory, an address a bigint.
const pointerArgument = (value: unknown): unknown => {
  if (value === null || value === undefined) return null
  if (isView(value)) return value.byteLength === 0 ? null : value
  if (typeof value === "string") return cString(value)
  if (typeof value === "object" && "ptr" in value) return BigInt((value as CallbackHandle).ptr)
  return typeof value === "bigint" ? value : BigInt(value as number)
}

const marshal = (name: string, def: FfiSymbolDef, callArgs: ReadonlyArray<unknown>, pointerSize: 4 | 8): Array<unknown> => {
  const out: Array<unknown> = []
  def.args.forEach((spec, index) => {
    const value = callArgs[index]
    if (isSlice(spec)) {
      if (!isView(value)) throw new TypeError(`Expected TypedArray/DataView for ${spec} parameter ${index} of ${name}`)
      const length = sliceElementCount(spec, value, `parameter ${index} of ${name}`, pointerSize)
      out.push(pointerArgument(value), BigInt(length))
    } else if (isPointer(spec) || spec === "function") {
      out.push(pointerArgument(value))
    } else if (WIDE.has(spec)) {
      out.push(typeof value === "bigint" ? value : BigInt(value as number))
    } else if (spec === "bool") {
      // node:ffi takes a C bool as 0 or 1.
      out.push(value === true || value === 1 ? 1 : 0)
    } else {
      out.push(value)
    }
  })
  return out
}

const unmarshal = (ffi: NodeFfiModule, returns: FfiReturnType, result: unknown): unknown => {
  if (returns === "cstring") return result === 0n || result === null || result === undefined ? "" : ffi.toString(result as NodePointer)
  if (isPointer(returns)) return Number(result ?? 0)
  if (WIDE.has(returns)) return typeof result === "bigint" ? result : BigInt((result as number | undefined) ?? 0)
  // node:ffi answers a C bool as 0 or 1.
  if (returns === "bool") return result === true || result === 1
  return result
}

/**
 * The `VibeFfiBridge` over `node:ffi`. Addresses cross the bridge as numbers,
 * as under Bun. `pointerSize` is the target's pointer width, which sizes
 * `usize`, `isize` and pointer slice elements.
 */
export const createNodeBridge = (ffi: NodeFfiModule, pointerSize: 4 | 8 = hostPointerSize()): VibeFfiBridge => {
  const address = (pointer: Pointer): NodePointer => BigInt(pointer)
  const read: FfiReadOps = {
    i8: (p, off = 0) => ffi.getInt8(address(p), off),
    u8: (p, off = 0) => ffi.getUint8(address(p), off),
    i16: (p, off = 0) => ffi.getInt16(address(p), off),
    u16: (p, off = 0) => ffi.getUint16(address(p), off),
    i32: (p, off = 0) => ffi.getInt32(address(p), off),
    u32: (p, off = 0) => ffi.getUint32(address(p), off),
    i64: (p, off = 0) => BigInt(ffi.getInt64(address(p), off)),
    u64: (p, off = 0) => BigInt(ffi.getUint64(address(p), off)),
    f32: (p, off = 0) => ffi.getFloat32(address(p), off),
    f64: (p, off = 0) => ffi.getFloat64(address(p), off),
    ptr: (p, off = 0) => Number(ffi.getUint64(address(p), off))
  }
  // A callback belongs to a library in node:ffi. Callbacks made before any
  // library is open have nowhere to live, so the bridge keeps every open
  // library, oldest first, and a callback lives in the newest one still open.
  // Its pointer may have been handed to another library's function, so the
  // owner outlives its own close: node:ffi closes it when its last callback
  // is closed.
  interface Owner {
    readonly lib: NodeLibrary
    callbacks: number
    closed: boolean
  }
  const live: Array<Owner> = []
  const release = (owner: Owner): void => {
    if (owner.closed && owner.callbacks === 0) owner.lib.close()
  }
  return {
    name: "node:ffi",
    dlopen: (path: string, symbols: FfiSymbolMap): RawLibraryHandle => {
      const defs = Object.entries(symbols)
      const opened = ffi.dlopen(path, Object.fromEntries(defs.map(([name, def]) => [name, signature(def)])))
      const wrapped: Record<string, (...args: ReadonlyArray<unknown>) => unknown> = {}
      for (const [name, def] of defs) {
        const native = opened.functions[name]
        if (typeof native !== "function") {
          opened.lib.close()
          throw new Error(`Symbol "${name}" not found in "${path}"`)
        }
        wrapped[name] = (...callArgs) => unmarshal(ffi, def.returns, native(...marshal(name, def, callArgs, pointerSize)))
      }
      const owner: Owner = { lib: opened.lib, callbacks: 0, closed: false }
      live.push(owner)
      return {
        symbols: wrapped,
        close: () => {
          if (owner.closed) return
          owner.closed = true
          live.splice(live.indexOf(owner), 1)
          release(owner)
        }
      }
    },
    callback: (def: FfiSymbolDef, fn: (...args: Array<unknown>) => unknown): RawCallbackHandle => {
      const owner = live[live.length - 1]
      if (owner === undefined) throw new Error("node:ffi makes a callback through an open library: open one with FFI.dlopen first")
      const pointer = owner.lib.registerCallback(signature(def), fn)
      owner.callbacks++
      let open = true
      return {
        ptr: Number(pointer),
        close: () => {
          if (!open) return
          open = false
          owner.lib.unregisterCallback(pointer)
          owner.callbacks--
          release(owner)
        }
      }
    },
    ptr: (buf) => (buf.byteLength === 0 ? 0 : Number(ffi.getRawPointer(buf as ArrayBufferView))),
    toArrayBuffer: (pointer, byteLength) => ffi.toArrayBuffer(address(pointer), byteLength),
    cstring: (pointer) => (pointer === 0 ? "" : ffi.toString(address(pointer))),
    read
  }
}
