/**
 * VIP-81: Zero-dependency runtime FFI dispatch backends.
 * - Bun: direct `bun:ffi` fast path (zero N-API, zero node-gyp).
 * - Node: the `node:ffi` builtin, in a Node started with `--experimental-ffi` (backend-node.ts).
 * - Any host: a `globalThis.__VIBE_FFI_BRIDGE__` it installs. Deno and `vibe run` have no backend of their own yet.
 */
import { createNodeBridge, type NodeFfiModule } from "./backend-node.js"
import type {
  CallbackHandle,
  FfiArgType,
  FfiBuffer,
  FfiReturnType,
  FfiSuffix,
  FfiSymbolDef,
  FfiSymbolMap,
  Pointer
} from "./types.js"

export interface RawLibraryHandle {
  readonly symbols: Record<string, (...args: ReadonlyArray<unknown>) => unknown>
  readonly close: () => void
}

export interface RawCallbackHandle {
  readonly ptr: Pointer
  readonly close: () => void
}

export interface FfiReadOps {
  readonly i8: (ptr: Pointer, byteOffset?: number) => number
  readonly u8: (ptr: Pointer, byteOffset?: number) => number
  readonly i16: (ptr: Pointer, byteOffset?: number) => number
  readonly u16: (ptr: Pointer, byteOffset?: number) => number
  readonly i32: (ptr: Pointer, byteOffset?: number) => number
  readonly u32: (ptr: Pointer, byteOffset?: number) => number
  readonly i64: (ptr: Pointer, byteOffset?: number) => bigint
  readonly u64: (ptr: Pointer, byteOffset?: number) => bigint
  readonly f32: (ptr: Pointer, byteOffset?: number) => number
  readonly f64: (ptr: Pointer, byteOffset?: number) => number
  readonly ptr: (ptr: Pointer, byteOffset?: number) => Pointer
}

export interface VibeFfiBridge {
  readonly name: string
  readonly dlopen: (path: string, symbols: FfiSymbolMap) => RawLibraryHandle
  readonly callback: (signature: FfiSymbolDef, fn: (...args: Array<unknown>) => unknown) => RawCallbackHandle
  readonly ptr: (buf: FfiBuffer) => Pointer
  readonly toArrayBuffer: (ptr: Pointer, byteLength: number) => ArrayBuffer
  readonly cstring: (ptr: Pointer) => string
  readonly read: FfiReadOps
}

export interface BunFfiModule {
  readonly suffix: string
  readonly dlopen: (
    path: string,
    symbols: Record<string, { readonly args: ReadonlyArray<string>; readonly returns: string }>
  ) => {
    readonly symbols: Record<string, (...args: Array<unknown>) => unknown>
    readonly close: () => void
  }
  readonly JSCallback: new (
    fn: (...args: Array<unknown>) => unknown,
    options: { readonly args: ReadonlyArray<string>; readonly returns: string }
  ) => { readonly ptr: number | null; readonly close: () => void }
  readonly ptr: (buf: ArrayBufferView) => number
  readonly toArrayBuffer: (ptr: number, byteOffset?: number, byteLength?: number) => ArrayBuffer
  readonly CString: new (ptr: number) => { toString(): string }
  readonly read: {
    readonly i8: (ptr: number, offset?: number) => number
    readonly u8: (ptr: number, offset?: number) => number
    readonly i16: (ptr: number, offset?: number) => number
    readonly u16: (ptr: number, offset?: number) => number
    readonly i32: (ptr: number, offset?: number) => number
    readonly u32: (ptr: number, offset?: number) => number
    readonly i64: (ptr: number, offset?: number) => bigint
    readonly u64: (ptr: number, offset?: number) => bigint
    readonly f32: (ptr: number, offset?: number) => number
    readonly f64: (ptr: number, offset?: number) => number
    readonly ptr: (ptr: number, offset?: number) => number
  }
}

const utf8Encoder = new TextEncoder()

const isSliceType = (t: string): boolean => t.startsWith("slice<") || t.startsWith("mut slice<")
const isPtrType = (t: string): boolean =>
  t === "ptr" || t === "mut ptr" || t.startsWith("ptr<") || t.startsWith("mut ptr<")

const isBufferView = (v: unknown): v is ArrayBufferView =>
  typeof v === "object" && v !== null && ArrayBuffer.isView(v)

/** Byte width of each slice element type the bridge can size (64-bit hosts; `bun:ffi` has no 32-bit build). */
const SLICE_ELEMENT_WIDTH: Readonly<Record<string, number>> = {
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
  isize: 8,
  usize: 8,
  ptr: 8,
  cstring: 8
}

const sliceElementWidth = (spec: string): number | undefined => {
  const elem = spec.slice(spec.indexOf("<") + 1, spec.lastIndexOf(">")).trim()
  if (elem.startsWith("ptr<") || elem.startsWith("mut ptr")) return 8
  return SLICE_ELEMENT_WIDTH[elem]
}

