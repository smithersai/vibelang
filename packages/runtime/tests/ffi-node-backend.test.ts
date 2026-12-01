// VIP-81: the node:ffi backend. A Node started with --experimental-ffi runs
// the same runtime against a real C library that `cc` builds here: scalars,
// slices, structs, C strings, raw reads, a native-to-JS callback, and the
// `foreign` block bindings. A Node without node:ffi is skipped, and its
// missing backend is reported as a typed failure.
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { execFileSync, spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const node = Bun.which("node")
const hasNodeFfi = node !== null &&
  spawnSync(node, ["-e", "process.exit(process.allowedNodeEnvironmentFlags.has('--experimental-ffi') ? 0 : 1)"]).status === 0
// A newer Node (26.14 here) exposes node:ffi without the flag, so only a Node
// that lacks the builtin can show the unsupported-runtime failure.
const plainNodeHasFfi = node !== null &&
  spawnSync(node, ["--no-warnings", "-e", "process.exit(process.getBuiltinModule('node:ffi') ? 0 : 1)"]).status === 0
const runtimeFfi = fileURLToPath(new URL("../dist/ffi/index.js", import.meta.url))
const effectModule = fileURLToPath(new URL("../node_modules/effect/dist/Effect.js", import.meta.url))
const dataModule = fileURLToPath(new URL("../node_modules/effect/dist/Data.js", import.meta.url))

const C_SRC = `
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
typedef struct { uint32_t width; uint32_t height; uint8_t channels; } ImageHeader;
typedef struct { int32_t code; const uint8_t* msg_ptr; size_t msg_len; } VibeError;
static const char TOO_SMALL[] = "output buffer too small";
int32_t add_i32(int32_t a, int32_t b) { return a + b; }
double mul_f64(double a, double b) { return a * b; }
bool is_even(uint32_t n) { return n % 2 == 0; }
bool negate(bool b) { return !b; }
uint64_t big(uint64_t n) { return n + 1; }
uint64_t sum_bytes(const uint8_t* p, size_t n) { uint64_t s = 0; for (size_t i = 0; i < n; i++) s += p[i]; return s; }
uint64_t xor_inplace(uint8_t* p, size_t n, uint8_t key) { for (size_t i = 0; i < n; i++) p[i] ^= key; return n; }
uint64_t image_pixel_count(const ImageHeader* h) { return (uint64_t)h->width * h->height * h->channels; }
void image_resize(ImageHeader* h, uint32_t w) { h->width = w; }
const char* greeting(void) { return "hello-from-c"; }
uint64_t text_length(const char* s) { uint64_t n = 0; while (s[n]) n++; return n; }
int32_t invoke_callback(int32_t (*cb)(int32_t, int32_t), int32_t a, int32_t b) { return cb(a, b) + 1; }
void checked_copy(const uint8_t* in, size_t in_len, uint8_t* out, size_t out_len, VibeError* err) {
  err->code = 0;
  if (out_len < in_len) { err->code = 7; err->msg_ptr = (const uint8_t*)TOO_SMALL; err->msg_len = sizeof(TOO_SMALL) - 1; return; }
  for (size_t i = 0; i < in_len; i++) out[i] = in[i];
}
`

const SCRIPT = (lib: string) => `
import * as Effect from ${JSON.stringify(effectModule)}
import * as Data from ${JSON.stringify(dataModule)}
import { $foreign, Capability, FFI, FfiCallError } from ${JSON.stringify(runtimeFfi)}

const lib = ${JSON.stringify(lib)}
const Header = FFI.struct({ width: "u32", height: "u32", channels: "u8" })
class CopyError extends Data.TaggedError("CopyError") {}
const out = {}

out.direct = await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
  const opened = yield* FFI.dlopen(lib, {
    add_i32: { args: ["i32", "i32"], returns: "i32" },
    mul_f64: { args: ["f64", "f64"], returns: "f64" },
    is_even: { args: ["u32"], returns: "bool" },
    negate: { args: ["bool"], returns: "bool" },
    big: { args: ["u64"], returns: "u64" },
    sum_bytes: { args: ["slice<u8>"], returns: "u64" },
    xor_inplace: { args: ["mut slice<u8>", "u8"], returns: "u64" },
    image_pixel_count: { args: ["ptr<ImageHeader>"], returns: "u64" },
    image_resize: { args: ["mut ptr<ImageHeader>", "u32"], returns: "void" },
    greeting: { args: [], returns: "cstring" },
    text_length: { args: ["cstring"], returns: "u64" },
    invoke_callback: { args: ["function", "i32", "i32"], returns: "i32" }
  })
  const s = opened.symbols
  const bytes = new Uint8Array([0x10, 0x20, 0x30])
  const header = Header.alloc({ width: 640, height: 480, channels: 3 })
  const pixels = s.image_pixel_count(header)
  s.image_resize(header, 2)
  const words = new Uint32Array([0x12345678, 0x9abcdef0])
  const cb = yield* FFI.callback({ args: ["i32", "i32"], returns: "i32" }, (a, b) => Number(a) * Number(b))
  return {
    scalars: [s.add_i32(19, 23), s.add_i32(-100, 37), s.mul_f64(3.5, 4), s.is_even(10), s.is_even(7), s.negate(true), s.negate(false)],
    wide: String(s.big(9007199254740993n)),
    slice: String(s.sum_bytes(new Uint8Array([1, 2, 3, 250]))),
    emptySlice: String(s.sum_bytes(new Uint8Array(0))),
    xored: [String(s.xor_inplace(bytes, 0xff)), ...bytes],
    struct: [String(pixels), Header.read(header).width],
    strings: [s.greeting(), String(s.text_length("héllo"))],
    raw: [FFI.unsafe.read.u32(FFI.unsafe.ptr(words), 0), FFI.unsafe.read.u32(FFI.unsafe.ptr(words), 4)],
    callback: s.invoke_callback(cb, 6, 7)
  }
})).pipe(Effect.provide(Capability.allowAll)))

const add = $foreign(lib, "add_i32", ["i32", "i32"], "i32", "pure")
const copy = $foreign(lib, "checked_copy", ["slice<u8>", "mut slice<u8>"], "void", "effect", CopyError)
const target = new Uint8Array(2)
out.foreign = await Effect.runPromise(Effect.gen(function* () {
  const sum = add(40, 2)
  yield* copy(new Uint8Array([7, 8]), target)
  const failure = yield* Effect.flip(copy(new Uint8Array([7, 8, 9]), target))
  return { sum, copied: [...target], failure: [failure._tag, failure.code, failure.message] }
}).pipe(Effect.provide(Capability.allowAll)))
const refused = await Effect.runPromise(Effect.flip(copy(new Uint8Array(1), target)).pipe(Effect.provide(Capability.denyAll)))
out.denied = [refused instanceof FfiCallError, refused.code]
console.log(JSON.stringify(out))
`

const WANT = {
  direct: {
    scalars: [42, -63, 14, true, false, false, true],
    wide: "9007199254740994",
    slice: "256",
    emptySlice: "0",
    xored: ["3", 0xef, 0xdf, 0xcf],
    struct: ["921600", 2],
    strings: ["hello-from-c", "6"],
    raw: [0x12345678, 0x9abcdef0],
    callback: 43
  },
  foreign: { sum: 42, copied: [7, 8], failure: ["CopyError", 7, "output buffer too small"] },
  denied: [true, 5801]
}

let dir = ""
let lib = ""

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "vibe-ffi-node-"))
  lib = join(dir, `libnodeffi.${process.platform === "darwin" ? "dylib" : process.platform === "win32" ? "dll" : "so"}`)
  writeFileSync(join(dir, "lib.c"), C_SRC)
  execFileSync("cc", ["-shared", "-fPIC", "-O2", join(dir, "lib.c"), "-o", lib])
  writeFileSync(join(dir, "main.mjs"), SCRIPT(lib))
})

