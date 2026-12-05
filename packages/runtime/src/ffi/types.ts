/**
 * VIP-81: Vibe ABI v1 type system, errors, and Capability.Ffi service definitions.
 * Zero N-API, zero node-gyp, zero external runtime dependencies.
 */
import * as Context from "effect/Context"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

/** Opaque native memory address (64-bit pointer on 64-bit hosts). */
export type Pointer = number

/** Native scalar types passed directly in CPU registers under Vibe ABI v1. */
export type FfiScalarType =
  | "void"
  | "bool"
  | "i8"
  | "u8"
  | "i16"
  | "u16"
  | "i32"
  | "u32"
  | "i64"
  | "u64"
  | "isize"
  | "usize"
  | "f32"
  | "f64"
  | "ptr"
  | "mut ptr"
  | "cstring"
  | "function"

/** Parameterized pointer and fat-slice types under Vibe ABI v1. */
export type FfiCompositeType =
  | `ptr<${string}>`
  | `mut ptr<${string}>`
  | `slice<${string}>`
  | `mut slice<${string}>`

/** Any ABI-valid argument type in `FFI.dlopen` or `FFI.callback`. */
export type FfiArgType = Exclude<FfiScalarType, "void"> | FfiCompositeType

/** Any ABI-valid return type in `FFI.dlopen` or `FFI.callback`. */
export type FfiReturnType = FfiScalarType | `ptr<${string}>` | `mut ptr<${string}>`

/** Supported TypedArray / ArrayBufferView inputs for zero-copy slice & pointer passing. */
export type FfiBuffer =
  | Uint8Array
  | Int8Array
  | Uint16Array
  | Int16Array
  | Uint32Array
  | Int32Array
  | BigInt64Array
  | BigUint64Array
  | Float32Array
  | Float64Array
  | DataView

/** Map a Vibe ABI v1 argument type string to its TypeScript parameter type. */
export type FfiArgToTs<T extends FfiArgType> =
  T extends "bool" ? boolean
  : T extends "i8" | "u8" | "i16" | "u16" | "i32" | "u32" | "f32" | "f64" ? number
  : T extends "i64" | "u64" | "isize" | "usize" ? number | bigint
  : T extends "cstring" ? string | Uint8Array | Pointer | null
  : T extends "ptr" | "mut ptr" | `ptr<${string}>` | `mut ptr<${string}>` ? Pointer | FfiBuffer | null
  : T extends `mut slice<${string}>` ? FfiBuffer
  : T extends `slice<${string}>` ? FfiBuffer
  : T extends "function" ? Pointer | CallbackHandle | null
  : unknown

/** Map a Vibe ABI v1 return type string to its TypeScript return type. */
export type FfiReturnToTs<T extends FfiReturnType> =
  T extends "void" ? void
  : T extends "bool" ? boolean
  : T extends "i8" | "u8" | "i16" | "u16" | "i32" | "u32" | "f32" | "f64" ? number
  : T extends "i64" | "u64" | "isize" | "usize" ? bigint
  : T extends "cstring" ? string
  : T extends "ptr" | "mut ptr" | `ptr<${string}>` | `mut ptr<${string}>` | "function" ? Pointer
  : unknown

type MapArgs<A extends ReadonlyArray<FfiArgType>> = {
  [K in keyof A]: A[K] extends FfiArgType ? FfiArgToTs<A[K]> : never
}

/** Symbol signature definition passed to `FFI.dlopen`. */
export interface FfiSymbolDef {
  readonly args: ReadonlyArray<FfiArgType>
  readonly returns: FfiReturnType
  readonly mode?: "pure" | "effect" | undefined
}

/** Record of native symbol definitions. */
export type FfiSymbolMap = Readonly<Record<string, FfiSymbolDef>>

/** Typed callable symbols exposed by an opened `Library<S>`. */
export type LibrarySymbols<S extends FfiSymbolMap> = {
  readonly [K in keyof S]: S[K]["mode"] extends "effect"
    ? (...args: MapArgs<S[K]["args"]>) => Effect.Effect<FfiReturnToTs<S[K]["returns"]>, FfiCallError, FfiCapability>
    : (...args: MapArgs<S[K]["args"]>) => FfiReturnToTs<S[K]["returns"]>
}

/** A Scope-managed dynamic library handle. */
export interface Library<S extends FfiSymbolMap> {
  readonly path: string
  readonly symbols: LibrarySymbols<S>
  readonly isClosed: () => boolean
  readonly close: () => void
}

/** A Scope-managed native-to-JS callback trampoline handle. */
export interface CallbackHandle {
  readonly ptr: Pointer
  readonly isClosed: () => boolean
  readonly close: () => void
}

/** Dynamic library file extension for the host operating system. */
export type FfiSuffix = "dylib" | "so" | "dll"

