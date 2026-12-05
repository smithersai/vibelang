// VIP-81: what a `foreign` block and a `@repr("C") schema` lower to, called
// against a real C library that `cc` builds here.
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import { $foreign, $reprC, Capability, FFI, FfiCallError, FfiCapability, FfiLoadError, resolveForeignLibrary } from "../dist/ffi/index.js"

const C_SRC = `
#include <stdint.h>
#include <stddef.h>
typedef struct { uint32_t width; uint32_t height; uint8_t channels; } ImageHeader;
typedef struct { int32_t code; const uint8_t* msg_ptr; size_t msg_len; } VibeError;
static const char TOO_SMALL[] = "output buffer too small";

uint64_t image_pixel_count(const ImageHeader* hdr) {
  return (uint64_t)hdr->width * hdr->height * hdr->channels;
}
int32_t add_i32(int32_t a, int32_t b) { return a + b; }
uint64_t sum_u32(const uint32_t* xs, size_t len) { uint64_t s = 0; for (size_t i = 0; i < len; i++) s += xs[i]; return s; }
void fill_u16(uint16_t* xs, size_t len, uint16_t v) { for (size_t i = 0; i < len; i++) xs[i] = v; }
void image_fill(const uint8_t* in, size_t in_len, ImageHeader* out_hdr, uint8_t* out, size_t out_len, VibeError* err) {
  err->code = 0;
  if (out_len < in_len) {
    err->code = 7;
    err->msg_ptr = (const uint8_t*)TOO_SMALL;
    err->msg_len = sizeof(TOO_SMALL) - 1;
    return;
  }
  for (size_t i = 0; i < in_len; i++) out[i] = (uint8_t)(in[i] + 1);
  out_hdr->width = (uint32_t)in_len;
  out_hdr->height = 1;
  out_hdr->channels = 1;
}
`

class ImageDecodeError extends Data.TaggedError("ImageDecodeError")<{ readonly code: number; readonly message: string }> {}

let dir = ""
let lib = ""

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "vibe-foreign-"))
  lib = join(dir, `libimage.${FFI.suffix}`)
  writeFileSync(join(dir, "image.c"), C_SRC)
  execFileSync("cc", ["-shared", "-fPIC", "-O2", join(dir, "image.c"), "-o", lib])
})

afterAll(() => {
  if (dir !== "") rmSync(dir, { recursive: true, force: true })
})

const ImageHeader = $reprC(
  { width: "u32", height: "u32", channels: "u8" },
  { size: 12, align: 4, offsets: { width: 0, height: 4, channels: 8 } }
)

