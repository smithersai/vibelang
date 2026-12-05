import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import { Capability, FFI, FfiCallError, FfiLoadError, computeStructLayout } from "../dist/ffi/index.js"

const ImageHeader = FFI.struct({
  width: "u32",
  height: "u32",
  channels: "u8"
})

const ComplexHeader = FFI.struct({
  flag: "bool",
  count: "u32",
  tag: "u8",
  timestamp: "u64",
  nested: ImageHeader,
  scale: "f64"
})

const expectedFnv1a = (bytes: Uint8Array): bigint => {
  let h = 14695981039346656037n
  const mask = (1n << 64n) - 1n
  for (const b of bytes) {
    h ^= BigInt(b)
    h = (h * 1099511628211n) & mask
  }
  return h
}

const SYMBOLS = {
  add_i32: { args: ["i32", "i32"], returns: "i32" },
  mul_f64: { args: ["f64", "f64"], returns: "f64" },
  fnv1a_hash: { args: ["slice<u8>"], returns: "u64" },
  xor_inplace: { args: ["mut slice<u8>", "u8"], returns: "u64" },
  image_pixel_count: { args: ["ptr<ImageHeader>"], returns: "u64" },
  image_mutate_header: { args: ["mut ptr<ImageHeader>", "u32", "u32", "u8"], returns: "u64" }
} as const

const C_SRC = `
#include <stdint.h>
#include <stddef.h>

typedef struct {
  uint32_t width;
  uint32_t height;
  uint8_t channels;
} ImageHeader;

int32_t add_i32(int32_t a, int32_t b) { return a + b; }
double mul_f64(double a, double b) { return a * b; }

uint64_t fnv1a_hash(const uint8_t* ptr, uint64_t len) {
  uint64_t h = 14695981039346656037ULL;
  for (uint64_t i = 0; i < len; i++) {
    h ^= (uint64_t)ptr[i];
    h *= 1099511628211ULL;
  }
  return h;
}

uint64_t xor_inplace(uint8_t* ptr, uint64_t len, uint8_t key) {
  for (uint64_t i = 0; i < len; i++) ptr[i] ^= key;
  return len;
}

uint64_t image_pixel_count(const ImageHeader* hdr) {
  return (uint64_t)hdr->width * (uint64_t)hdr->height * (uint64_t)hdr->channels;
}

uint64_t image_mutate_header(ImageHeader* hdr, uint32_t w, uint32_t h, uint8_t ch) {
  hdr->width = w;
  hdr->height = h;
  hdr->channels = ch;
  return image_pixel_count(hdr);
}

typedef int32_t (*binop_fn)(int32_t, int32_t);
int32_t invoke_callback(binop_fn cb, int32_t a, int32_t b) {
  return cb(a, b) + 1;
}

const char* greeting_cstr(void) {
  return "hello-from-vibe-abi-v1";
}
`

const ZIG_SRC = `
const ImageHeader = extern struct {
    width: u32,
    height: u32,
    channels: u8,
};

export fn add_i32(a: i32, b: i32) i32 {
    return a + b;
}

export fn mul_f64(a: f64, b: f64) f64 {
    return a * b;
}

export fn fnv1a_hash(ptr: [*]const u8, len: u64) u64 {
    var h: u64 = 14695981039346656037;
    var i: usize = 0;
    while (i < len) : (i += 1) {
        h ^= @as(u64, ptr[i]);
        h *%= 1099511628211;
    }
    return h;
}

export fn xor_inplace(ptr: [*]u8, len: u64, key: u8) u64 {
    var i: usize = 0;
    while (i < len) : (i += 1) {
        ptr[i] ^= key;
    }
    return len;
}

export fn image_pixel_count(hdr: *const ImageHeader) u64 {
    return @as(u64, hdr.width) * @as(u64, hdr.height) * @as(u64, hdr.channels);
}

export fn image_mutate_header(hdr: *ImageHeader, w: u32, h: u32, ch: u8) u64 {
    hdr.width = w;
    hdr.height = h;
    hdr.channels = ch;
    return image_pixel_count(hdr);
}

export fn invoke_callback(cb: *const fn (i32, i32) callconv(.c) i32, a: i32, b: i32) i32 {
    return cb(a, b) + 1;
}
`

