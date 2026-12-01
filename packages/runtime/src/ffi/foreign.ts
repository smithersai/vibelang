/**
 * VIP-81: what a `foreign "c" from "lib" { ... }` block and a
 * `@repr("C") schema` lower to. The compiler writes one `$foreign` call per
 * declared function and one `$reprC` call per schema.
 *
 * A foreign library is loaded on first use and stays loaded for the life of
 * the process, as a statically linked library would: its functions are
 * module-level bindings with no Scope to close them in. `FFI.dlopen` is the
 * Scope-bound form.
 */
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import { detectSuffix, resolveBridge, type VibeFfiBridge } from "./backend.js"
import { createStructCodec, type StructCodec, type StructFieldsSpec } from "./layout.js"
import { FfiCallError, FfiCapability, FfiLoadError, type FfiArgType, type FfiReturnType } from "./types.js"

/** The class of the error a `foreign` `effect fn` declares after `!`. */
export type ForeignErrorClass = new(fields: { readonly code: number; readonly message: string }) => unknown

type Native = (...args: ReadonlyArray<unknown>) => unknown

interface HostProcess {
  readonly platform?: string
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly getBuiltinModule?: (id: string) => unknown
}

const hostProcess = (): HostProcess | undefined => (globalThis as { readonly process?: HostProcess }).process

const hasDirectory = (file: string): boolean => /[\\/]/.test(file)

/**
 * The file a `foreign` block's library name loads. A name with a directory
 * or a shared-library suffix is used as written. Any other name gets the
 * host's suffix (`libimage` is `libimage.so` on Linux) and is looked up in
 * the directories of `VIBE_FFI_LIBRARY_PATH`, then left to the system loader.
 *
 * A path that names no file is looked up by its file name in the same
 * directories. The compiler binds a native source import to the library it
 * built under `.vibe/ffi-cache`; a program deployed elsewhere ships those
 * libraries and names their directory in `VIBE_FFI_LIBRARY_PATH`.
 */
export const resolveForeignLibrary = (library: string): string => {
  const file = hasDirectory(library) || /\.(so|dylib|dll)(\.\d+)*$/.test(library)
    ? library
    : `${library}.${detectSuffix()}`
  const host = hostProcess()
  const searchPath = host?.env?.["VIBE_FFI_LIBRARY_PATH"]
  const fs = host?.getBuiltinModule?.("node:fs") as { readonly existsSync: (path: string) => boolean } | undefined
  if (searchPath === undefined || searchPath === "" || fs === undefined) return file
  if (hasDirectory(file) && fs.existsSync(file)) return file
  const name = file.slice(Math.max(file.lastIndexOf("/"), file.lastIndexOf("\\")) + 1)
  for (const directory of searchPath.split(host?.platform === "win32" ? ";" : ":")) {
    if (directory === "") continue
    const candidate = `${directory.replace(/[\\/]+$/, "")}/${name}`
    if (fs.existsSync(candidate)) return candidate
  }
  return file
}

// The file a `file:` URL names. The compiler names the library it built for a
// native source import by a URL relative to the emitted module.
const fileOfUrl = (url: URL): string => {
  const nodeUrl = hostProcess()?.getBuiltinModule?.("node:url") as { readonly fileURLToPath: (url: URL) => string } | undefined
  if (nodeUrl !== undefined) return nodeUrl.fileURLToPath(url)
  const file = decodeURIComponent(url.pathname)
  return /^\/[A-Za-z]:\//.test(file) ? file.slice(1) : file
}

const requireBridge = (path: string): VibeFfiBridge => {
  const bridge = resolveBridge()
  if (bridge === null) {
    throw new FfiLoadError({
      path,
      reason: "unsupported-runtime",
      message: `Cannot load foreign library "${path}": no zero-dependency Vibe FFI backend is active in this runtime`
    })
  }
  return bridge
}

const denied = (path: string, symbol: string): FfiLoadError =>
  new FfiLoadError({
    path,
    reason: "capability-denied",
    code: "EK5801",
    message: `Foreign function "${symbol}" of "${path}" needs Capability.Ffi where it is called (EK5801)`
  })

// A `pure fn` is a plain synchronous call, so it has no requirement channel
// to carry Capability.Ffi. Every call reads the capability from the fiber it
// runs on, and is refused where there is none: a binding one fiber loaded
// gives no authority to another.
const authorizePureCall = (path: string, symbol: string): void => {
  const fiber = Fiber.getCurrent()
  const capability = fiber === undefined ? undefined : Context.getOrUndefined(fiber.context, FfiCapability)
  if (capability === undefined || !capability.allows(path)) throw denied(path, symbol)
}

const VIBE_ERROR_SIZE = 24