/**
 * The element count a `slice<T>` argument advertises to native code: whole
 * elements of the declared `T` inside the view, whatever view type carries
 * the bytes. A view that does not hold a whole number of aligned `T`s, or a
 * `T` the bridge cannot size, is rejected, because a callee that trusts the
 * count would read or write past the view.
 */
export const sliceElementCount = (spec: string, buf: ArrayBufferView, where: string): number => {
  const width = sliceElementWidth(spec)
  if (width === undefined) {
    throw new TypeError(`Cannot size the element type of ${spec} ${where}; pass a ptr<T> and an explicit length`)
  }
  if (buf.byteLength % width !== 0) {
    throw new TypeError(
      `Buffer of ${buf.byteLength} bytes is not a whole number of ${width}-byte elements for ${spec} ${where}`
    )
  }
  if (buf.byteOffset % width !== 0) {
    throw new TypeError(
      `Buffer at byte offset ${buf.byteOffset} is not aligned to ${width} bytes for ${spec} ${where}`
    )
  }
  return buf.byteLength / width
}

const toNullTerminatedUtf8 = (s: string): Uint8Array => {
  const encoded = utf8Encoder.encode(s)
  const out = new Uint8Array(encoded.length + 1)
  out.set(encoded)
  return out
}

const mapVibeTypeToBun = (t: FfiArgType | FfiReturnType): ReadonlyArray<string> => {
  if (isSliceType(t)) return ["ptr", "u64"]
  if (isPtrType(t)) return ["ptr"]
  if (t === "cstring") return ["ptr"]
  if (t === "function") return ["function"]
  if (t === "usize") return ["u64"]
  if (t === "isize") return ["i64"]
  return [t]
}

const mapReturnTypeToBun = (t: FfiReturnType): string => {
  if (isPtrType(t) || t === "cstring") return "ptr"
  if (t === "usize") return "u64"
  if (t === "isize") return "i64"
  return t
}

let cachedBunFfi: BunFfiModule | null | undefined

const loadBunFfiSync = (): BunFfiModule | null => {
  if (cachedBunFfi !== undefined) return cachedBunFfi
  const g = globalThis as {
    readonly Bun?: unknown
    readonly process?: { readonly getBuiltinModule?: (id: string) => unknown }
  }
  if (g.Bun === undefined) {
    cachedBunFfi = null
    return null
  }
  const mod = g.process?.getBuiltinModule?.("bun:ffi") as BunFfiModule | undefined
  if (mod !== undefined) {
    cachedBunFfi = mod
    return mod
  }
  return null
}

let cachedNodeFfi: NodeFfiModule | null | undefined
let cachedNodeBridge: VibeFfiBridge | undefined

// node:ffi exists only in a Node started with --experimental-ffi. Asking for
// it by name returns undefined elsewhere, without a warning or a throw.
const loadNodeFfiSync = (): NodeFfiModule | null => {
  if (cachedNodeFfi !== undefined) return cachedNodeFfi
  const g = globalThis as {
    readonly Bun?: unknown
    readonly Deno?: unknown
    readonly process?: { readonly getBuiltinModule?: (id: string) => unknown }
  }
  if (g.Bun !== undefined || g.Deno !== undefined) return cachedNodeFfi = null
  let mod: unknown
  try {
    mod = g.process?.getBuiltinModule?.("node:ffi")
  } catch {
    mod = undefined
  }
  return cachedNodeFfi = typeof mod === "object" && mod !== null && "dlopen" in mod ? mod as NodeFfiModule : null
}