const RUST_SRC = `
#[repr(C)]
pub struct ImageHeader {
    pub width: u32,
    pub height: u32,
    pub channels: u8,
}

#[no_mangle]
pub extern "C" fn add_i32(a: i32, b: i32) -> i32 {
    a.wrapping_add(b)
}

#[no_mangle]
pub extern "C" fn mul_f64(a: f64, b: f64) -> f64 {
    a * b
}

#[no_mangle]
pub extern "C" fn fnv1a_hash(ptr: *const u8, len: u64) -> u64 {
    let mut h: u64 = 14695981039346656037;
    if !ptr.is_null() && len > 0 {
        let slice = unsafe { std::slice::from_raw_parts(ptr, len as usize) };
        for &b in slice {
            h ^= b as u64;
            h = h.wrapping_mul(1099511628211);
        }
    }
    h
}

#[no_mangle]
pub extern "C" fn xor_inplace(ptr: *mut u8, len: u64, key: u8) -> u64 {
    if !ptr.is_null() && len > 0 {
        let slice = unsafe { std::slice::from_raw_parts_mut(ptr, len as usize) };
        for b in slice {
            *b ^= key;
        }
    }
    len
}

#[no_mangle]
pub extern "C" fn image_pixel_count(hdr: *const ImageHeader) -> u64 {
    let h = unsafe { &*hdr };
    (h.width as u64) * (h.height as u64) * (h.channels as u64)
}

#[no_mangle]
pub extern "C" fn image_mutate_header(hdr: *mut ImageHeader, w: u32, h: u32, ch: u8) -> u64 {
    let r = unsafe { &mut *hdr };
    r.width = w;
    r.height = h;
    r.channels = ch;
    (r.width as u64) * (r.height as u64) * (r.channels as u64)
}

#[no_mangle]
pub extern "C" fn invoke_callback(cb: extern "C" fn(i32, i32) -> i32, a: i32, b: i32) -> i32 {
    cb(a, b) + 1
}
`

const GO_SRC = `package main

/*
#include <stdint.h>
typedef struct {
  uint32_t width;
  uint32_t height;
  uint8_t channels;
} ImageHeader;
*/
import "C"
import "unsafe"

//export add_i32
func add_i32(a C.int32_t, b C.int32_t) C.int32_t {
	return a + b
}

//export mul_f64
func mul_f64(a C.double, b C.double) C.double {
	return a * b
}

//export fnv1a_hash
func fnv1a_hash(ptr *C.uint8_t, length C.uint64_t) C.uint64_t {
	var h uint64 = 14695981039346656037
	if ptr != nil && length > 0 {
		data := unsafe.Slice((*byte)(unsafe.Pointer(ptr)), int(length))
		for _, b := range data {
			h ^= uint64(b)
			h *= 1099511628211
		}
	}
	return C.uint64_t(h)
}

//export xor_inplace
func xor_inplace(ptr *C.uint8_t, length C.uint64_t, key C.uint8_t) C.uint64_t {
	if ptr != nil && length > 0 {
		data := unsafe.Slice((*byte)(unsafe.Pointer(ptr)), int(length))
		k := byte(key)
		for i := range data {
			data[i] ^= k
		}
	}
	return length
}

//export image_pixel_count
func image_pixel_count(hdr *C.ImageHeader) C.uint64_t {
	return C.uint64_t(hdr.width) * C.uint64_t(hdr.height) * C.uint64_t(hdr.channels)
}

//export image_mutate_header
func image_mutate_header(hdr *C.ImageHeader, w C.uint32_t, h C.uint32_t, ch C.uint8_t) C.uint64_t {
	hdr.width = w
	hdr.height = h
	hdr.channels = ch
	return C.uint64_t(hdr.width) * C.uint64_t(hdr.height) * C.uint64_t(hdr.channels)
}

func main() {}
`