// `{ code: i32, msg_ptr: *const u8, msg_len: usize }`, the trailing `out_err`
// of a function that declares an error (Vibe ABI v1, VibeResult).
const readVibeError = (bridge: VibeFfiBridge, out: Uint8Array): { readonly code: number; readonly message: string } | undefined => {
  const view = new DataView(out.buffer, out.byteOffset, VIBE_ERROR_SIZE)
  const code = view.getInt32(0, true)
  if (code === 0) return undefined
  const address = Number(view.getBigUint64(8, true))
  const length = Number(view.getBigUint64(16, true))
  const message = address === 0 || length === 0
    ? ""
    : new TextDecoder().decode(new Uint8Array(bridge.toArrayBuffer(address, length)).slice())
  return { code, message }
}

const callError = (symbol: string, cause: unknown): FfiCallError =>
  cause instanceof FfiCallError ? cause : new FfiCallError({
    symbol,
    code: cause instanceof FfiLoadError && cause.reason === "capability-denied" ? 5801 : -1,
    message: cause instanceof Error ? cause.message : String(cause),
    cause
  })

/**
 * One function of a `foreign` block. `library` is the block's library name,
 * or the URL of a library the compiler built for a native source import. `mode` is `"pure"` for a synchronous
 * call on the calling thread and `"effect"` for a call that is an Effect
 * requiring `Capability.Ffi`. `error`, the class written after `!`, makes the
 * native function take a trailing `out_err` and turns a non-zero code into a
 * failure of that class.
 */
export const $foreign = <T>(
  library: string | URL,
  symbol: string,
  args: ReadonlyArray<FfiArgType>,
  returns: FfiReturnType,
  mode: "pure" | "effect",
  error?: ForeignErrorClass
): T => {
  let path: string | undefined
  let native: Native | undefined
  const target = (): string => path ??= resolveForeignLibrary(typeof library === "string" ? library : fileOfUrl(library))
  const bind = (): Native => {
    if (native !== undefined) return native
    const file = target()
    const nativeArgs: ReadonlyArray<FfiArgType> = error === undefined ? args : [...args, "mut ptr<VibeError>"]
    try {
      const bound = requireBridge(file).dlopen(file, { [symbol]: { args: nativeArgs, returns } }).symbols[symbol]
      if (bound === undefined) throw new Error(`Symbol "${symbol}" not found in "${file}"`)
      return native = bound
    } catch (cause) {
      if (cause instanceof FfiLoadError) throw cause
      const message = cause instanceof Error ? cause.message : String(cause)
      throw new FfiLoadError({
        path: file,
        reason: message.includes("Symbol") || message.includes("symbol") ? "symbol-not-found" : "library-not-found",
        message,
        cause
      })
    }
  }
  if (mode === "pure") {
    const pure: Native = (...callArgs) => {
      // Only symbol resolution is cached. The caller is checked every time.
      authorizePureCall(target(), symbol)
      return bind()(...callArgs)
    }
    return pure as T
  }
  const effect = (...callArgs: ReadonlyArray<unknown>) =>
    Effect.gen(function*() {
      const capability = yield* FfiCapability
      yield* Effect.mapError(capability.authorizeLoad(target()), (cause) => callError(symbol, cause))
      const call = yield* Effect.try({ try: bind, catch: (cause) => callError(symbol, cause) })
      if (error === undefined) {
        return yield* Effect.try({ try: () => call(...callArgs), catch: (cause) => callError(symbol, cause) })
      }
      const out = new Uint8Array(VIBE_ERROR_SIZE)
      const failed = yield* Effect.try({
        try: () => {
          const result = call(...callArgs, out)
          return { result, failure: readVibeError(requireBridge(target()), out) }
        },
        catch: (cause) => callError(symbol, cause)
      })
      if (failed.failure !== undefined) return yield* Effect.fail(new error(failed.failure))
      return failed.result
    })
  return effect as T
}

/** The layout the compiler computed for a `@repr("C") schema`. */
export interface ReprCLayout {
  readonly size: number
  readonly align: number
  readonly offsets: Readonly<Record<string, number>>
}

/** The value of a `@repr("C") schema`: its struct codec and the compiler's layout. */
export type $ReprC<F extends StructFieldsSpec, L extends ReprCLayout> = StructCodec<F> & L & { readonly __vibeRepr: "C" }

/**
 * A `@repr("C") schema`: the struct codec over its fields, carrying the
 * layout the compiler computed. The two layouts are computed independently,
 * and a difference is an ABI bug, so it fails here instead of corrupting
 * native memory later.
 */
export const $reprC = <const F extends StructFieldsSpec, const L extends ReprCLayout>(
  fields: F,
  layout: L
): $ReprC<F, L> => {
  const codec = createStructCodec(fields)
  const offsets: Readonly<Record<string, number>> = codec.offsets
  const same = codec.size === layout.size && codec.align === layout.align &&
    Object.keys(layout.offsets).length === Object.keys(offsets).length &&
    Object.entries(layout.offsets).every(([name, offset]) => offsets[name] === offset)
  if (!same) {
    throw new Error(
      `@repr("C") layout mismatch: the compiler computed ${JSON.stringify(layout)}, the runtime ${
        JSON.stringify({ size: codec.size, align: codec.align, offsets })
      }`
    )
  }
  return { ...codec, __vibeRepr: "C" } as $ReprC<F, L>
}