describe("VIP-81 foreign block lowering", () => {
  test("a pure fn is a synchronous call that loads under the calling fiber's Capability.Ffi", async () => {
    const pixelCount = $foreign<(hdr: Uint8Array) => bigint>(lib, "image_pixel_count", ["ptr<ImageHeader>"], "u64", "pure")
    const program = Effect.sync(() => pixelCount(ImageHeader.alloc({ width: 640, height: 480, channels: 3 })))
    expect(await Effect.runPromise(program.pipe(Effect.provide(Capability.allowAll)))).toBe(640n * 480n * 3n)
  })

  test("a pure fn an authorized fiber already loaded stays refused for a caller without Capability.Ffi", async () => {
    const add = $foreign<(a: number, b: number) => number>(lib, "add_i32", ["i32", "i32"], "i32", "pure")
    const call = Effect.sync(() => add(40, 2))
    expect(await Effect.runPromise(call.pipe(Effect.provide(Capability.allowAll)))).toBe(42)
    // The binding is now cached. A deny-all fiber, a fiber whose policy names
    // another library, and a call on no fiber at all must still not reach C.
    for (const policy of [Capability.denyAll, Capability.allowPaths(["*libother*"])]) {
      const exit = await Effect.runPromiseExit(call.pipe(Effect.provide(policy)))
      expect(Exit.isFailure(exit)).toBe(true)
      expect(String(exit)).toContain("EK5801")
    }
    expect(() => add(1, 2)).toThrow(FfiLoadError)
    expect(await Effect.runPromise(call.pipe(Effect.provide(Capability.allowAll)))).toBe(42)
  })

  test("a pure fn first called without Capability.Ffi is refused with EK5801", async () => {
    const add = $foreign<(a: number, b: number) => number>(lib, "add_i32", ["i32", "i32"], "i32", "pure")
    expect(() => add(1, 2)).toThrow(FfiLoadError)
    const denied = await Effect.runPromiseExit(Effect.sync(() => add(1, 2)).pipe(Effect.provide(Capability.denyAll)))
    expect(Exit.isFailure(denied)).toBe(true)
    const allowed = await Effect.runPromise(Effect.sync(() => add(40, 2)).pipe(Effect.provide(Capability.allowPaths(["*libimage*"]))))
    expect(allowed).toBe(42)
  })

  test("a slice of wider elements passes its element count, and a view that is not whole elements is refused", async () => {
    const sum = $foreign<(xs: Uint32Array) => bigint>(lib, "sum_u32", ["slice<u32>"], "u64", "pure")
    const fill = $foreign<(xs: Uint16Array, v: number) => void>(lib, "fill_u16", ["mut slice<u16>", "u16"], "void", "pure")
    const words = new Uint32Array([1, 2, 3, 1000])
    const shorts = new Uint16Array(4)
    const run = Effect.sync(() => {
      fill(shorts.subarray(1, 3), 7)
      return [sum(words.subarray(0, 3)), sum(new Uint32Array(0))]
    })
    expect(await Effect.runPromise(run.pipe(Effect.provide(Capability.allowAll)))).toEqual([6n, 0n])
    // Two elements were written: a byte count would have run past the view.
    expect([...shorts]).toEqual([0, 7, 7, 0])
    // A byte view of the same memory is refused, not reinterpreted as u32
    // elements: VIP-81 defines no such reinterpretation, so the call never reaches C.
    const bytes = new Uint8Array(words.buffer) as unknown as Uint32Array
    const widened = await Effect.runPromiseExit(Effect.sync(() => sum(bytes)).pipe(Effect.provide(Capability.allowAll)))
    expect(String(widened)).toContain("u32 is 4 bytes wide")
    // A u32 view at an offset into the same buffer passes its own two elements.
    const ragged = new Uint32Array(words.buffer, 4, 2)
    expect(await Effect.runPromise(Effect.sync(() => sum(ragged)).pipe(Effect.provide(Capability.allowAll)))).toBe(5n)
  })

  test("a call without Capability.Ffi is refused before any library is looked for", async () => {
    // No such file exists. A refusal that came after the load would report
    // library-not-found; the capability answers first, for both kinds of fn.
    const missing = join(dir, `libnever-built.${FFI.suffix}`)
    const pure = $foreign<() => number>(missing, "f", [], "i32", "pure")
    const effect = $foreign<() => Effect.Effect<number, FfiCallError, FfiCapability>>(missing, "f", [], "i32", "effect")
    const pureExit = await Effect.runPromiseExit(Effect.sync(() => pure()).pipe(Effect.provide(Capability.denyAll)))
    expect(String(pureExit)).toContain("EK5801")
    const refused = await Effect.runPromise(Effect.flip(effect()).pipe(Effect.provide(Capability.denyAll)))
    expect([refused.code, refused.message.includes("not found")]).toEqual([5801, false])
    // With the capability the same bindings reach the loader, which finds no file.
    const loaded = await Effect.runPromise(Effect.flip(effect()).pipe(Effect.provide(Capability.allowAll)))
    expect(loaded.code).toBe(-1)
  })

  test("a library named by a file URL, as a native source import is, loads from that file", async () => {
    const { pathToFileURL } = await import("node:url")
    const spaced = join(dir, "with space")
    execFileSync("mkdir", ["-p", spaced])
    execFileSync("cp", [lib, join(spaced, `libimage.${FFI.suffix}`)])
    const url = new URL(`./with%20space/libimage.${FFI.suffix}`, pathToFileURL(join(dir, "main.js")))
    const add = $foreign<(a: number, b: number) => number>(url, "add_i32", ["i32", "i32"], "i32", "pure")
    expect(await Effect.runPromise(Effect.sync(() => add(40, 2)).pipe(Effect.provide(Capability.allowAll)))).toBe(42)
  })

  test("an effect fn requires Capability.Ffi and maps out_err to its declared error", async () => {
    const fill = $foreign<
      (input: Uint8Array, outHdr: Uint8Array, out: Uint8Array) => Effect.Effect<void, ImageDecodeError | FfiCallError, FfiCapability>
    >(lib, "image_fill", ["slice<u8>", "mut ptr<ImageHeader>", "mut slice<u8>"], "void", "effect", ImageDecodeError)

    const header = ImageHeader.alloc()
    const out = new Uint8Array(3)
    await Effect.runPromise(fill(new Uint8Array([1, 2, 3]), header, out).pipe(Effect.provide(Capability.allowAll)))
    expect(Array.from(out)).toEqual([2, 3, 4])
    expect(ImageHeader.read(header)).toEqual({ width: 3, height: 1, channels: 1 })

    const failed = await Effect.runPromise(
      Effect.flip(fill(new Uint8Array([1, 2, 3]), header, new Uint8Array(1))).pipe(Effect.provide(Capability.allowAll))
    )
    expect(failed).toBeInstanceOf(ImageDecodeError)
    expect(failed).toMatchObject({ code: 7, message: "output buffer too small" })

    const refused = await Effect.runPromise(
      Effect.flip(fill(new Uint8Array(1), header, new Uint8Array(1))).pipe(Effect.provide(Capability.denyAll))
    )
    expect(refused).toBeInstanceOf(FfiCallError)
    expect(refused).toMatchObject({ code: 5801 })
  })

  test("a missing library or symbol is a typed failure, not a crash", async () => {
    const missing = $foreign<() => Effect.Effect<number, FfiCallError, FfiCapability>>(lib, "no_such_symbol", [], "i32", "effect")
    const failure = await Effect.runPromise(Effect.flip(missing()).pipe(Effect.provide(Capability.allowAll)))
    expect(failure).toBeInstanceOf(FfiCallError)
    expect(failure.cause).toBeInstanceOf(FfiLoadError)
  })

  test("a library name resolves through VIBE_FFI_LIBRARY_PATH with the host suffix", () => {
    const saved = process.env["VIBE_FFI_LIBRARY_PATH"]
    try {
      process.env["VIBE_FFI_LIBRARY_PATH"] = `/nonexistent:${dir}`
      expect(resolveForeignLibrary("libimage")).toBe(lib)
      expect(resolveForeignLibrary("libnowhere")).toBe(`libnowhere.${FFI.suffix}`)
      expect(resolveForeignLibrary("./x/libimage.so.1")).toBe("./x/libimage.so.1")
      // A library the compiler built elsewhere is found by its file name,
      // and a path that names a file is used as written.
      expect(resolveForeignLibrary(`/build/host/.vibe/ffi-cache/libimage.${FFI.suffix}`)).toBe(lib)
      expect(resolveForeignLibrary(lib)).toBe(lib)
      expect(resolveForeignLibrary("/build/host/libnowhere.so")).toBe("/build/host/libnowhere.so")
    } finally {
      if (saved === undefined) delete process.env["VIBE_FFI_LIBRARY_PATH"]
      else process.env["VIBE_FFI_LIBRARY_PATH"] = saved
    }
  })

  test("$reprC refuses a compiler layout the runtime does not reproduce", () => {
    expect(ImageHeader.size).toBe(12)
    expect(ImageHeader.__vibeRepr).toBe("C")
    expect(() => $reprC({ a: "u8", b: "u64" }, { size: 9, align: 1, offsets: { a: 0, b: 1 } })).toThrow(/layout mismatch/)
    const nested = $reprC(
      { version: "u8", header: ImageHeader, pts: "u64" },
      { size: 24, align: 8, offsets: { version: 0, header: 4, pts: 16 } }
    )
    expect(nested.read(nested.alloc({ version: 2, header: { width: 1, height: 2, channels: 3 }, pts: 9n }))).toEqual({
      version: 2,
      header: { width: 1, height: 2, channels: 3 },
      pts: 9n
    })
  })
})