let workDir = ""
const libs: Record<"c" | "zig" | "rust" | "go" | "alt", string> = { c: "", zig: "", rust: "", go: "", alt: "" }

// A language whose compiler is not installed is skipped, and the run says so.
// VIBELANG_FFI_REQUIRE=1 makes a missing compiler a failure, so a gate that
// means to cover every language cannot pass by skipping. C is always required.
const requireAll = process.env["VIBELANG_FFI_REQUIRE"] === "1"
const toolchain = { c: "cc", zig: "zig", rust: "rustc", go: "go" } as const
const has = (lang: keyof typeof toolchain): boolean => {
  if (Bun.which(toolchain[lang]) !== null) return true
  if (requireAll || lang === "c") throw new Error(`${toolchain[lang]} is required for the ${lang} FFI tests but is not installed`)
  return false
}
const available = { c: has("c"), zig: has("zig"), rust: has("rust"), go: has("go") }

beforeAll(() => {
  workDir = mkdtempSync(join(tmpdir(), "vibe-ffi-multilang-"))
  const ext = FFI.suffix

  const cFile = join(workDir, "mod.c")
  libs.c = join(workDir, `libvibe_c.${ext}`)
  writeFileSync(cFile, C_SRC)
  execFileSync("cc", ["-shared", "-fPIC", "-O2", cFile, "-o", libs.c])
  // The same library under a second name, for the path-scoped capability test.
  libs.alt = join(workDir, `libvibe_alt.${ext}`)
  execFileSync("cc", ["-shared", "-fPIC", "-O2", cFile, "-o", libs.alt])

  if (available.zig) {
  const zigFile = join(workDir, "mod.zig")
  libs.zig = join(workDir, `libvibe_zig.${ext}`)
  writeFileSync(zigFile, ZIG_SRC)
  execFileSync("zig", ["build-lib", "-dynamic", "-OReleaseFast", `-femit-bin=${libs.zig}`, zigFile], {
    cwd: workDir
  })
  }

  if (available.rust) {
  const rsFile = join(workDir, "mod.rs")
  libs.rust = join(workDir, `libvibe_rs.${ext}`)
  writeFileSync(rsFile, RUST_SRC)
  execFileSync("rustc", ["--crate-type", "cdylib", "-O", rsFile, "-o", libs.rust])
  }

  if (!available.go) return
  const goDir = join(workDir, "gomod")
  execFileSync("mkdir", ["-p", goDir])
  writeFileSync(join(goDir, "go.mod"), "module vibeffitest\n\ngo 1.22\n")
  writeFileSync(join(goDir, "mod.go"), GO_SRC)
  libs.go = join(workDir, `libvibe_go.${ext}`)
  execFileSync("go", ["build", "-buildmode=c-shared", "-o", libs.go, "."], {
    cwd: goDir,
    env: { ...process.env, CGO_ENABLED: "1" }
  })
  // Four native toolchains build here; a cold Go or Rust build takes far
  // longer than the default 5-second hook timeout.
}, 300_000)

afterAll(() => {
  if (workDir) rmSync(workDir, { recursive: true, force: true })
})