/** Reason why an FFI library or callback failed to load. */
export type FfiLoadErrorReason =
  | "capability-denied"
  | "library-not-found"
  | "symbol-not-found"
  | "unsupported-runtime"
  | "invalid-signature"
  | "callback-error"

/** Typed Effect error raised by `FFI.dlopen` and `FFI.callback`. */
export class FfiLoadError extends Data.TaggedError("FfiLoadError")<{
  readonly path: string
  readonly reason: FfiLoadErrorReason
  readonly message: string
  readonly code?: string | undefined
  readonly cause?: unknown
}> {}

/** Typed Effect error raised when an FFI call fails or violates lifecycle invariants. */
export class FfiCallError extends Data.TaggedError("FfiCallError")<{
  readonly symbol: string
  readonly code: number
  readonly message: string
  readonly cause?: unknown
}> {}

/** Policy governing `Capability.Ffi` authorization (VIP-58 / VIP-81). */
export interface FfiCapabilityPolicy {
  readonly allowAll?: boolean | undefined
  readonly allowPaths?: ReadonlyArray<string> | undefined
  readonly denyPaths?: ReadonlyArray<string> | undefined
  readonly allowUnsafe?: boolean | undefined
  readonly allowedHashes?: Readonly<Record<string, string>> | undefined
}

/** Runtime service checked before every `FFI.dlopen`, `FFI.callback`, and `effect fn` call. */
export interface FfiCapabilityService {
  readonly policy: FfiCapabilityPolicy
  /** Whether the policy lets `path` load: the synchronous form of `authorizeLoad`. */
  readonly allows: (path: string) => boolean
  readonly authorizeLoad: (path: string) => Effect.Effect<void, FfiLoadError>
  readonly authorizeCallback: (label: string) => Effect.Effect<void, FfiLoadError>
}

/**
 * VIP-58 / VIP-81 Capability gate for native FFI operations.
 * Any Effect calling `FFI.dlopen` or `FFI.callback` requires `FfiCapability` in `R`.
 */
export class FfiCapability extends Context.Service<FfiCapability, FfiCapabilityService>()(
  "vibelang/ffi/Capability.Ffi"
) {}

// Matches VIP-58 Capability glob semantics: `*` matches any run of characters
// (including `/`), and `?` matches any single character.
const matchesGlob = (pattern: string, value: string): boolean => {
  if (pattern === "*" || pattern === "**") return true
  if (!pattern.includes("*") && !pattern.includes("?")) {
    return value === pattern || value.endsWith(`/${pattern}`)
  }
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&")
  const regex = new RegExp(`^${escaped.replace(/\*/g, ".*").replace(/\?/g, ".")}$`)
  return regex.test(value)
}

/** Build an `FfiCapabilityService` from a declarative policy. */
export const makeFfiCapabilityService = (policy: FfiCapabilityPolicy): FfiCapabilityService => {
  const isDenied = (target: string): boolean =>
    policy.denyPaths !== undefined && policy.denyPaths.some((pat) => matchesGlob(pat, target))

  const isAllowed = (target: string): boolean => {
    if (isDenied(target)) return false
    if (policy.allowAll === true) return true
    if (policy.allowPaths !== undefined) {
      return policy.allowPaths.some((pat) => matchesGlob(pat, target))
    }
    return false
  }

  return {
    policy,
    allows: isAllowed,
    authorizeLoad: (path) =>
      isAllowed(path)
        ? Effect.void
        : Effect.fail(
            new FfiLoadError({
              path,
              reason: "capability-denied",
              code: "EK5801",
              message: `FFI load denied for "${path}": missing Capability.Ffi authorization (EK5801)`
            })
          ),
    authorizeCallback: (label) =>
      policy.allowAll === true || (policy.allowPaths !== undefined && policy.allowPaths.length > 0 && !isDenied(label))
        ? Effect.void
        : Effect.fail(
            new FfiLoadError({
              path: label,
              reason: "capability-denied",
              code: "EK5801",
              message: `FFI callback denied for "${label}": missing Capability.Ffi authorization (EK5801)`
            })
          )
  }
}

/** Namespace matching VIP-81 `Capability.Ffi` conventions. */
export const Capability = {
  Ffi: FfiCapability,
  allowAll: Layer.succeed(FfiCapability, makeFfiCapabilityService({ allowAll: true, allowUnsafe: true })),
  denyAll: Layer.succeed(FfiCapability, makeFfiCapabilityService({ allowAll: false, denyPaths: ["*"] })),
  allowPaths: (paths: ReadonlyArray<string>, denyPaths?: ReadonlyArray<string>) =>
    Layer.succeed(FfiCapability, makeFfiCapabilityService({ allowPaths: paths, denyPaths })),
  policy: (policy: FfiCapabilityPolicy) =>
    Layer.succeed(FfiCapability, makeFfiCapabilityService(policy))
} as const
