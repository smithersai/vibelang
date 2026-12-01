/**
 * VIP-81: `vibe:ffi` (`vibelang-runtime/ffi`) — Built-In Zero-Dependency
 * Multi-Language Native FFI Runtime.
 *
 * Replaces N-API / node-gyp with Vibe ABI v1:
 * - Scope-managed `FFI.dlopen` and `FFI.callback` with `Capability.Ffi` gate
 * - Zero-copy `FFI.struct` C11/Rust/Zig layout views (`DataView`)
 * - Fat `slice<T>` / `mut slice<T>` `(ptr, len)` marshaling
 * - Explicit `FFI.unsafe` namespace for auditable raw memory operations
 */
import * as Effect from "effect/Effect"
import type * as Scope from "effect/Scope"
import { detectSuffix, resolveBridge, type FfiReadOps, type VibeFfiBridge } from "./backend.js"
import { $foreign, $reprC, resolveForeignLibrary, type $ReprC, type ForeignErrorClass, type ReprCLayout } from "./foreign.js"
import {
  alignUp,
  computeStructLayout,
  createStructCodec,
  primitiveSizeAlign,
  type FieldLayout,
  type StructCodec,
  type StructFieldsSpec,
  type StructFieldSpec,
  type StructLayout,
  type StructRecord,
  type StructView
} from "./layout.js"
import {
  Capability,
  FfiCallError,
  FfiCapability,
  FfiLoadError,
  makeFfiCapabilityService,
  type CallbackHandle,
  type FfiArgToTs,
  type FfiArgType,
  type FfiBuffer,
  type FfiCapabilityPolicy,
  type FfiCapabilityService,
  type FfiCompositeType,
  type FfiLoadErrorReason,
  type FfiReturnToTs,
  type FfiReturnType,
  type FfiScalarType,
  type FfiSuffix,
  type FfiSymbolDef,
  type FfiSymbolMap,
  type Library,
  type LibrarySymbols,
  type Pointer
} from "./types.js"

const requireBridge = (operation: string): VibeFfiBridge => {
  const bridge = resolveBridge()
  if (bridge === null) {
    throw new FfiLoadError({
      path: operation,
      reason: "unsupported-runtime",
      message: `No zero-dependency Vibe FFI backend available for ${operation}. Run under Bun, or under Node started with --experimental-ffi, or install globalThis.__VIBE_FFI_BRIDGE__.`
    })
  }
  return bridge
}

const dlopen = <const S extends FfiSymbolMap>(
  path: string,
  symbols: S
): Effect.Effect<Library<S>, FfiLoadError, Scope.Scope | FfiCapability> =>
  Effect.gen(function* () {
    const cap = yield* FfiCapability
    yield* cap.authorizeLoad(path)

    const bridge = resolveBridge()
    if (bridge === null) {
      return yield* Effect.fail(
        new FfiLoadError({
          path,
          reason: "unsupported-runtime",
          message: `Cannot dlopen "${path}": no zero-dependency Vibe FFI backend is active in this runtime`
        })
      )
    }

    return yield* Effect.acquireRelease(
      Effect.try({
        try: () => {
          const raw = bridge.dlopen(path, symbols)
          let closed = false
          const wrappedSymbols: Record<string, (...args: ReadonlyArray<unknown>) => unknown> = {}

          for (const [name, def] of Object.entries(symbols)) {
            const fn = raw.symbols[name]!
            if (def.mode === "effect") {
              wrappedSymbols[name] = (...args: ReadonlyArray<unknown>) =>
                Effect.gen(function* () {
                  const callCap = yield* FfiCapability
                  yield* Effect.mapError(
                    callCap.authorizeLoad(path),
                    (err) => new FfiCallError({ symbol: name, code: 5801, message: err.message, cause: err })
                  )
                  if (closed) {
                    return yield* Effect.fail(
                      new FfiCallError({
                        symbol: name,
                        code: -1,
                        message: `Cannot call FFI symbol "${name}": library "${path}" is already closed`
                      })
                    )
                  }
                  return yield* Effect.try({
                    try: () => fn(...args),
                    catch: (cause) =>
                      new FfiCallError({
                        symbol: name,
                        code: -1,
                        message: cause instanceof Error ? cause.message : String(cause),
                        cause
                      })
                  })
                })
            } else {
              wrappedSymbols[name] = (...args: ReadonlyArray<unknown>) => {
                if (closed) {
                  throw new FfiCallError({
                    symbol: name,
                    code: -1,
                    message: `Cannot call FFI symbol "${name}": library "${path}" is already closed`
                  })
                }
                return fn(...args)
              }
            }
          }

          const handle: Library<S> = {
            path,
            symbols: wrappedSymbols as LibrarySymbols<S>,
            isClosed: () => closed,
            close: () => {
              if (!closed) {
                closed = true
                raw.close()
              }
            }
          }
          return handle
        },
        catch: (cause) => {
          const msg = cause instanceof Error ? cause.message : String(cause)
          const reason: FfiLoadErrorReason = msg.includes("Symbol") ? "symbol-not-found" : "library-not-found"
          return new FfiLoadError({ path, reason, message: msg, cause })
        }
      }),
      (lib) => Effect.sync(() => lib.close())
    )
  })