describe("VIP-81 zero-dependency multi-language FFI (C + Zig + Rust + Go)", () => {
  test("differential ABI layout parity across Vibe, C (cc) and each of Zig, Rust and Go that is installed", () => {
    const Packet = FFI.struct({
      flag: "bool",
      seq: "u32",
      kind: "u8",
      timestamp: "u64",
      score: "f32",
      weight: "f64"
    })
    const Frame = FFI.struct({
      version: "u8",
      header: ImageHeader,
      pts: "u64",
      keyframe: "bool"
    })
    const want = [
      `ImageHeader:${ImageHeader.size},${ImageHeader.align},${ImageHeader.offsets.width},${ImageHeader.offsets.height},${ImageHeader.offsets.channels}`,
      `Packet:${Packet.size},${Packet.align},${Packet.offsets.flag},${Packet.offsets.seq},${Packet.offsets.kind},${Packet.offsets.timestamp},${Packet.offsets.score},${Packet.offsets.weight}`,
      `Frame:${Frame.size},${Frame.align},${Frame.offsets.version},${Frame.offsets.header},${Frame.offsets.pts},${Frame.offsets.keyframe}`
    ].join("\n") + "\n"

    // C (cc -std=c11)
    const cSrc = `#include <stdio.h>
#include <stdint.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdalign.h>
typedef struct { uint32_t width; uint32_t height; uint8_t channels; } ImageHeader;
typedef struct { bool flag; uint32_t seq; uint8_t kind; uint64_t timestamp; float score; double weight; } Packet;
typedef struct { uint8_t version; ImageHeader header; uint64_t pts; bool keyframe; } Frame;
int main(void) {
  printf("ImageHeader:%zu,%zu,%zu,%zu,%zu\\n", sizeof(ImageHeader), alignof(ImageHeader), offsetof(ImageHeader, width), offsetof(ImageHeader, height), offsetof(ImageHeader, channels));
  printf("Packet:%zu,%zu,%zu,%zu,%zu,%zu,%zu,%zu\\n", sizeof(Packet), alignof(Packet), offsetof(Packet, flag), offsetof(Packet, seq), offsetof(Packet, kind), offsetof(Packet, timestamp), offsetof(Packet, score), offsetof(Packet, weight));
  printf("Frame:%zu,%zu,%zu,%zu,%zu,%zu\\n", sizeof(Frame), alignof(Frame), offsetof(Frame, version), offsetof(Frame, header), offsetof(Frame, pts), offsetof(Frame, keyframe));
  return 0;
}`
    const cFile = join(workDir, "abi_probe.c")
    const cBin = join(workDir, "abi_probe_c")
    writeFileSync(cFile, cSrc)
    execFileSync("cc", ["-std=c11", cFile, "-o", cBin])
    expect(execFileSync(cBin, { encoding: "utf8" })).toBe(want)

    // Zig (extern struct)
    if (available.zig) {
    const zSrc = `const std = @import("std");
const ImageHeader = extern struct { width: u32, height: u32, channels: u8 };
const Packet = extern struct { flag: bool, seq: u32, kind: u8, timestamp: u64, score: f32, weight: f64 };
const Frame = extern struct { version: u8, header: ImageHeader, pts: u64, keyframe: bool };
pub fn main() void {
    std.debug.print("ImageHeader:{d},{d},{d},{d},{d}\\n", .{ @sizeOf(ImageHeader), @alignOf(ImageHeader), @offsetOf(ImageHeader, "width"), @offsetOf(ImageHeader, "height"), @offsetOf(ImageHeader, "channels") });
    std.debug.print("Packet:{d},{d},{d},{d},{d},{d},{d},{d}\\n", .{ @sizeOf(Packet), @alignOf(Packet), @offsetOf(Packet, "flag"), @offsetOf(Packet, "seq"), @offsetOf(Packet, "kind"), @offsetOf(Packet, "timestamp"), @offsetOf(Packet, "score"), @offsetOf(Packet, "weight") });
    std.debug.print("Frame:{d},{d},{d},{d},{d},{d}\\n", .{ @sizeOf(Frame), @alignOf(Frame), @offsetOf(Frame, "version"), @offsetOf(Frame, "header"), @offsetOf(Frame, "pts"), @offsetOf(Frame, "keyframe") });
}`
    const zFile = join(workDir, "abi_probe.zig")
    const zBin = join(workDir, "abi_probe_zig")
    writeFileSync(zFile, zSrc)
    execFileSync("zig", ["build-exe", `-femit-bin=${zBin}`, zFile], { cwd: workDir })
    const zRes = Bun.spawnSync([zBin])
    expect(zRes.stderr.toString()).toBe(want)
    }

    // Rust (#[repr(C)])
    if (available.rust) {
    const rSrc = `use std::mem::{align_of, offset_of, size_of};
#[repr(C)] struct ImageHeader { width: u32, height: u32, channels: u8 }
#[repr(C)] struct Packet { flag: bool, seq: u32, kind: u8, timestamp: u64, score: f32, weight: f64 }
#[repr(C)] struct Frame { version: u8, header: ImageHeader, pts: u64, keyframe: bool }
fn main() {
    println!("ImageHeader:{},{},{},{},{}", size_of::<ImageHeader>(), align_of::<ImageHeader>(), offset_of!(ImageHeader, width), offset_of!(ImageHeader, height), offset_of!(ImageHeader, channels));
    println!("Packet:{},{},{},{},{},{},{},{}", size_of::<Packet>(), align_of::<Packet>(), offset_of!(Packet, flag), offset_of!(Packet, seq), offset_of!(Packet, kind), offset_of!(Packet, timestamp), offset_of!(Packet, score), offset_of!(Packet, weight));
    println!("Frame:{},{},{},{},{},{}", size_of::<Frame>(), align_of::<Frame>(), offset_of!(Frame, version), offset_of!(Frame, header), offset_of!(Frame, pts), offset_of!(Frame, keyframe));
}`
    const rFile = join(workDir, "abi_probe.rs")
    const rBin = join(workDir, "abi_probe_rs")
    writeFileSync(rFile, rSrc)
    execFileSync("rustc", [rFile, "-o", rBin])
    expect(execFileSync(rBin, { encoding: "utf8" })).toBe(want)
    }

    // Go (unsafe.Sizeof / Alignof / Offsetof)
    if (!available.go) return
    const gDir = join(workDir, "goprobe")
    execFileSync("mkdir", ["-p", gDir])
    writeFileSync(join(gDir, "go.mod"), "module goprobe\n\ngo 1.22\n")
    writeFileSync(join(gDir, "main.go"), `package main
import (
	"fmt"
	"unsafe"
)
type ImageHeader struct { width uint32; height uint32; channels uint8 }
type Packet struct { flag bool; seq uint32; kind uint8; timestamp uint64; score float32; weight float64 }
type Frame struct { version uint8; header ImageHeader; pts uint64; keyframe bool }
func main() {
	var ih ImageHeader
	var p Packet
	var f Frame
	fmt.Printf("ImageHeader:%d,%d,%d,%d,%d\\n", unsafe.Sizeof(ih), unsafe.Alignof(ih), unsafe.Offsetof(ih.width), unsafe.Offsetof(ih.height), unsafe.Offsetof(ih.channels))
	fmt.Printf("Packet:%d,%d,%d,%d,%d,%d,%d,%d\\n", unsafe.Sizeof(p), unsafe.Alignof(p), unsafe.Offsetof(p.flag), unsafe.Offsetof(p.seq), unsafe.Offsetof(p.kind), unsafe.Offsetof(p.timestamp), unsafe.Offsetof(p.score), unsafe.Offsetof(p.weight))
	fmt.Printf("Frame:%d,%d,%d,%d,%d,%d\\n", unsafe.Sizeof(f), unsafe.Alignof(f), unsafe.Offsetof(f.version), unsafe.Offsetof(f.header), unsafe.Offsetof(f.pts), unsafe.Offsetof(f.keyframe))
}
`)
    expect(execFileSync("go", ["run", "."], { cwd: gDir, encoding: "utf8" })).toBe(want)
    // Each installed toolchain compiles and runs a probe program here.
  }, 300_000)

  test("C11 struct layout invariants match exact ABI offsets", () => {
    expect(ImageHeader.size).toBe(12)
    expect(ImageHeader.align).toBe(4)
    expect(ImageHeader.offsets).toEqual({ width: 0, height: 4, channels: 8 })

    expect(ComplexHeader.align).toBe(8)
    expect(ComplexHeader.offsets).toEqual({
      flag: 0,
      count: 4,
      tag: 8,
      timestamp: 16,
      nested: 24,
      scale: 40
    })
    expect(ComplexHeader.size).toBe(48)
    expect(ComplexHeader.size % ComplexHeader.align).toBe(0)

    const buf = ComplexHeader.alloc({
      flag: true,
      count: 42,
      tag: 7,
      timestamp: 9007199254740993n,
      nested: { width: 1920, height: 1080, channels: 4 },
      scale: 2.5
    })
    const v = FFI.view(ComplexHeader, buf)
    expect(v.get("flag")).toBe(true)
    expect(v.get("count")).toBe(42)
    expect(v.get("tag")).toBe(7)
    expect(v.get("timestamp")).toBe(9007199254740993n)
    expect(v.get("nested")).toEqual({ width: 1920, height: 1080, channels: 4 })
    expect(v.get("scale")).toBe(2.5)

    const sliceLayout = computeStructLayout({ bytes: "slice<u8>", flag: "u8" }, 8)
    expect(sliceLayout.offsets).toEqual({ bytes: 0, flag: 16 })
    expect(sliceLayout.align).toBe(8)
    expect(sliceLayout.size).toBe(24)
  })

  for (const lang of ["c", "zig", "rust", "go"] as const) {
    test.skipIf(!available[lang])(`loads and executes real ${lang.toUpperCase()} shared library via Vibe ABI v1`, async () => {
      let capturedLib: { isClosed: () => boolean; symbols: { add_i32: (a: number, b: number) => number } } | undefined

      const program = Effect.scoped(
        Effect.gen(function* () {
          const lib = yield* FFI.dlopen(libs[lang], SYMBOLS)
          capturedLib = lib
          expect(lib.isClosed()).toBe(false)

          // 1. Scalar math (i32, f64)
          expect(lib.symbols.add_i32(19, 23)).toBe(42)
          expect(lib.symbols.add_i32(-100, 37)).toBe(-63)
          expect(lib.symbols.mul_f64(3.5, 4.0)).toBe(14.0)

          // 2. Zero-copy slice<u8> FNV-1a hashing
          const payload = new TextEncoder().encode("vibe-abi-v1-zero-copy-slice")
          expect(lib.symbols.fnv1a_hash(payload)).toBe(expectedFnv1a(payload))
          expect(lib.symbols.fnv1a_hash(new Uint8Array(0))).toBe(expectedFnv1a(new Uint8Array(0)))

          // 3. Zero-copy mut slice<u8> in-place mutation
          const mutableBuf = new Uint8Array([0x10, 0x20, 0x30, 0x40, 0x55])
          const mutatedLen = lib.symbols.xor_inplace(mutableBuf, 0xaa)
          expect(mutatedLen).toBe(5n)
          expect(Array.from(mutableBuf)).toEqual([0xba, 0x8a, 0x9a, 0xea, 0xff])

          // 4. @repr("C") struct zero-copy read & mutation
          const hdrBuf = ImageHeader.alloc({ width: 640, height: 480, channels: 3 })
          expect(lib.symbols.image_pixel_count(hdrBuf)).toBe(640n * 480n * 3n)

          const updatedPixels = lib.symbols.image_mutate_header(hdrBuf, 1920, 1080, 4)
          expect(updatedPixels).toBe(1920n * 1080n * 4n)
          expect(ImageHeader.read(hdrBuf)).toEqual({ width: 1920, height: 1080, channels: 4 })

          return "ok"
        })
      ).pipe(Effect.provide(Capability.allowAll))

      const result = await Effect.runPromise(program)
      expect(result).toBe("ok")

      // Scope exit MUST deterministically close library handle!
      expect(capturedLib!.isClosed()).toBe(true)
      expect(() => capturedLib!.symbols.add_i32(1, 2)).toThrow(FfiCallError)
    })
  }

  for (const lang of ["c", "zig", "rust"] as const) {
    test.skipIf(!available[lang])(`FFI.callback native-to-JS trampoline + Scope cleanup works with ${lang.toUpperCase()}`, async () => {
      let capturedCb: { isClosed: () => boolean } | undefined

      const program = Effect.scoped(
        Effect.gen(function* () {
          const lib = yield* FFI.dlopen(libs[lang], {
            invoke_callback: { args: ["function", "i32", "i32"], returns: "i32" }
          })
          const cb = yield* FFI.callback({ args: ["i32", "i32"], returns: "i32" }, (a, b) => Number(a) * Number(b))
          capturedCb = cb
          expect(cb.isClosed()).toBe(false)
          expect(cb.ptr).not.toBe(0)

          const res = lib.symbols.invoke_callback(cb, 6, 7)
          expect(res).toBe(43) // 6 * 7 + 1
          return res
        })
      ).pipe(Effect.provide(Capability.allowAll))

      expect(await Effect.runPromise(program)).toBe(43)
      expect(capturedCb!.isClosed()).toBe(true)
    })
  }

  test("FFI.CString, FFI.unsafe.read, and effect-mode symbols work cleanly", async () => {
    const program = Effect.scoped(
      Effect.gen(function* () {
        const lib = yield* FFI.dlopen(libs.c, {
          greeting_cstr: { args: [], returns: "cstring" },
          add_i32: { args: ["i32", "i32"], returns: "i32", mode: "effect" }
        })
        expect(lib.symbols.greeting_cstr()).toBe("hello-from-vibe-abi-v1")
        const sum = yield* lib.symbols.add_i32(100, 234)
        expect(sum).toBe(334)

        const buf = new Uint32Array([0x12345678, 0x9abcdef0])
        const addr = FFI.unsafe.ptr(buf)
        expect(FFI.unsafe.read.u32(addr, 0)).toBe(0x12345678)
        expect(FFI.unsafe.read.u32(addr, 4)).toBe(0x9abcdef0)
        return sum
      })
    ).pipe(Effect.provide(Capability.allowAll))

    expect(await Effect.runPromise(program)).toBe(334)
  })

  test("Capability.Ffi denies unauthorized library paths with EK5801 before touching OS loader", async () => {
    const denied = await Effect.runPromiseExit(
      Effect.scoped(FFI.dlopen(libs.c, SYMBOLS)).pipe(Effect.provide(Capability.denyAll))
    )
    expect(Exit.isFailure(denied)).toBe(true)
    if (Exit.isFailure(denied)) {
      const err = denied.cause.reasons[0]
      expect(err?._tag).toBe("Fail")
      if (err && err._tag === "Fail") {
        expect(err.error).toBeInstanceOf(FfiLoadError)
        expect((err.error as FfiLoadError).reason).toBe("capability-denied")
        expect((err.error as FfiLoadError).code).toBe("EK5801")
      }
    }

    const allowedOnlyAlt = await Effect.runPromiseExit(
      Effect.scoped(FFI.dlopen(libs.c, SYMBOLS)).pipe(Effect.provide(Capability.allowPaths(["*libvibe_alt*"])))
    )
    expect(Exit.isFailure(allowedOnlyAlt)).toBe(true)

    const allowedAlt = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const lib = yield* FFI.dlopen(libs.alt, SYMBOLS)
          return lib.symbols.add_i32(5, 7)
        })
      ).pipe(Effect.provide(Capability.allowPaths(["*libvibe_alt*"])))
    )
    expect(allowedAlt).toBe(12)
  })
})