afterAll(() => {
  if (dir !== "") rmSync(dir, { recursive: true, force: true })
})

describe("VIP-81 node:ffi backend", () => {
  test.skipIf(!hasNodeFfi)("Node with --experimental-ffi calls real C through the runtime", () => {
    const run = spawnSync(node!, ["--experimental-ffi", "--no-warnings", join(dir, "main.mjs")], { encoding: "utf8", timeout: 60_000 })
    expect({ status: run.status, stderr: run.stderr }).toEqual({ status: 0, stderr: "" })
    expect(JSON.parse(run.stdout)).toEqual(WANT)
  })

  test.skipIf(node === null || plainNodeHasFfi)("Node without node:ffi reports a typed unsupported-runtime failure", () => {
    const script = `
import * as Effect from ${JSON.stringify(effectModule)}
import { Capability, FFI } from ${JSON.stringify(runtimeFfi)}
const failure = await Effect.runPromise(Effect.flip(Effect.scoped(FFI.dlopen(${JSON.stringify(lib)}, { add_i32: { args: ["i32", "i32"], returns: "i32" } }))).pipe(Effect.provide(Capability.allowAll)))
console.log(JSON.stringify([failure._tag, failure.reason]))
`
    writeFileSync(join(dir, "plain.mjs"), script)
    const run = spawnSync(node!, [join(dir, "plain.mjs")], { encoding: "utf8", timeout: 60_000 })
    expect(run.stderr).toBe("")
    expect(JSON.parse(run.stdout)).toEqual(["FfiLoadError", "unsupported-runtime"])
  })
})