const callback = (
  signature: FfiSymbolDef,
  fn: (...args: Array<unknown>) => unknown
): Effect.Effect<CallbackHandle, FfiLoadError, Scope.Scope | FfiCapability> =>
  Effect.gen(function* () {
    const cap = yield* FfiCapability
    yield* cap.authorizeCallback("<callback>")

    const bridge = resolveBridge()
    if (bridge === null) {
      return yield* Effect.fail(
        new FfiLoadError({
          path: "<callback>",
          reason: "unsupported-runtime",
          message: "Cannot allocate FFI callback: no zero-dependency Vibe FFI backend is active in this runtime"
        })
      )
    }

    return yield* Effect.acquireRelease(
      Effect.try({
        try: () => {
          const raw = bridge.callback(signature, fn)
          let closed = false
          const handle: CallbackHandle = {
            ptr: raw.ptr,
            isClosed: () => closed,
            close: () => {
              if (!closed) {
                closed = true
                raw.close()
              }
            }
          }
          return handle
        },
        catch: (cause) =>
          new FfiLoadError({
            path: "<callback>",
            reason: "callback-error",
            message: cause instanceof Error ? cause.message : String(cause),
            cause
          })
      }),
      (cb) => Effect.sync(() => cb.close())
    )
  })

const ptr = (buf: FfiBuffer): Pointer => requireBridge("FFI.ptr").ptr(buf)

const toArrayBuffer = (address: Pointer, byteLength: number): ArrayBuffer =>
  requireBridge("FFI.toArrayBuffer").toArrayBuffer(address, byteLength)

const CString = (address: Pointer): string => requireBridge("FFI.CString").cstring(address)

const view = <const F extends StructFieldsSpec>(
  codec: StructCodec<F>,
  buf: Uint8Array | ArrayBuffer,
  byteOffset = 0
): StructView<F> => codec.view(buf, byteOffset)

const readOps: FfiReadOps = {
  i8: (p, off = 0) => requireBridge("FFI.read.i8").read.i8(p, off),
  u8: (p, off = 0) => requireBridge("FFI.read.u8").read.u8(p, off),
  i16: (p, off = 0) => requireBridge("FFI.read.i16").read.i16(p, off),
  u16: (p, off = 0) => requireBridge("FFI.read.u16").read.u16(p, off),
  i32: (p, off = 0) => requireBridge("FFI.read.i32").read.i32(p, off),
  u32: (p, off = 0) => requireBridge("FFI.read.u32").read.u32(p, off),
  i64: (p, off = 0) => requireBridge("FFI.read.i64").read.i64(p, off),
  u64: (p, off = 0) => requireBridge("FFI.read.u64").read.u64(p, off),
  f32: (p, off = 0) => requireBridge("FFI.read.f32").read.f32(p, off),
  f64: (p, off = 0) => requireBridge("FFI.read.f64").read.f64(p, off),
  ptr: (p, off = 0) => requireBridge("FFI.read.ptr").read.ptr(p, off)
}

/** Explicit opt-in namespace for raw pointer dereferences & arbitrary address access (VIP-81). */
const unsafeOps = {
  ptr,
  CString,
  toArrayBuffer,
  read: readOps,
  derefStruct: <const F extends StructFieldsSpec>(codec: StructCodec<F>, address: Pointer): StructView<F> =>
    codec.view(toArrayBuffer(address, codec.size), 0)
} as const

/**
 * Primary `vibe:ffi` API surface (Bun-like ergonomics + Effect Scope + Capability.Ffi).
 */
export const FFI = {
  suffix: detectSuffix(),
  dlopen,
  callback,
  struct: createStructCodec,
  view,
  ptr,
  CString,
  toArrayBuffer,
  read: readOps,
  unsafe: unsafeOps
} as const

export {
  $foreign,
  $reprC,
  alignUp,
  Capability,
  computeStructLayout,
  createStructCodec,
  FfiCallError,
  FfiCapability,
  FfiLoadError,
  makeFfiCapabilityService,
  primitiveSizeAlign,
  resolveForeignLibrary
}

export type {
  $ReprC,
  CallbackHandle,
  FfiArgToTs,
  FfiArgType,
  FfiBuffer,
  FfiCapabilityPolicy,
  FfiCapabilityService,
  FfiCompositeType,
  FfiLoadErrorReason,
  FfiReadOps,
  FfiReturnToTs,
  FfiReturnType,
  FfiScalarType,
  FfiSuffix,
  FfiSymbolDef,
  FfiSymbolMap,
  FieldLayout,
  ForeignErrorClass,
  Library,
  LibrarySymbols,
  Pointer,
  ReprCLayout,
  StructCodec,
  StructFieldsSpec,
  StructFieldSpec,
  StructLayout,
  StructRecord,
  StructView,
  VibeFfiBridge
}