/** Builds the `bun:ffi` bridge over a loaded module. Exported so tests can drive it with a recording module. */
export const createBunBridge = (bunFfi: BunFfiModule): VibeFfiBridge => {
  const safePtr = (buf: ArrayBufferView): Pointer => (buf.byteLength === 0 ? 0 : bunFfi.ptr(buf))

  return {
    name: "bun:ffi",
    dlopen: (path, symbols) => {
      const bunSymbols: Record<string, { readonly args: ReadonlyArray<string>; readonly returns: string }> = {}
      for (const [name, def] of Object.entries(symbols)) {
        const expandedArgs: Array<string> = []
        for (const arg of def.args) {
          for (const mapped of mapVibeTypeToBun(arg)) expandedArgs.push(mapped)
        }
        bunSymbols[name] = {
          args: expandedArgs,
          returns: mapReturnTypeToBun(def.returns)
        }
      }

      const raw = bunFfi.dlopen(path, bunSymbols)
      const wrapped: Record<string, (...args: ReadonlyArray<unknown>) => unknown> = {}

      for (const [name, def] of Object.entries(symbols)) {
        const rawFn = raw.symbols[name]
        if (typeof rawFn !== "function") {
          raw.close()
          throw new Error(`Symbol "${name}" not found in "${path}"`)
        }
        wrapped[name] = (...callArgs: ReadonlyArray<unknown>) => {
          const marshaled: Array<unknown> = []
          const pinned: Array<Uint8Array> = []
          for (let i = 0; i < def.args.length; i++) {
            const spec = def.args[i]!
            const val = callArgs[i]
            if (isSliceType(spec)) {
              if (!isBufferView(val)) {
                throw new TypeError(`Expected TypedArray/DataView for ${spec} parameter ${i} of ${name}`)
              }
              const count = sliceElementCount(spec, val, `parameter ${i} of ${name}`)
              marshaled.push(safePtr(val), BigInt(count))
            } else if (spec === "cstring") {
              if (val === null || val === undefined) {
                marshaled.push(0)
              } else if (typeof val === "string") {
                const cbuf = toNullTerminatedUtf8(val)
                pinned.push(cbuf)
                marshaled.push(safePtr(cbuf))
              } else if (isBufferView(val)) {
                marshaled.push(safePtr(val))
              } else {
                marshaled.push(val)
              }
            } else if (isPtrType(spec)) {
              if (val === null || val === undefined) marshaled.push(0)
              else if (isBufferView(val)) marshaled.push(safePtr(val))
              else marshaled.push(val)
            } else if (spec === "function") {
              if (val === null || val === undefined) marshaled.push(0)
              else if (typeof val === "object" && "ptr" in val) marshaled.push((val as CallbackHandle).ptr)
              else marshaled.push(val)
            } else if (spec === "i64" || spec === "u64" || spec === "isize" || spec === "usize") {
              marshaled.push(typeof val === "bigint" ? val : BigInt(val as number))
            } else {
              marshaled.push(val)
            }
          }
          const result = rawFn(...marshaled)
          // Keep temporary C-string buffers referenced until native call returns.
          void pinned.length
          if (def.returns === "cstring") {
            const addr = Number(result ?? 0)
            return addr === 0 ? "" : new bunFfi.CString(addr).toString()
          }
          if (
            def.returns === "i64" ||
            def.returns === "u64" ||
            def.returns === "isize" ||
            def.returns === "usize"
          ) {
            return typeof result === "bigint" ? result : BigInt((result as number | undefined) ?? 0)
          }
          return result
        }
      }

      return { symbols: wrapped, close: () => raw.close() }
    },
    callback: (signature, fn) => {
      const expandedArgs: Array<string> = []
      for (const arg of signature.args) {
        for (const mapped of mapVibeTypeToBun(arg)) expandedArgs.push(mapped)
      }
      const cb = new bunFfi.JSCallback(fn, {
        args: expandedArgs,
        returns: mapReturnTypeToBun(signature.returns)
      })
      if (cb.ptr === null || cb.ptr === 0) {
        cb.close()
        throw new Error("Failed to allocate native callback trampoline")
      }
      return { ptr: cb.ptr, close: () => cb.close() }
    },
    ptr: (buf) => safePtr(buf),
    toArrayBuffer: (ptr, byteLength) => bunFfi.toArrayBuffer(ptr, 0, byteLength),
    cstring: (ptr) => (ptr === 0 ? "" : new bunFfi.CString(ptr).toString()),
    read: {
      i8: (p, off = 0) => bunFfi.read.i8(p, off),
      u8: (p, off = 0) => bunFfi.read.u8(p, off),
      i16: (p, off = 0) => bunFfi.read.i16(p, off),
      u16: (p, off = 0) => bunFfi.read.u16(p, off),
      i32: (p, off = 0) => bunFfi.read.i32(p, off),
      u32: (p, off = 0) => bunFfi.read.u32(p, off),
      i64: (p, off = 0) => BigInt(bunFfi.read.i64(p, off)),
      u64: (p, off = 0) => BigInt(bunFfi.read.u64(p, off)),
      f32: (p, off = 0) => bunFfi.read.f32(p, off),
      f64: (p, off = 0) => bunFfi.read.f64(p, off),
      ptr: (p, off = 0) => bunFfi.read.ptr(p, off)
    }
  }
}

export const detectSuffix = (): FfiSuffix => {
  const bunFfi = loadBunFfiSync()
  if (bunFfi !== null && (bunFfi.suffix === "dylib" || bunFfi.suffix === "so" || bunFfi.suffix === "dll")) {
    return bunFfi.suffix
  }
  const platform = (globalThis as { readonly process?: { readonly platform?: string } }).process?.platform
  if (platform === "darwin") return "dylib"
  if (platform === "win32") return "dll"
  return "so"
}

export const resolveBridge = (): VibeFfiBridge | null => {
  const custom = (globalThis as { readonly __VIBE_FFI_BRIDGE__?: VibeFfiBridge }).__VIBE_FFI_BRIDGE__
  if (custom !== undefined) return custom
  const bunFfi = loadBunFfiSync()
  if (bunFfi !== null) return createBunBridge(bunFfi)
  const nodeFfi = loadNodeFfiSync()
  if (nodeFfi !== null) return cachedNodeBridge ??= createNodeBridge(nodeFfi)
  return null
}
